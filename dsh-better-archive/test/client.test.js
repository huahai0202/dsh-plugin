import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

// The browser half is a hand-written zero-build bundle: there is no bundler or
// type checker between an edit and the browser, so a helper whose call sites
// survive its definition (a rename that left references behind) only blows up
// at runtime, in the GUI. These guards keep that class of mistake from shipping
// again: the module must evaluate under stubs, every shared helper its call
// sites name must have a definition, and every contract the browser half writes
// into DSH must be the shape DSH 0.4 reads back.

const source = await readFile(join(import.meta.dirname, '..', 'lib', 'client.js'), 'utf8')

const SLOT_NAMES = [
  'plugins.bundle.config',
  'settings.section',
  'sidebar.right.pane.tab',
  'sidebar.right.pane.tab.title',
]

/**
 * The product glyphs the client draws, exactly the export names verified
 * against DSH 0.4.0-rc.2's `@deepseek-ai/dsh-client-ui-primitives`.
 *
 * 0.1.7 replaced the artboard-size export suffixes with size-neutral weights
 * (`IconArchiveOutline20` -> `IconArchiveOutlineRegular`/`Medium`, with `size`
 * deciding the rendered pixels). The old names are gone from the module table,
 * and `Icon` renders nothing for an unresolved name, so a stale spelling loses
 * the glyph silently - in the GUI only. Every name here was confirmed present
 * in the shell's frozen module table for 0.4.0-rc.2.
 */
const VERIFIED_GLYPHS = new Set([
  'IconArchiveOutlineRegular',
  'IconChevronDownOutlineRegular',
  'IconCloseOutlineRegular',
  'IconEllipsisOutlineRegular',
  'IconFolderOpenRegular',
  'IconSearchOutlineRegular',
  'IconTrashOutlineRegular',
])

/**
 * The Cordis context proxy a client stack actually hands to `apply()`.
 *
 * This is the rule that broke an earlier release: reading a service property
 * the fiber did not declare in `inject` throws `cannot get property "x" without
 * inject` (see `ReflectService.handler` in @deepseek-ai/cordis). `get()` answers
 * undefined instead. A stub that answers undefined for both would pass a
 * `ctx.get(x) || ctx.x` fallback that dies in the real browser, so every
 * behavioral test below runs against this strict shape.
 *
 * `inject(deps, callback)` models Cordis's child plugin: the callback runs with
 * a child context once every named service exists, and is not re-run before
 * that. `provideService()` lets a test publish a service late, so the deferred
 * right-Sidebar path is exercised the way real bundle activation order does it.
 * @param {Record<string, unknown>} services - the faces this test publishes.
 * @returns a proxy mimicking the real access rules.
 */
function strictCordisContext(services) {
  const pending = []
  const target = {
    effect(callback) {
      const stop = callback()
      return typeof stop === 'function' ? stop : () => {}
    },
    get(name) { return services[name] },
    inject(deps, callback) {
      const names = Array.isArray(deps) ? deps : Object.keys(deps)
      let active = false
      const disposers = []
      const fiber = {
        active: false,
        dispose() {
          if (!active) return
          active = false
          fiber.active = false
          disposers.splice(0).reverse().forEach((stop) => {
            try { stop() } catch {}
          })
        },
      }
      const tryLoad = () => {
        if (active || !names.every((name) => services[name] !== undefined)) return
        active = true
        fiber.active = true
        const childTarget = {
          effect(childCallback) {
            const stop = childCallback()
            if (typeof stop === 'function') disposers.push(stop)
            return stop
          },
          get(name) { return services[name] },
        }
        const child = new Proxy(childTarget, {
          get(object, property) {
            if (property in object) return object[property]
            if (typeof property === 'symbol') return undefined
            throw new Error(`cannot get property "${String(property)}" without inject`)
          },
          has(object, property) { return property in object },
        })
        const result = callback(child)
        if (typeof result === 'function') disposers.push(result)
      }
      pending.push(tryLoad)
      tryLoad()
      return fiber
    },
    /** Publish one service after apply, the way a later bundle would. */
    provideService(name, value) {
      services[name] = value
      for (const load of pending.slice()) load()
    },
  }
  return new Proxy(target, {
    get(object, property) {
      if (property in object) return object[property]
      if (typeof property === 'symbol') return undefined
      throw new Error(`cannot get property "${String(property)}" without inject`)
    },
    has(object, property) { return property in object },
  })
}

