import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'

import { apply, inject, name } from '../lib/index.js'

/**
 * A fake of the DSH 0.4 host surface this plugin is allowed to touch.
 *
 * The registry exposes ONLY the public 0.4 surface the plugin uses:
 * `archivedSessionIds` getter and `deleteSession(sessionId)`. The old private
 * write queue (`enqueueOperation` / `requireState` / `setState` /
 * `replaceHeaderIndex`) is deliberately missing — any leftover use fails
 * loudly instead of silently working against private internals.
 *
 * `deleteSession` mirrors the real orchestration's contract that matters here:
 * it removes the session (and configured descendants) from persistence and
 * from the archive set, then dispatches `workspace/session-deleted` with every
 * gone member, root first.
 * @param {object} [options] - fixture knobs.
 * @returns the fake context plus inspection helpers.
 */
function makeContext(options = {}) {
  const ids = options.ids ?? ['session-1', 'session-2']
  const archived = new Set(options.archived ?? ids)
  const descendants = options.descendants ?? {}
  const childIds = Object.values(descendants).flat()
  const missing = new Set(options.missing ?? [])
  const liveIds = new Set(options.live ?? [])
  const cwds = options.cwds ?? {}

  const stored = new Map()
  for (const id of [...ids, ...childIds]) {
    if (missing.has(id)) continue
    stored.set(id, { header: { id, cwd: cwds[id] ?? options.cwd ?? 'C:/project' }, revision: 'r1' })
  }
  const live = new Map()
  for (const id of liveIds) {
    live.set(id, { id, header: { id, cwd: cwds[id] ?? options.cwd ?? 'C:/project' } })
  }

  const deleteCalls = []
  const headerReads = []
  const events = []
  const warnings = []
  const routes = new Map()
  const handlersByName = new Map()

  const dispatch = (eventName, payload) => {
    for (const listener of [...(handlersByName.get(eventName) ?? [])]) listener(payload)
  }

  const registry = options.registry ?? {
    get archivedSessionIds() {
      return [...archived]
    },
    async deleteSession(id) {
      deleteCalls.push(id)
      const failure = options.deleteFailures?.[id]
      if (failure !== undefined) throw new Error(failure)
      if (!stored.has(id) && !live.has(id)) throw new Error(`session '${id}' not found`)
      const gone = [id, ...(descendants[id] ?? [])].filter(
        (member) => stored.has(member) || live.has(member) || archived.has(member),
      )
      for (const member of gone) {
        stored.delete(member)
        live.delete(member)
        archived.delete(member)
      }
      if (options.onDelete) options.onDelete(gone)
      dispatch('workspace/session-deleted', { sessionIds: gone })
      return gone
    },
  }

  const sessionPersistence = options.sessionPersistence ?? {
    async stat(id) {
      headerReads.push(id)
      if (options.statFailure?.[id] !== undefined) throw new Error(options.statFailure[id])
      return stored.get(id)
    },
  }
  const sessions = options.sessions ?? {
    get(id) { return live.get(id) },
  }
  const webServer = {
    register(registration) {
      assert.equal(registration.kind, 'exact')
      routes.set(registration.path, registration)
      return () => {
        if (routes.get(registration.path) === registration) routes.delete(registration.path)
      }
    },
  }

  const base = {
    effect(register) {
      const stop = register()
      return typeof stop === 'function' ? stop : () => {}
    },
    get(serviceName) {
      if (serviceName === 'webServer') return webServer
      if (serviceName === 'workspaceRegistry') return registry
      if (serviceName === 'sessionPersistence') return sessionPersistence
      if (serviceName === 'sessions') return sessions
      return undefined
    },
    on(eventName, listener) {
      const list = handlersByName.get(eventName) ?? []
      list.push(listener)
      handlersByName.set(eventName, list)
      return () => {
        const current = handlersByName.get(eventName) ?? []
        const index = current.indexOf(listener)
        if (index !== -1) current.splice(index, 1)
      }
    },
    emit(eventName, ...args) {
      events.push([eventName, ...args])
    },
    logger: {
      warn(message) { warnings.push(String(message)) },
    },
  }
  // Property reads are admitted for the services named in `inject` (Cordis
  // allows those) and for Cordis core members; anything else throws, so a
  // stray `ctx.baseDir`-style read fails the test the way it fails in DSH.
  const serviceObjects = {
    webServer,
    workspaceRegistry: registry,
    sessionPersistence,
    sessions,
  }
  const ctx = new Proxy(base, {
    get(object, property) {
      if (property in object) return object[property]
      if (typeof property === 'string' && property in serviceObjects) return serviceObjects[property]
      if (typeof property === 'symbol') return undefined
      throw new Error(`cannot get property "${String(property)}" without inject`)
    },
    has(object, property) { return property in object },
  })

  return {
    ctx,
    registry,
    stored,
    live,
    archived,
    deleteCalls,
    headerReads,
    events,
    warnings,
    routes,
    dispatch,
  }
}

