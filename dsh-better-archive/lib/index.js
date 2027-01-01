/**
 * Archived-panel plugin, host half.
 *
 * DSH 0.4 owns session deletion (`workspaceRegistry.deleteSession`), so this
 * half only adds the HTTP surface the browser panel calls:
 *
 *   POST /archived/delete          -> body { sessionId } -> deletion result
 *   POST /archived/delete-all      -> body { confirm: true } -> deletion result
 *   POST /archived/delete-project  -> body { cwd } -> deletion result
 *   POST /archived/delete-selected -> body { sessionIds: [id...] } -> deletion result
 *   GET/POST /archived/entries     -> panel entry visibility preference
 *
 * A "deletion result" is `{ archived, deleted }`, plus `unresolved`
 * (`[{ id, error }]`) from the bulk routes when archive entries outlived their
 * stored session data. Unresolvable entries stay archived rather than failing
 * the request, so an operation on many sessions is never blocked by one
 * unreadable id.
 *
 * Every permanent deletion goes through `workspaceRegistry.deleteSession`:
 * DSH stops live holders, takes deletion reservations, removes stored history
 * (descendants first), updates the header index, Workspace accounts and the
 * archive/pin sets, and dispatches `workspace/session-deleted` with every
 * member that is gone. This plugin listens for that event and forwards DSH's
 * own `api-session/removed` to connected browsers for each gone id, so the
 * left-hand session list drops rows whose records no longer exist.
 *
 * The browser half (lib/client.js) is discovered by client-modules through
 * the `dsh.client` declaration in package.json and calls these routes with
 * plain fetch (same origin as the web app).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, normalize } from 'node:path'

export const name = 'better-archive'

/** The environment variable `@deepseek-ai/dsh-home-paths` reads for the home. */
const DSH_HOME_ENV = 'DSH_HOME'

/** Host services required before mounting. */
const inject = ['webServer', 'workspaceRegistry', 'sessionPersistence', 'sessions']

class HttpError extends Error {
  constructor(status, message, details = {}) {
    super(message)
    this.status = status
    this.details = details
  }
}

/**
 * Browser-trust check for the mutation routes.
 *
 * The previous version required a `referer` whose host equalled the request's
 * Host. That is not how DSH admits its own calls — its Remote transport rides a
 * WebSocket admitted per Peer, and the plain HTTP routes here are matched by
 * path alone (`WebServer.match`) — and browsers legitimately omit `Referer` when
 * the policy is `no-referrer` or the navigation came from a `file:` page. The
 * result was a hard `untrusted request` on a request the app itself had made.
 *
 * What actually distinguishes a cross-site call is the browser's own metadata,
 * so that is what this checks, and only when the browser sent the signal:
 *
 * - `Sec-Fetch-Site` is `same-origin`/`none` for the app's own fetches and
 *   `cross-site`/`same-site` for another origin — but only a client that speaks
 *   Fetch Metadata sends it at all.
 * - When the header is absent, an `Origin` that disagrees with `Host` still
 *   means a foreign page. A missing `Origin` on a same-origin `fetch` is normal.
 *
 * Anything else (a local tool, `curl`, a page that sends neither header) is not
 * a browser cross-site forgery, which is the threat this guards against.
 * @param req - the incoming request.
 * @returns whether the request may mutate plugin state.
 */
function isTrustedRequest(req) {
  const site = req.headers['sec-fetch-site']
  if (typeof site === 'string' && site !== '') {
    return site === 'same-origin' || site === 'none'
  }
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin !== '') {
    const host = req.headers.host ?? ''
    try {
      return new URL(origin).host === host
    } catch {
      return false
    }
  }
  // No fetch metadata and no Origin: not a cross-site browser request.
  return true
}

/** Read a bounded JSON body. */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 64 * 1024) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolve(raw === '' ? {} : JSON.parse(raw))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

/** Write a JSON response. */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

function errorMessage(error) {
  return String(error && error.message ? error.message : error)
}

function sendRouteError(res, error) {
  const status = Number.isInteger(error?.status) ? error.status : 500
  const details = error?.details && typeof error.details === 'object' ? error.details : {}
  sendJson(res, status, { error: errorMessage(error), ...details })
}

function sameCwd(left, right) {
  return typeof left === 'string' && normalize(left).toLowerCase() === normalize(right).toLowerCase()
}

/** Fail clearly when DSH does not expose the 0.4 deletion/archive surface. */
function assertRegistryApi(registry) {
  const missing = typeof registry?.deleteSession === 'function' ? [] : ['deleteSession']
  if (!Array.isArray(registry?.archivedSessionIds)) missing.push('archivedSessionIds')
  if (missing.length > 0) {
    throw new Error(`unsupported DSH workspace registry: missing ${missing.join(', ')}`)
  }
}