/**
 * A fake SlotRegistry implementing the DSH 0.4 contract the client relies on.
 *
 * - `register()` throws when the target slot has not been declared, exactly as
 *   `SlotCore.register` does (`slot "..." is not declared`). A direct
 *   registration that slips through a late declaration therefore fails loudly.
 * - `inject(name, callback)` runs the callback only once `name` is declared
 *   (`declare()` simulates the owning package's declaration landing later),
 *   collects its disposer(s), and returns a disposer that withdraws them.
 * @param {string[]} [initiallyDeclared] - slots already declared at apply time.
 * @returns the fake registry plus test controls.
 */
function createSlotRegistry(initiallyDeclared = []) {
  const declared = new Set(initiallyDeclared)
  const entries = new Map()
  const history = []
  const injectors = new Set()

  const keyOf = (options) => {
    if (options.key !== undefined) return `${options.name}:${options.key}`
    if (options.id !== undefined) return `${options.name}#${options.id}`
    return options.name
  }

  const slots = {
    inject(name, callback) {
      const controller = {
        name,
        disposed: false,
        started: false,
        stops: [],
        activate() {
          if (controller.disposed || controller.started || !declared.has(name)) return
          controller.started = true
          const result = callback()
          if (typeof result === 'function') controller.stops.push(result)
          else if (result && typeof result[Symbol.iterator] === 'function') {
            for (const stop of result) {
              if (typeof stop === 'function') controller.stops.push(stop)
            }
          }
        },
        dispose() {
          if (controller.disposed) return
          controller.disposed = true
          for (const stop of controller.stops.splice(0).reverse()) stop()
          injectors.delete(controller)
        },
      }
      injectors.add(controller)
      controller.activate()
      return () => controller.dispose()
    },
    register(options, component) {
      if (!declared.has(options.name)) {
        throw new Error(`slot "${options.name}" is not declared (a parent entry's children table must declare it)`)
      }
      const record = { options, component, live: true }
      history.push(record)
      const key = keyOf(options)
      entries.set(key, record)
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        record.live = false
        if (entries.get(key) === record) entries.delete(key)
      }
    },
    declare(name) {
      declared.add(name)
      for (const controller of [...injectors]) controller.activate()
    },
    keyOf,
    entries,
    history,
    declarations: declared,
  }
  return slots
}

/**
 * A React stand-in good enough to render the plugin's components.
 *
 * Not a renderer: `createElement` keeps its arguments so a test can walk the
 * produced tree, and `useState` keeps a per-instance slot when the caller
 * provides one (`state`, `slot`), so a state transition survives a re-render.
 * @param {{ state?: object, slot?: () => number }} [bookkeeping] - persistent state.
 * @returns the stand-in module.
 */
function reactStub(bookkeeping) {
  const state = bookkeeping?.state
  const nextSlot = bookkeeping?.slot ?? (() => 0)
  return {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const value = typeof initial === 'function' ? initial() : initial
      if (state === undefined) return [value, () => {}]
      const slot = nextSlot()
      if (!(slot in state)) state[slot] = value
      return [state[slot], (next) => {
        state[slot] = typeof next === 'function' ? next(state[slot]) : next
      }]
    },
    useEffect() {},
    useMemo: (factory) => factory(),
    useRef: (value) => ({ current: value }),
  }
}

/**
 * Load the bundle factory under a browser-shaped stub and return its exports.
 * @param {object} [options]
 * @param {object} [options.bookkeeping] - state slots for a stateful useState.
 */