/** Invoke one registered route handler and resolve its JSON response. */
function callRoute(route, options = {}) {
  const { method = 'POST', body, headers = {} } = options
  const handler = route.handler
  return new Promise((resolve, reject) => {
    const chunks = body === undefined
      ? []
      : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
    const req = Readable.from(chunks)
    req.method = method
    req.headers = headers
    const res = {
      statusCode: 0,
      headers: {},
      writeHead(status, responseHeaders) {
        this.statusCode = status
        this.headers = responseHeaders
      },
      end(payload) {
        resolve({
          status: this.statusCode,
          headers: this.headers,
          body: payload ? JSON.parse(payload) : undefined,
        })
      },
    }
    Promise.resolve(handler(req, res)).catch(reject)
  })
}

const TRUSTED_HEADERS = { 'sec-fetch-site': 'same-origin', host: '127.0.0.1:3000' }

function post(fixture, path, body, headers = TRUSTED_HEADERS) {
  const route = fixture.routes.get(path)
  assert.ok(route, `${path} is registered`)
  return callRoute(route, { method: 'POST', body, headers })
}

test('exports the plugin contract DSH reads', () => {
  assert.equal(name, 'better-archive')
  assert.deepEqual([...inject].sort(), ['sessionPersistence', 'sessions', 'webServer', 'workspaceRegistry'])
  assert.equal(typeof apply, 'function')
})

test('the plugin exposes only the archive management routes', () => {
  const fixture = makeContext()
  apply(fixture.ctx)

  assert.deepEqual([...fixture.routes.keys()].sort(), [
    '/archived/delete',
    '/archived/delete-all',
    '/archived/delete-project',
    '/archived/delete-selected',
    '/archived/entries',
  ])
  // The restart-pending marker routes and the old plugin-owned unarchive routes
  // are gone: DSH 0.4 deletes live sessions in place and owns unarchiving.
  assert.equal(fixture.routes.has('/archived/pending'), false)
  assert.equal(fixture.routes.has('/archived/clear-pending'), false)
  assert.equal(fixture.routes.has('/archived/unarchive'), false)
  assert.equal(fixture.routes.has('/archived/unarchive-selected'), false)
  assert.equal(fixture.routes.get('/archived/delete').kind, 'exact')
})

test('apply rejects a workspace registry without the 0.4 deletion API', () => {
  const oldRegistry = {
    archivedSessionIds: [],
    requireState() { return { archivedSessionIds: [] } },
    setState() {},
    enqueueOperation(fn) { return fn() },
    replaceHeaderIndex() {},
  }
  const fixture = makeContext()
  const oldCtx = new Proxy(
    {
      effect: (register) => register(),
      get: (serviceName) => {
        if (serviceName === 'workspaceRegistry') return oldRegistry
        if (serviceName === 'sessionPersistence') return fixture.ctx.get('sessionPersistence')
        if (serviceName === 'sessions') return fixture.ctx.get('sessions')
        if (serviceName === 'webServer') return fixture.ctx.get('webServer')
        return undefined
      },
      on() { return () => {} },
      emit() {},
      logger: { warn() {} },
    },
    {
      get(object, property) {
        if (property in object) return object[property]
        if (typeof property === 'symbol') return undefined
        throw new Error(`cannot get property "${String(property)}" without inject`)
      },
    },
  )
  assert.throws(
    () => apply(oldCtx),
    /unsupported DSH workspace registry: missing deleteSession/,
  )
})