/** Fail clearly when the persistence backend cannot answer `stat(id)`. */
function assertPersistenceApi(persistence) {
  if (typeof persistence?.stat !== 'function') {
    throw new Error('unsupported DSH session persistence: missing stat')
  }
}

/** Read one stored session's snapshot: `stat(id)` answers `{ header, ... }` or `undefined`. */
async function readStoredSnapshot(persistence, id) {
  try {
    return await persistence.stat(id)
  } catch {
    return undefined
  }
}

/** Read one stored session's header: `stat(id)` answers `{ header, ... }` or `undefined`. */
async function readStoredHeader(persistence, id) {
  return (await readStoredSnapshot(persistence, id))?.header
}

function archivedIds(registry) {
  return registry.archivedSessionIds.map(String)
}

/**
 * Resolve one archived id to its header.
 *
 * Live sessions carry their header in the session store; cold sessions answer
 * it from `persistence.stat(id)`. Only an id with neither is unresolvable
 * (its stored history vanished while the archive entry survived, or the
 * backend cannot read it). Deletion itself is delegated to DSH, which works
 * with any persistence backend that supports deletion, not only JSONL.
 */
async function archivedSessionRecord(ctx, persistence, id) {
  const live = ctx.get('sessions').get(id)
  if (live?.header !== undefined) return { id: String(id), meta: live.header }
  const meta = await readStoredHeader(persistence, id)
  if (meta === undefined) {
    throw new Error(`session '${id}' has no stored session data`)
  }
  return { id: String(id), meta }
}

/**
 * Resolve archived ids to their records, one id at a time, collecting instead
 * of propagating the failures.
 *
 * An archive entry can outlive its stored data (the session was removed by
 * hand, or persistence stopped answering for it). Such an id is unusable but
 * it must not take down an operation whose other targets are deletable, so
 * callers get the unreadable ids separately and decide what to report.
 *
 * @returns `{ records, unresolved }`, where `unresolved` holds `{ id, error }`.
 */
async function resolveArchivedRecords(ctx, persistence, ids) {
  const records = []
  const unresolved = []
  for (const id of ids) {
    try {
      records.push(await archivedSessionRecord(ctx, persistence, id))
    } catch (error) {
      unresolved.push({ id, error })
    }
  }
  return { records, unresolved }
}

/** Delete one archived session through DSH's own deletion orchestration. */
async function deleteArchivedSession(registry, record) {
  if (!archivedIds(registry).includes(record.id)) {
    throw new Error(`session '${record.id}' is not archived`)
  }
  await registry.deleteSession(record.id)
}

async function deleteRecords(registry, records) {
  const deleted = []
  for (const record of records) {
    try {
      await deleteArchivedSession(registry, record)
      deleted.push(record.id)
    } catch (error) {
      if (deleted.length === 0) throw error
      const completed = deleted.length
      throw new HttpError(
        500,
        `${completed} session(s) were deleted before '${record.id}' failed: ${errorMessage(error)}`,
        { deleted, archived: archivedIds(registry) },
      )
    }
  }
  return { archived: archivedIds(registry), deleted }
}

/**
 * Tell every connected web client that one session no longer exists.
 *
 * DSH announces a vanished session with `api-session/removed` — the event
 * `dsh-api-session-controller` raises on `session/disposed` and the browser
 * answers by dropping exactly that id (`ClientSessions.handleSessionRemoved`)
 * — and `dsh-api-remotes` lists the event on the Host's forwarded-event
 * allowlist, so emitting it here reaches every client without a full list
 * re-pull. Permanent deletion removes the id from the archive set too, so
 * without this event a row hidden only by that archive entry would reappear in
 * the left-hand session tree and fail to open.
 *
 * The plugin emits this for every id DSH reports in `workspace/session-deleted`
 * (root and its subagent/side-conversation descendants), which covers both
 * cold and live deletions and partial outcomes where only some members left.
 *
 * @param ctx - plugin context carrying the Host event bus.
 * @param id - a session DSH confirmed is gone.
 */
function notifySessionRemoved(ctx, id) {
  if (typeof ctx.emit !== 'function') return
  try {
    ctx.emit('api-session/removed', id)
  } catch (error) {
    const warning = `[better-archive] removal notification for session '${id}' failed: ${errorMessage(error)}`
    if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(warning)
    else console.warn(warning)
  }
}