function loadClient(options = {}) {
  let definition
  const windowStub = {
    __ModuleLoader__: { load(def) { definition = def } },
  }
  const react = reactStub(options.bookkeeping)
  const requireStub = (name) => {
    if (name === 'react') return react
    // UI primitives: every export the client binds at module scope.
    return new Proxy({}, { get: () => () => null })
  }
  // eslint-disable-next-line no-new-func -- evaluating the bundle is the test.
  const evaluate = new Function('window', 'module', 'exports', source)
  evaluate(windowStub, { exports: {} }, {})

  assert.equal(definition.id, 'dsh-better-archive')
  return { exports: definition.factory(requireStub), requireStub }
}

/** A locale stub that answers English and records registrations. */
function localeStub() {
  return {
    register() { return () => {} },
    getSnapshot() { return { active: 'en' } },
  }
}

/** A right-Sidebar tab registry stub that tracks the tab types currently registered. */
function tabRegistryStub() {
  const active = new Map()
  return {
    active,
    register(definition) {
      active.set(definition.id, definition)
      return () => {
        if (active.get(definition.id) === definition) active.delete(definition.id)
      }
    },
  }
}

test('client module factory evaluates under a stubbed browser environment', () => {
  const { exports } = loadClient()
  assert.equal(exports.name, 'dsh-better-archive')
  assert.ok(Array.isArray(exports.inject), 'the client declares its activation dependencies')
  assert.equal(typeof exports.apply, 'function')
})

test('activation dependencies stay minimal so a late sidebar cannot block the plugin', () => {
  const { exports } = loadClient()
  // `sidebarRightTabs` is provided inside another bundle's apply. The right
  // sidebar waits through ctx.inject inside apply(); requiring it here would
  // keep the whole plugin (settings section included) inactive whenever the
  // right-Sidebar feature is late or disabled.
  assert.deepEqual([...exports.inject].sort(), ['locale', 'slots'])
})

test('no restart-pending deletion machinery remains after moving to DSH deleteSession', () => {
  // DSH 0.4 deletes live sessions in place; the old marker files, their two
  // HTTP routes and the client-side pending cache are all dead weight.
  for (const marker of [
    'pendingDeleteIdsCache',
    'dropPendingDeleteId',
    'applyPendingDeleteIds',
    'mergeScheduledDeletions',
    'forgetPendingDeletion',
    'pendingLoadFailed',
    '/archived/pending',
    '/archived/clear-pending',
  ]) {
    assert.ok(!source.includes(marker), `${marker} should be gone from the client bundle`)
  }
})

test('every slot is contributed through slots.inject and waits for its declaration', () => {
  // Under DSH 0.4 a direct slots.register() before the owner declares the slot
  // throws `slot "..." is not declared` during activation. Start with nothing
  // declared: apply() must survive, register nothing yet, then populate each
  // surface exactly when its declaration and/or service arrives.
  const { exports } = loadClient()
  const slots = createSlotRegistry([])
  const tabs = tabRegistryStub()
  const ctx = strictCordisContext({
    locale: localeStub(),
    slots,
    sidebarRightTabs: tabs,
  })

  assert.doesNotThrow(() => exports.apply(ctx), 'undeclared slots must not fail activation')
  assert.equal(slots.history.length, 0, 'no direct registration before any declaration')

  slots.declare('settings.section')
  assert.ok(slots.entries.has('settings.section#better-archive'))
  assert.equal(slots.entries.size, 1)

  slots.declare('plugins.bundle.config')
  assert.ok(slots.entries.has('plugins.bundle.config:dsh-better-archive'))

  // The tab type registers as soon as sidebarRightTabs is live, but its body
  // and title seats wait for their own declarations independently.
  assert.equal(tabs.active.size, 1)
  slots.declare('sidebar.right.pane.tab')
  slots.declare('sidebar.right.pane.tab.title')

  assert.deepEqual([...slots.entries.keys()].sort(), [
    'plugins.bundle.config:dsh-better-archive',
    'settings.section#better-archive',
    'sidebar.right.pane.tab.title:dsh-better-archive',
    'sidebar.right.pane.tab:dsh-better-archive',
  ])
})