test('the host half uses only the public 0.4 workspace deletion API', async () => {
  const source = await import('node:fs/promises').then((fs) =>
    fs.readFile(new URL('../lib/index.js', import.meta.url), 'utf8'),
  )
  for (const privateMember of ['requireState', 'setState', 'enqueueOperation', 'replaceHeaderIndex', 'detachSession', 'attachSession']) {
    assert.ok(!source.includes(privateMember), `${privateMember} must not be used by the plugin`)
  }
  assert.ok(source.includes('deleteSession'), 'deletion goes through workspaceRegistry.deleteSession')
  assert.ok(source.includes("'workspace/session-deleted'"), 'gone sessions are announced from DSH\'s own event')

  // And the fixture proves it at runtime: the fake registry has none of the
  // private queue methods, yet every route works.
  const fixture = makeContext()
  assert.doesNotThrow(() => apply(fixture.ctx))
})

test('same-origin metadata is required for mutating routes', async () => {
  const fixture = makeContext({ ids: ['s1', 's2', 's3'], cwd: 'C:/project' })
  apply(fixture.ctx)

  // A cross-site browser request is refused before the route body runs.
  const crossSite = await post(fixture, '/archived/delete', { sessionId: 's1' }, {
    host: '127.0.0.1:3000',
    'sec-fetch-site': 'cross-site',
    origin: 'https://evil.example',
  })
  assert.equal(crossSite.status, 403)
  assert.equal(crossSite.body.error, 'untrusted request')
  assert.deepEqual(fixture.deleteCalls, [])
  assert.ok(fixture.archived.has('s1'))

  // Same-site (another local port) is not same-origin.
  const sameSite = await post(fixture, '/archived/delete', { sessionId: 's1' }, {
    host: '127.0.0.1:3000',
    'sec-fetch-site': 'same-site',
  })
  assert.equal(sameSite.status, 403)
  assert.deepEqual(fixture.deleteCalls, [])

  // A foreign Origin without fetch metadata is refused too.
  const foreignOrigin = await post(fixture, '/archived/delete', { sessionId: 's1' }, {
    host: '127.0.0.1:3000',
    origin: 'https://evil.example',
  })
  assert.equal(foreignOrigin.status, 403)

  // Matching Origin is the app's own page.
  const matchingOrigin = await post(fixture, '/archived/delete', { sessionId: 's1' }, {
    host: '127.0.0.1:3000',
    origin: 'http://127.0.0.1:3000',
  })
  assert.equal(matchingOrigin.status, 200, JSON.stringify(matchingOrigin.body))
  assert.deepEqual(fixture.deleteCalls, ['s1'])

  // Fetch metadata `none` (direct navigation / privacy-preserving context) is trusted.
  const none = await post(fixture, '/archived/delete', { sessionId: 's2' }, {
    host: '127.0.0.1:3000',
    'sec-fetch-site': 'none',
  })
  assert.equal(none.status, 200)
  assert.deepEqual(fixture.deleteCalls, ['s1', 's2'])

  // No fetch metadata and no Origin is a local tool, not a browser forgery.
  const bare = await post(fixture, '/archived/delete', { sessionId: 's3' }, {})
  assert.equal(bare.status, 200)
})

test('delete uses workspaceRegistry.deleteSession immediately for cold and live sessions', async () => {
  // Cold session: record resolves from persistence.stat, notification comes
  // from the workspace/session-deleted event.
  const cold = makeContext({ ids: ['cold-1'], cwd: 'C:/project' })
  apply(cold.ctx)
  const coldResult = await post(cold, '/archived/delete', { sessionId: 'cold-1' })
  assert.equal(coldResult.status, 200)
  assert.deepEqual(coldResult.body, { archived: [], deleted: 1 })
  assert.deepEqual(cold.deleteCalls, ['cold-1'])
  assert.deepEqual(cold.headerReads, ['cold-1'])
  assert.equal(cold.stored.has('cold-1'), false, 'DSH deletion removed stored session data')
  assert.deepEqual(cold.events, [['api-session/removed', 'cold-1']])

  // Live session: header comes from the session store (no persistence read),
  // and DSH's deleteSession stops/removes it in place — no pending marker,
  // no restart scheduling.
  const live = makeContext({ ids: ['live-1'], live: ['live-1'] })
  apply(live.ctx)
  const liveResult = await post(live, '/archived/delete', { sessionId: 'live-1' })
  assert.equal(liveResult.status, 200)
  assert.deepEqual(liveResult.body, { archived: [], deleted: 1 })
  assert.deepEqual(live.deleteCalls, ['live-1'])
  assert.deepEqual(live.headerReads, [], 'a live session header is read from the session store')
  assert.equal(live.live.has('live-1'), false)
  assert.deepEqual(live.events, [['api-session/removed', 'live-1']])
})