/**
 * One in-process queue for this plugin's delete routes.
 *
 * DSH serializes deletions internally, but resolving records before calling
 * `deleteSession` means two concurrent plugin requests could otherwise resolve
 * the same archive entry and race into a duplicate delete. Serializing the
 * plugin's own routes keeps each response's archive snapshot and partial
 * accounting coherent without touching any registry-private write queue.
 */
function createSerialQueue() {
  let tail = Promise.resolve()
  return (operation) => {
    const result = tail.then(operation, operation)
    tail = result.then(() => undefined, () => undefined)
    return result
  }
}

/**
 * Register one exact route behind the shared request contract: method check,
 * same-origin trust check, bounded JSON body, mandatory string fields, and the
 * single error-to-JSON funnel. Keeping that contract in one place is what makes
 * every route reject untrusted or malformed traffic identically.
 *
 * @param ctx - plugin context owning the web server.
 * @param options.path - exact request path.
 * @param options.method - required HTTP method (defaults to POST).
 * @param options.fields - body fields that must be present non-empty strings.
 * @param options.run - receives the validated fields and the raw body, and
 * answers the JSON payload (or throws to produce an error response).
 */
function registerRoute(ctx, { path, method = 'POST', fields = [], run }) {
  return ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path,
    handler: async (req, res) => {
      if (req.method !== method) return sendJson(res, 405, { error: 'method not allowed' })
      if (!isTrustedRequest(req)) return sendJson(res, 403, { error: 'untrusted request' })

      let body = {}
      if (method !== 'GET') {
        try {
          body = await readJsonBody(req)
        } catch {
          return sendJson(res, 400, { error: 'invalid body' })
        }
      }

      const params = {}
      for (const field of fields) {
        const value = body?.[field]
        if (typeof value !== 'string' || value.length === 0) {
          return sendJson(res, 400, { error: `${field} is required` })
        }
        params[field] = value
      }

      try {
        sendJson(res, 200, await run(params, body))
      } catch (error) {
        sendRouteError(res, error)
      }
    },
  }), `better-archive: ${path} route`)
}