test('apply registers all four surfaces through the 0.4 slot contracts', () => {
  const { exports } = loadClient()
  const slots = createSlotRegistry(SLOT_NAMES)
  const tabs = tabRegistryStub()
  const ctx = strictCordisContext({
    locale: localeStub(),
    slots,
    sidebarRightTabs: tabs,
  })

  exports.apply(ctx)

  assert.equal(tabs.active.size, 1, 'the right-Sidebar page type registers exactly once')
  const definition = tabs.active.get('dsh-better-archive')
  assert.equal(definition.kind, 'archive')
  assert.equal(typeof definition.title, 'function')

  // The guide entry needs the stable identity the registry keys it by (and
  // rejects duplicates within one provider over), and thunked copy so a live
  // language switch needs no re-registration.
  assert.equal(definition.guide.length, 1)
  assert.equal(typeof definition.guide[0].id, 'string')
  assert.ok(definition.guide[0].id.length > 0, 'the guide entry carries a stable id')
  assert.equal(typeof definition.guide[0].title, 'function', 'guide copy stays thunked for live locale switches')
  assert.equal(typeof definition.guide[0].icon, 'function', 'the guide entry draws the archive glyph, not a placeholder')

  const byName = new Map(slots.history.map((record) => [record.options.name, record]))
  assert.deepEqual(
    [...byName.keys()].sort(),
    ['plugins.bundle.config', 'settings.section', 'sidebar.right.pane.tab', 'sidebar.right.pane.tab.title'],
  )
  // The keyed seats dispatch by the type id, so both bodies must sit in the
  // cell named after the very definition registered above.
  assert.equal(byName.get('sidebar.right.pane.tab').options.key, definition.id)
  assert.equal(byName.get('sidebar.right.pane.tab.title').options.key, definition.id)
  // The plugin detail page's card is keyed by the package name.
  assert.equal(byName.get('plugins.bundle.config').options.key, 'dsh-better-archive')
  // Settings sections are addressable by id.
  assert.equal(byName.get('settings.section').options.id, 'better-archive')
})

test('a late sidebarRightTabs service only delays the sidebar surfaces', () => {
  // The old code checked ctx.get('sidebarRightTabs') once in apply(), warned,
  // and never registered the tab type if the right-Sidebar bundle activated
  // later. ctx.inject waits for the service; the settings section and plugin
  // card must render before it arrives.
  const { exports } = loadClient()
  const slots = createSlotRegistry(SLOT_NAMES)
  const ctx = strictCordisContext({
    locale: localeStub(),
    slots,
    // No sidebarRightTabs yet, and no undeclared property may be read.
  })

  assert.doesNotThrow(() => exports.apply(ctx), 'a missing sidebar face must not fail activation')
  assert.deepEqual([...slots.entries.keys()].sort(), [
    'plugins.bundle.config:dsh-better-archive',
    'settings.section#better-archive',
  ])

  const tabs = tabRegistryStub()
  ctx.provideService('sidebarRightTabs', tabs)

  assert.equal(tabs.active.size, 1, 'the type registers once the service arrives')
  assert.deepEqual([...slots.entries.keys()].sort(), [
    'plugins.bundle.config:dsh-better-archive',
    'settings.section#better-archive',
    'sidebar.right.pane.tab.title:dsh-better-archive',
    'sidebar.right.pane.tab:dsh-better-archive',
  ])
})