test('single delete refuses ids that are not archived and leaves them untouched', async () => {
  const fixture = makeContext({ ids: ['s1'], archived: [] })
  apply(fixture.ctx)

  const result = await post(fixture, '/archived/delete', { sessionId: 's1' })
  assert.equal(result.status, 500)
  assert.match(result.body.error, /session 's1' is not archived/)
  assert.deepEqual(fixture.deleteCalls, [])
  assert.ok(fixture.stored.has('s1'))
  assert.deepEqual(fixture.events, [])
})

test('a stale archive entry stays archived and is reported instead of failing a bulk request', async () => {
  const fixture = makeContext({ ids: ['s1', 's2'], archived: ['s1', 's2'], missing: ['s2'] })
  apply(fixture.ctx)

  const result = await post(fixture, '/archived/delete-all', { confirm: true })
  assert.equal(result.status, 200)
  assert.equal(result.body.deleted, 1)
  assert.deepEqual(result.body.archived, ['s2'])
  assert.equal(result.body.unresolved.length, 1)
  assert.equal(result.body.unresolved[0].id, 's2')
  assert.match(result.body.unresolved[0].error, /no stored session data/)
  assert.deepEqual(fixture.deleteCalls, ['s1'])
  assert.deepEqual(fixture.events, [['api-session/removed', 's1']])

  // The same entry on a single delete reports the error and stays archived.
  const single = await post(fixture, '/archived/delete', { sessionId: 's2' })
  assert.equal(single.status, 500)
  assert.match(single.body.error, /no stored session data/)
  assert.deepEqual(fixture.deleteCalls, ['s1'])
  assert.ok(fixture.archived.has('s2'))
})

test('delete-all refuses to run without the explicit confirmation flag', async () => {
  const fixture = makeContext({ ids: ['s1'] })
  apply(fixture.ctx)

  const missing = await post(fixture, '/archived/delete-all', {})
  assert.equal(missing.status, 400)
  assert.equal(missing.body.error, 'confirmation required')
  const wrong = await post(fixture, '/archived/delete-all', { confirm: 'true' })
  assert.equal(wrong.status, 400)
  assert.deepEqual(fixture.deleteCalls, [])

  const confirmed = await post(fixture, '/archived/delete-all', { confirm: true })
  assert.equal(confirmed.status, 200)
  assert.deepEqual(confirmed.body, { archived: [], deleted: 1 })
  assert.deepEqual(fixture.deleteCalls, ['s1'])
})

test('delete-project filters by normalized, case-insensitive cwd', async () => {
  const fixture = makeContext({
    ids: ['s1', 's2', 's3', 's4'],
    cwds: { s1: 'C:/Shared', s2: 'c:/shared', s3: 'C:/Other', s4: 'C:/Other' },
  })
  apply(fixture.ctx)

  const result = await post(fixture, '/archived/delete-project', { cwd: 'C:\\SHARED' })
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, { archived: ['s3', 's4'], deleted: 2 })
  assert.deepEqual(fixture.deleteCalls, ['s1', 's2'])
  assert.equal(fixture.headerReads.length, 4, 'every archived header is resolved to know its cwd')
})

test('delete-selected resolves only the listed archived ids', async () => {
  const fixture = makeContext({ ids: ['s1', 's2', 's3'], cwds: { s1: 'C:/a', s2: 'C:/b', s3: 'C:/c' } })
  apply(fixture.ctx)

  const result = await post(fixture, '/archived/delete-selected', {
    sessionIds: ['s1', 's3', 'not-archived', 's1'],
  })
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, { archived: ['s2'], deleted: 2 })
  assert.deepEqual(fixture.deleteCalls, ['s1', 's3'])
  assert.deepEqual(fixture.headerReads, ['s1', 's3'], 'only the selected ids are resolved')
  assert.deepEqual(fixture.events, [['api-session/removed', 's1'], ['api-session/removed', 's3']])

  const empty = await post(fixture, '/archived/delete-selected', { sessionIds: [] })
  assert.equal(empty.status, 400)
  assert.equal(empty.body.error, 'sessionIds is required')
  const missing = await post(fixture, '/archived/delete-selected', {})
  assert.equal(missing.status, 400)
})