function apply(ctx) {
  const registry = ctx.get('workspaceRegistry')
  const persistence = ctx.get('sessionPersistence')
  assertRegistryApi(registry)
  assertPersistenceApi(persistence)

  const serialize = createSerialQueue()

  /** Deletion result as the routes report it: count plus the surviving archive set. */
  const deleteSummary = (result) => ({
    archived: result.archived,
    deleted: result.deleted.length,
  })

  /** Delete every archived record `matches` accepts; no filter means all of them. */
  const bulkDelete = (matches) => serialize(async () => {
    const { records, unresolved } = await resolveArchivedRecords(ctx, persistence, archivedIds(registry))
    const targets = matches === undefined ? records : records.filter(matches)
    const summary = deleteSummary(await deleteRecords(registry, targets))
    // Entries whose stored data is gone stay archived, so report them instead
    // of failing the whole request; omitted entirely when every entry was readable.
    if (unresolved.length === 0) return summary
    return {
      ...summary,
      unresolved: unresolved.map((entry) => ({ id: entry.id, error: errorMessage(entry.error) })),
    }
  })

  /**
   * Delete an explicit id set. Only the listed ids are resolved: resolving the
   * whole archive set to filter it afterwards would read every stored header
   * to delete a handful. Ids not currently archived are skipped before
   * resolution, so they neither fail the batch nor appear in `unresolved`.
   */
  const bulkDeleteIds = (sessionIds) => serialize(async () => {
    const archived = archivedIds(registry)
    const targets = sessionIds.filter((id) => archived.includes(id))
    const { records, unresolved } = await resolveArchivedRecords(ctx, persistence, targets)
    const summary = deleteSummary(await deleteRecords(registry, records))
    if (unresolved.length === 0) return summary
    return {
      ...summary,
      unresolved: unresolved.map((entry) => ({ id: entry.id, error: errorMessage(entry.error) })),
    }
  })

  // DSH announces every permanent deletion on this event with the members that
  // are gone (root first, then descendants) — whether this plugin or another
  // caller deleted them. Forward each one to the browsers as the session-list
  // removal they already understand.
  ctx.effect(() => ctx.on('workspace/session-deleted', (request) => {
    const sessionIds = Array.isArray(request?.sessionIds) ? request.sessionIds : []
    for (const id of sessionIds) notifySessionRemoved(ctx, String(id))
  }), 'better-archive: removal notifications')

  // Unarchiving has no route of its own: the browser calls DSH's own
  // `remote.workspace.unarchiveSession`, which reaches
  // `workspaceRegistry.unarchiveSession` and raises the
  // `workspace/session-unarchiving` providers.

  // Permanently delete one archived session. Its record is resolved on its own,
  // so an unrelated unreadable session cannot block this one.
  registerRoute(ctx, {
    path: '/archived/delete',
    fields: ['sessionId'],
    run: ({ sessionId }) => serialize(async () => {
      if (!archivedIds(registry).includes(sessionId)) throw new Error(`session '${sessionId}' is not archived`)
      const record = await archivedSessionRecord(ctx, persistence, sessionId)
      return deleteSummary(await deleteRecords(registry, [record]))
    }),
  })

  // Permanently delete every archived session.
  registerRoute(ctx, {
    path: '/archived/delete-all',
    run: (params, body) => {
      if (body?.confirm !== true) throw new HttpError(400, 'confirmation required')
      return bulkDelete()
    },
  })

  // Permanently delete every archived session belonging to one project.
  registerRoute(ctx, {
    path: '/archived/delete-project',
    fields: ['cwd'],
    run: ({ cwd }) => bulkDelete((record) => sameCwd(record.meta.cwd, cwd)),
  })

  // Permanently delete an explicit set of archived sessions — the multi-select
  // panel's batch action. Ids not currently archived are skipped rather than
  // failed: a parallel unarchive must not take down the whole batch.
  registerRoute(ctx, {
    path: '/archived/delete-selected',
    run: (params, body) => {
      const sessionIds = Array.isArray(body?.sessionIds)
        ? [...new Set(body.sessionIds.map((id) => String(id)).filter((id) => id.length > 0))]
        : []
      if (sessionIds.length === 0) throw new HttpError(400, 'sessionIds is required')
      return bulkDeleteIds(sessionIds)
    },
  })

  /**
   * Entry visibility, persisted under the Harness home.
   *
   * This is a display preference, not composition: writing it through
   * `configEditor` would edit the profile patch and restart the plugin on every
   * toggle, which is far too heavy for "hide a tab". The browser half registers
   * or withdraws the two surfaces when it changes.
   *
   * The location follows `@deepseek-ai/dsh-home-paths` resolution, which the
   * rest of the harness uses: an explicit `$DSH_HOME` first, then `~/.dsh`. The
   * package itself is not resolvable from a profile plugin, so its two
   * documented rules are applied directly here rather than imported. Note that
   * `ctx.baseDir` is NOT this: `baseDir` belongs to the `hmr` service and reading
   * it off the context throws `cannot get property "baseDir" without inject`.
   */
  const resolveDshHome = () => {
    const configured = process.env[DSH_HOME_ENV]
    if (typeof configured === 'string' && configured.trim() !== '') return configured.trim()
    return join(homedir(), '.dsh')
  }
  const prefsFile = join(resolveDshHome(), 'plugin-data', name, 'entries.json')

  const readEntryPrefs = async () => {
    const fallback = { sidebarEntry: true, settingsEntry: true }
    try {
      const raw = await readFile(prefsFile, 'utf8')
      const parsed = JSON.parse(raw)
      return {
        sidebarEntry: parsed?.sidebarEntry !== false,
        settingsEntry: parsed?.settingsEntry !== false,
      }
    } catch {
      // Absent or unreadable: both entries stay on, which is the shipped shape.
      return fallback
    }
  }

  // One exact path; a GET reads the preference and a POST writes it. The route
  // table keys on (kind, path), so one handler owns both methods.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/archived/entries',
    handler: async (req, res) => {
      if (!isTrustedRequest(req)) return sendJson(res, 403, { error: 'untrusted request' })
      if (req.method === 'GET') {
        sendJson(res, 200, await readEntryPrefs())
        return
      }
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
      let body = {}
      try {
        body = await readJsonBody(req)
      } catch {
        return sendJson(res, 400, { error: 'invalid body' })
      }
      try {
        const current = await readEntryPrefs()
        const next = {
          sidebarEntry: typeof body?.sidebarEntry === 'boolean' ? body.sidebarEntry : current.sidebarEntry,
          settingsEntry: typeof body?.settingsEntry === 'boolean' ? body.settingsEntry : current.settingsEntry,
        }
        if (next.sidebarEntry === false && next.settingsEntry === false) {
          // Both off would leave the archived list unreachable; keep one entrance.
          throw new HttpError(400, 'at least one entry must stay enabled')
        }
        await mkdir(dirname(prefsFile), { recursive: true })
        await writeFile(prefsFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
        sendJson(res, 200, next)
      } catch (error) {
        sendRouteError(res, error)
      }
    },
  }), 'better-archive: /archived/entries route')
}

export { apply, inject }