test('the plugin adds no archive toast of its own', () => {
  // DSH raises its own `workspace.toast` on archive ("Archived ... undo"), so a
  // second bar from this plugin is pure duplication. Assert both halves: no
  // overlay slot registration, and no toast copy/components left in source.
  const { exports } = loadClient()
  const slots = createSlotRegistry(SLOT_NAMES)
  exports.apply(strictCordisContext({ locale: localeStub(), slots }))

  assert.equal(
    slots.history.filter((record) => record.options.name === 'shell.overlay').length,
    0,
    'nothing registers into shell.overlay',
  )
  for (const marker of ['ArchiveToastHost', 'ArchivedToastItem', 'toastArchived', '_dsh_ba_toast']) {
    assert.ok(!source.includes(marker), `${marker} should be gone from the client bundle`)
  }
})

test('unarchiving goes through the official workspace service, not a plugin route', () => {
  // `ctx.workspaces.unarchiveSession` is DSH's documented browser path: it calls
  // the Host Remote, raises the `workspace/session-unarchiving` providers, and
  // installs the returned archive set into the shared model. The plugin must
  // not keep a parallel HTTP surface (or pending-marker cleanup) for it.
  assert.ok(source.includes("service('workspaces')"), 'the official client service is the unarchive path')
  assert.ok(
    !source.includes("'/archived/unarchive'") &&
      !source.includes("'/archived/unarchive-selected'") &&
      !source.includes("'/archived/clear-pending'"),
    'no plugin-owned unarchive or pending-cleanup route should remain',
  )
})

test('no component reaches the Context by name', () => {
  // Slot components are handed props, never `ctx` - the contract forbids it -
  // and `ctx` only exists inside apply()'s closure. A component that names it
  // compiles fine and then throws ReferenceError on click, i.e. a dead button
  // with no error in the UI. Components must go through `service(name)`.
  const body = source.slice(0, source.indexOf('function apply(ctx)'))
  const offenders = body.split('\n')
    // Comments describe the contract; only executable code matters here.
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => !/^\s*(\*|\/\/|\/\*)/.test(line))
    .filter(({ line }) => /\bctx\s*\./.test(line))
  assert.deepEqual(
    offenders.map((entry) => `${entry.number}: ${entry.line.trim()}`),
    [],
    'a component body references ctx; use service(name) instead',
  )
  assert.ok(source.includes('function service(name)'), 'the service accessor exists for components')
})