test('a partial bulk failure reports what was already deleted', async () => {
  const fixture = makeContext({
    ids: ['s1', 's2', 's3'],
    deleteFailures: { s2: 'disk locked' },
  })
  apply(fixture.ctx)

  const result = await post(fixture, '/archived/delete-all', { confirm: true })
  assert.equal(result.status, 500)
  assert.match(result.body.error, /1 session\(s\) were deleted before 's2' failed: disk locked/)
  assert.deepEqual(result.body.deleted, ['s1'])
  assert.deepEqual(result.body.archived, ['s2', 's3'])
  assert.deepEqual(fixture.deleteCalls, ['s1', 's2'])
  assert.deepEqual(fixture.events, [['api-session/removed', 's1']], 'only gone sessions are announced')
})

test('workspace/session-deleted announces every gone member, including descendants', async () => {
  const fixture = makeContext({
    ids: ['s1'],
    archived: ['s1'],
    descendants: { s1: ['subagent-1', 'side-1'] },
  })
  apply(fixture.ctx)

  const result = await post(fixture, '/archived/delete', { sessionId: 's1' })
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, { archived: [], deleted: 1 })
  assert.deepEqual(fixture.events, [
    ['api-session/removed', 's1'],
    ['api-session/removed', 'subagent-1'],
    ['api-session/removed', 'side-1'],
  ])

  // Deletions driven by other callers (DSH's own UI or future remotes) are
  // forwarded too, because the plugin listens to DSH's announcement event.
  fixture.events.length = 0
  fixture.dispatch('workspace/session-deleted', { sessionIds: ['other-1', 'other-child'] })
  assert.deepEqual(fixture.events, [
    ['api-session/removed', 'other-1'],
    ['api-session/removed', 'other-child'],
  ])
})

test('malformed bodies and wrong methods are rejected with JSON errors', async () => {
  const fixture = makeContext()
  apply(fixture.ctx)

  const invalidBody = await post(fixture, '/archived/delete', 'not json')
  assert.equal(invalidBody.status, 400)
  assert.equal(invalidBody.body.error, 'invalid body')

  const missingField = await post(fixture, '/archived/delete', {})
  assert.equal(missingField.status, 400)
  assert.equal(missingField.body.error, 'sessionId is required')

  const wrongMethod = await callRoute(fixture.routes.get('/archived/delete'), { method: 'GET' })
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.body.error, 'method not allowed')
  assert.deepEqual(fixture.deleteCalls, [])
})

test('the entries route reads and persists the display preference', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const home = await mkdtemp(join(tmpdir(), 'dsh-better-archive-test-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const fixture = makeContext()
    apply(fixture.ctx)
    const route = fixture.routes.get('/archived/entries')

    const initial = await callRoute(route, { method: 'GET', headers: {} })
    assert.equal(initial.status, 200)
    assert.deepEqual(initial.body, { sidebarEntry: true, settingsEntry: true })

    const saved = await callRoute(route, {
      method: 'POST',
      body: { sidebarEntry: false },
      headers: TRUSTED_HEADERS,
    })
    assert.equal(saved.status, 200)
    assert.deepEqual(saved.body, { sidebarEntry: false, settingsEntry: true })

    const stored = JSON.parse(await readFile(join(home, 'plugin-data', 'better-archive', 'entries.json'), 'utf8'))
    assert.deepEqual(stored, { sidebarEntry: false, settingsEntry: true })

    const bothOff = await callRoute(route, {
      method: 'POST',
      body: { sidebarEntry: false, settingsEntry: false },
      headers: TRUSTED_HEADERS,
    })
    assert.equal(bothOff.status, 400)
    assert.equal(bothOff.body.error, 'at least one entry must stay enabled')
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})