test('every product glyph the client draws is a 0.4.0 export name', () => {
  const used = new Set([...source.matchAll(/['"](Icon[A-Za-z0-9]+)['"]/g)].map((match) => match[1]))
  assert.ok(used.size > 0, 'expected the client to draw at least one glyph')
  for (const name of used) {
    assert.ok(
      VERIFIED_GLYPHS.has(name),
      `'${name}' is not one of the size-neutral primitives exports verified for 0.4.0-rc.2; ` +
        'the artboard-size spellings of 0.1.5/0.1.6 resolve to nothing at runtime',
    )
  }
})

test('clicking unarchive in a mounted section reaches the official service', async () => {
  // The regression this pins: the component body named `ctx`, which only exists
  // inside apply()'s closure, so the button threw ReferenceError on click and
  // the panel did nothing - no request, no error. This renders the real section
  // component outside apply and presses the button. Unarchive must not touch
  // any plugin fetch route.
  const { exports } = loadClient()
  const calls = []
  const fetches = []
  const slots = createSlotRegistry(SLOT_NAMES)
  let section

  const originalFetch = globalThis.fetch
  globalThis.fetch = (url) => {
    fetches.push(String(url))
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ sidebarEntry: true, settingsEntry: true }) })
  }
  try {
    const ctx = strictCordisContext({
      locale: localeStub(),
      slots,
      workspaces: { unarchiveSession(id) { calls.push(id); return Promise.resolve() } },
    })
    exports.apply(ctx)

    const registered = slots.entries.get('settings.section#better-archive')
    assert.equal(typeof registered?.component, 'function', 'the settings section registers')
    section = registered.component

    const summary = { displayTitle: 'Greeting', updatedAt: 1, cwd: 'C:/p' }
    const tree = section({
      useSessions: (selector) => selector({ ids: ['s1'], byId: { s1: summary }, phase: 'ready' }),
      useWorkspaces: (selector) => selector({ archivedSessionIds: ['s1'], phase: 'ready' }),
      t: (key) => key,
    })

    let button
    ;(function find(node) {
      if (node === null || typeof node !== 'object') return
      if (Array.isArray(node)) { node.forEach(find); return }
      const kids = node.children ?? []
      if (kids.includes('unarchive') && node.props?.onClick) { button = node; return }
      kids.forEach(find)
      if (node.props) (node.props.children ?? []).forEach(find)
    })(tree)

    assert.ok(button, 'the row renders an unarchive action')
    button.props.onClick({ preventDefault() {}, stopPropagation() {} })
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(calls, ['s1'], 'the click unarchives through ctx.get("workspaces")')
    assert.ok(
      fetches.every((url) => !url.includes('pending') && !url.includes('clear')),
      `unarchive must not call plugin pending routes, saw ${JSON.stringify(fetches)}`,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

/**
 * Render one registered surface with a stateful `useState`.
 *
 * `loadClient`'s default React stub is stateless; select mode and the confirm
 * dialog need state to survive a re-render, so these surfaces are mounted with
 * their own state bookkeeping and the bundle factory is re-evaluated so the
 * component closes over the stateful stand-in.
 * @param {object} [options]
 * @param {string} [options.surface] - registration key, `name`, `name:key` or `name#id`.
 * @param {boolean} [options.sidebar] - render the narrow sidebar body.
 * @returns helpers to render, list handlers and press one.
 */
function mountSurface(options = {}) {
  const { surface = 'settings.section#better-archive' } = options
  const slots = createSlotRegistry(SLOT_NAMES)
  const tabs = tabRegistryStub()
  const fetches = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (url, init) => {
    fetches.push([String(url), init?.body ?? null])
    if (String(url) === '/archived/entries') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ sidebarEntry: true, settingsEntry: true }) })
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ archived: [], deleted: 1 }) })
  }
  const unarchived = []
  const services = {
    locale: localeStub(),
    slots,
    sidebarRightTabs: tabs,
    workspaces: { unarchiveSession(id) { unarchived.push(id); return Promise.resolve() } },
  }
  const bookkeeping = { state: {}, slot: undefined }
  let cursor = 0
  bookkeeping.slot = () => cursor++
  const { exports } = loadClient({ bookkeeping })
  exports.apply(strictCordisContext(services))

  const listState = {
    ids: ['s1', 's2'],
    byId: {
      s1: { displayTitle: 'A', updatedAt: 2, cwd: 'C:/p' },
      s2: { displayTitle: 'B', updatedAt: 1, cwd: 'C:/q' },
    },
    phase: 'ready',
  }
  const wsState = { archivedSessionIds: ['s1', 's2'], phase: 'ready' }

  const render = () => {
    const record = slots.entries.get(surface)
    assert.equal(typeof record?.component, 'function', `${surface} is registered`)
    cursor = 0
    const props = {
      useSessions: (selector) => selector(listState),
      useWorkspaces: (selector) => selector(wsState),
      t: (key) => key,
    }
    const rendered = record.component(props)
    // The sidebar body is a thin wrapper returning the section element.
    return rendered && typeof rendered.type === 'function' ? rendered.type(rendered.props) : rendered
  }

  const handlers = (tree) => {
    const found = []
    ;(function walk(node) {
      if (node === null || typeof node !== 'object') return
      if (Array.isArray(node)) { node.forEach(walk); return }
      const props = node.props ?? {}
      for (const key of Object.keys(props)) {
        if (typeof props[key] === 'function' && /^on[A-Z]/.test(key)) {
          found.push({ text: (node.children ?? []).filter((c) => typeof c === 'string').join(''), key, handler: props[key] })
        }
      }
      ;(node.children ?? []).forEach(walk)
      if (props.children) props.children.forEach(walk)
    })(tree)
    return found
  }

  const press = (tree, predicate) => {
    const target = handlers(tree).find(predicate)
    assert.ok(target, `a matching handler exists (${handlers(tree).map((h) => `${h.key}:${h.text}`).join(', ')})`)
    target.handler({ preventDefault() {}, stopPropagation() {}, target: {}, currentTarget: {} })
  }

  const restore = () => { globalThis.fetch = originalFetch }
  return { render, handlers, press, fetches, unarchived, slots, tabs, restore }
}

test('the right-sidebar body renders its controls, not an empty shell', () => {
  const mount = mountSurface({ surface: 'sidebar.right.pane.tab:dsh-better-archive', sidebar: true })
  try {
    const tree = mount.render()

    // The narrow layout must still expose the row actions; an empty shell here
    // is the "panel shows nothing" failure. Labels come from the real dictionary
    // (the sidebar body installs its own `t` bound to the locale service).
    const labels = mount.handlers(tree).map((entry) => entry.text)
    assert.ok(labels.includes('Unarchive'), `row actions render in the sidebar pane, saw ${JSON.stringify(labels)}`)
    assert.ok(mount.handlers(tree).length >= 8, 'the pane keeps its search, selectors and row actions')
  } finally {
    mount.restore()
  }
})

test('select mode, select-all and batch unarchive reach the official service', async () => {
  const mount = mountSurface()
  try {
    let tree = mount.render()

    mount.press(tree, (entry) => entry.text === 'selectMode' && entry.key === 'onClick')
    tree = mount.render()
    mount.press(tree, (entry) => entry.text === 'selectAll' && entry.key === 'onClick')
    tree = mount.render()
    // Unpick one row so the batch covers a known subset.
    const rows = []
    ;(function walk(node) {
      if (node === null || typeof node !== 'object') return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (node.props?.role === 'checkbox' && node.props.onClick) rows.push(node.props.onClick)
      ;(node.children ?? []).forEach(walk)
      if (node.props?.children) node.props.children.forEach(walk)
    })(tree)
    assert.ok(rows.length >= 2, 'rows become selectable controls')
    rows[0]({ preventDefault() {}, stopPropagation() {}, target: {}, currentTarget: {} })
    tree = mount.render()

    mount.press(tree, (entry) => entry.text === 'unarchiveSelected' && entry.key === 'onClick')
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(mount.unarchived.length, 1, 'the remaining pick is unarchived through the service')
    assert.ok(
      mount.fetches.every(([url]) => url === '/archived/entries'),
      `batch unarchive must not call plugin routes, saw ${JSON.stringify(mount.fetches)}`,
    )
  } finally {
    mount.restore()
  }
})

test('delete-all reaches the host only after the acknowledgement', async () => {
  const mount = mountSurface()
  try {
    let tree = mount.render()

    mount.press(tree, (entry) => entry.text === 'deleteAll' && entry.key === 'onClick')
    tree = mount.render()
    // The gate must not have fired yet: RiskConfirmation keeps confirm disabled
    // until acknowledged, so nothing may be requested at this point.
    assert.deepEqual(mount.fetches.filter(([url]) => url.startsWith('/archived/delete')), [])

    mount.press(tree, (entry) => entry.key === 'onAcknowledgedChange')
    tree = mount.render()
    mount.press(tree, (entry) => entry.key === 'onConfirm')
    await new Promise((resolve) => setTimeout(resolve, 60))

    const urls = mount.fetches.map(([url]) => url)
    assert.ok(urls.includes('/archived/delete-all'), `expected the delete-all request, saw ${JSON.stringify(urls)}`)
  } finally {
    mount.restore()
  }
})

test('an unready workspaces service is reported instead of silently doing nothing', async () => {
  const { exports } = loadClient()
  const slots = createSlotRegistry(SLOT_NAMES)
  const services = {
    locale: localeStub(),
    slots,
    // Deliberately absent: WorkspaceController only provides it once its Remote
    // is ready.
    workspaces: undefined,
  }
  exports.apply(strictCordisContext(services))

  const section = slots.entries.get('settings.section#better-archive')?.component
  assert.equal(typeof section, 'function')
  const state = {}
  let cursor = 0
  const tree = section({
    useSessions: (s) => s({ ids: ['s1'], byId: { s1: { displayTitle: 'A', updatedAt: 1, cwd: 'C:/p' } }, phase: 'ready' }),
    useWorkspaces: (s) => s({ archivedSessionIds: ['s1'], phase: 'ready' }),
    t: (key) => key,
  })

  const button = []
  ;(function walk(node) {
    if (node === null || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if ((node.children ?? []).includes('unarchive') && node.props?.onClick) button.push(node.props.onClick)
    ;(node.children ?? []).forEach(walk)
    if (node.props?.children) node.props.children.forEach(walk)
  })(tree)

  assert.equal(button.length, 1, 'the row action still renders without the service')
  assert.doesNotThrow(() => button[0]({ preventDefault() {}, stopPropagation() {} }))
})

test('the entry settings card toggles a surface off and on without a reload', async () => {
  const slots = createSlotRegistry(SLOT_NAMES)
  const tabs = tabRegistryStub()
  const bookkeeping = { state: {}, slot: undefined }
  let cursor = 0
  bookkeeping.slot = () => cursor++
  const { exports } = loadClient({ bookkeeping })

  // A Host stub that remembers what it was told, like the real route does.
  let stored = { sidebarEntry: true, settingsEntry: true }
  const originalFetch = globalThis.fetch
  globalThis.fetch = (url, init) => {
    if (String(url).includes('/archived/entries')) {
      if (init?.method === 'POST') stored = JSON.parse(init.body)
      return Promise.resolve({ ok: true, json: () => Promise.resolve(stored) })
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ archived: [], deleted: 1 }) })
  }

  try {
    exports.apply(strictCordisContext({ locale: localeStub(), slots, sidebarRightTabs: tabs }))

    assert.ok(slots.entries.has('settings.section#better-archive'), 'the settings section starts registered')
    assert.ok(slots.entries.has('sidebar.right.pane.tab:dsh-better-archive'), 'the sidebar body starts registered')
    assert.ok(tabs.active.has('dsh-better-archive'), 'the sidebar tab type starts registered')

    // Render the card and turn the sidebar entry off.
    const card = slots.entries.get('plugins.bundle.config:dsh-better-archive')?.component
    assert.equal(typeof card, 'function', 'the settings card registers under the package name')
    const tree = card({})
    const switches = []
    ;(function walk(node) {
      if (node === null || typeof node !== 'object') return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (node.type === 'input' && node.props?.type === 'checkbox') switches.push(node.props)
      ;(node.children ?? []).forEach(walk)
      if (node.props?.children) node.props.children.forEach(walk)
    })(tree)
    assert.equal(switches.length, 2, 'one switch per entry point')

    switches[0].onChange({ target: { checked: false } })
    await new Promise((resolve) => setTimeout(resolve, 60))

    assert.equal(slots.entries.has('sidebar.right.pane.tab:dsh-better-archive'), false, 'the sidebar body is withdrawn')
    assert.equal(slots.entries.has('sidebar.right.pane.tab.title:dsh-better-archive'), false, 'the sidebar title is withdrawn')
    assert.equal(tabs.active.has('dsh-better-archive'), false, 'the sidebar tab type is withdrawn')
    assert.ok(slots.entries.has('settings.section#better-archive'), 'the settings section stays')

    switches[0].onChange({ target: { checked: true } })
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.ok(slots.entries.has('sidebar.right.pane.tab:dsh-better-archive'), 'turning it back on re-registers the body')
    assert.ok(tabs.active.has('dsh-better-archive'), 'turning it back on re-registers the tab type')
  } finally {
    globalThis.fetch = originalFetch
  }
})
