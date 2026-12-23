/**
 * `dsh-boot-meter` — how long this boot took, and which plugin rows spent it.
 *
 * One Host-only row observes the Loader's own lifecycle events
 * (`internal/plugin`, `internal/status`), measures every row from "fiber
 * created" through "callback settled", splits that into *waiting for
 * dependencies* and *own work*, finds the chain that actually decided the boot
 * duration, and appends one JSONL record per boot — after readiness, never
 * before.
 *
 * It registers no tool, adds no prompt section, rewrites no context and mounts
 * no preset hook, so the model cannot observe it. The dashboard is a separate
 * web bundle (`./client`) that reads four exact Fetch routes.
 *
 * ## Why this file is nearly self-contained
 *
 * A plugin cannot observe rows imported before itself, so its own module graph
 * *is* coverage: every extra module the Loader must fetch and evaluate before
 * this entry's `apply` runs is time in which earlier rows settle unseen (see
 * `docs/RESEARCH.md` §2). Only `lib/rows.js` and `lib/config.js` — the pure
 * logic needed while observing — are eager imports. Record assembly, critical
 * path, storage and the HTTP routes are imported **after readiness**, when they
 * cannot cost the measured boot anything.
 *
 * @module dsh-boot-meter
 */

import { normalizeConfig } from './config.js'
import {
  FIBER_STATE,
  errorSummaryOf,
  finalizeRow,
  observeApplyEnd,
  observeApplyStart,
  observeMount,
  rowFromEntry,
  rowIdentity,
  safeGet,
} from './rows.js'

/** Loader diagnostic name. */
export const name = 'boot-meter'

/**
 * Give up waiting for readiness after this long.
 *
 * A launcher that never commits `appReady` (an embedding host, or a startup that
 * hung) must not leave the process listening forever: the record is written with
 * `ready: null` and a note instead.
 */
const FINALIZE_TIMEOUT_MS = 30_000

/**
 * The process clock: `performance.timeOrigin` is process start, so `relative()`
 * is milliseconds since launch with sub-millisecond resolution.
 *
 * @returns {{ timeOrigin: number, relative: () => number }} the clock.
 */
function createClock() {
  const perf = globalThis.performance
  const now = typeof perf?.now === 'function' ? () => perf.now() : () => Date.now()
  const origin = Number(perf?.timeOrigin)
  if (Number.isFinite(origin) && origin > 0) return { timeOrigin: origin, relative: () => now() }
  return { timeOrigin: Date.now(), relative: () => 0 }
}

/**
 * Read the running DSH version without resolving a package from this plugin.
 *
 * The launcher hands its own `@deepseek-ai/dsh/package.json` path through
 * `profileContext.installAnchor`, which works inside an ASAR because Electron
 * patches `fs`. `pluginPackages` covers hosts without a profile context; a host
 * with neither reports `null`, and the record says so.
 *
 * @param {object} ctx - the plugin context.
 * @returns {Promise<string | null>} the version, or `null` when unknown.
 */
async function readDshVersion(ctx) {
  const installAnchor = safeGet(ctx.get('profileContext'), 'installAnchor')
  if (typeof installAnchor === 'string') {
    try {
      const { readFileSync } = await import('node:fs')
      const manifest = JSON.parse(readFileSync(installAnchor, 'utf8'))
      if (typeof manifest?.version === 'string') return manifest.version
    } catch {
      // Fall through to the resolution service.
    }
  }
  try {
    const baseUrl = ctx.baseUrl
    if (typeof baseUrl === 'string') {
      const pkg = ctx.get('pluginPackages')?.packageOf?.('@deepseek-ai/dsh', baseUrl)
      if (typeof pkg?.version === 'string') return pkg.version
    }
  } catch {
    // Unknown version is an honest answer.
  }
  return null
}

/**
 * Resolve the directory that receives this profile's records.
 *
 * `dshHomePath` is provided by the launcher before any entry mounts, so this
 * needs no injection and no filesystem probe.
 *
 * @param {object} ctx - the plugin context.
 * @returns {string} the absolute directory.
 */
function storageDirectory(ctx) {
  const homePath = ctx.get('dshHomePath')
  if (typeof homePath === 'function') return homePath('state', 'boot-meter')
  const configured = process.env.DSH_HOME
  const home = typeof configured === 'string' && configured.trim() !== ''
    ? configured.replace(/[\\/]+$/, '')
    : `${process.env.USERPROFILE ?? process.env.HOME ?? '.'}/.dsh`
  return `${home}/state/boot-meter`
}

/**
 * Whether a lifecycle event belongs to a row itself rather than to a plugin
 * that row started inside its own `apply`.
 *
 * An entry's own fiber is created with `parent = entry.ctx`, while a plugin
 * started inside its `apply` is created with `parent = entry.fiber.ctx` — a
 * different object. Comparing those two plain references is both the cheapest
 * test and the one that survives `entry.fiber` still being unset at
 * `internal/plugin` time.
 *
 * @param {object} fiber - the observed fiber.
 * @param {object} entry - `fiber.entry`.
 * @returns {boolean} false for the row's own fiber.
 */
function isRootFiber(fiber, entry) {
  return fiber?.parent === entry?.ctx
}

/**
 * Collect resolved service ownership as consumer → provider pairs.
 *
 * Reading the live registry is stronger than reading each row's declared
 * `inject`: it reflects what the row actually consumed, including services
 * rewritten by an intercept. A read that throws (a disposed fiber, an isolated
 * scope) simply contributes no edge.
 *
 * @param {object} ctx - the plugin context.
 * @param {Iterable<object>} rows - every tracked row.
 * @returns {{ consumerId: string, providerId: string, service: string }[]} the pairs.
 */
function resolvedProviders(ctx, rows) {
  const pairs = []
  const registry = safeGet(safeGet(ctx, 'reflect'), 'store')
  if (registry === null || registry === undefined) return pairs
  /** @type {Map<string, string[]>} */
  const byService = new Map()
  for (const key of Object.getOwnPropertySymbols(registry)) {
    const impl = registry[key]
    const service = safeGet(impl, 'name')
    const providerId = safeGet(safeGet(safeGet(impl, 'ctx'), 'fiber'), 'entry')?.id
    if (typeof service !== 'string' || typeof providerId !== 'string') continue
    const list = byService.get(service) ?? []
    if (!list.includes(providerId)) list.push(providerId)
    byService.set(service, list)
  }
  for (const row of rows) {
    const services = Array.isArray(row.inject) ? row.inject : []
    for (const service of services) {
      for (const providerId of byService.get(service) ?? []) {
        if (providerId === row.id) continue
        pairs.push({ consumerId: row.id, providerId, service })
      }
    }
  }
  return pairs
}

/**
 * The plugin body.
 * @param {object} ctx - registrant context.
 * @param {object} [config] - raw row config (normalized here; no schema is exported).
 * @returns {void}
 */
export function apply(ctx, config) {
  const applyStarted = performance.now()
  const clock = createClock()
  const { settings, warnings } = normalizeConfig(config)
  const profile = safeGet(ctx.get('profileContext'), 'name')
  const profileName = typeof profile === 'string' ? profile : null
  const ownEntryId = safeGet(safeGet(ctx, 'fiber'), 'entry')?.id

  /** @type {Map<string, object>} */
  const rows = new Map()
  /** Entry → row, so a lifecycle event needs no id formatting. */
  const rowByEntry = new WeakMap()
  /** @type {(() => void)[]} */
  const listeners = []
  let overheadMs = 0
  const observerAt = clock.relative()
  const loader = ctx.get('loader')
  const rawLoaderStart = Number(safeGet(safeGet(loader, 'envData'), 'startTime'))
  const loaderStart = Number.isFinite(rawLoaderStart) && rawLoaderStart > 0
    ? Math.max(0, rawLoaderStart - clock.timeOrigin)
    : null
  if (Number.isFinite(rawLoaderStart) && rawLoaderStart > 0 && rawLoaderStart < clock.timeOrigin) {
    warnings.push('the Loader start came from another process (shared clock); its offset is clamped')
  }

  let finalized = false
  let disposed = false
  // A row that mounts into an already-ready process (profile recomposition,
  // installing the bundle while the app runs) is not a boot.
  let lateMount = false
  let applyFinished = false
  let routesStarted = false
  let bootId = null
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  /** @type {object | undefined} */
  let record
  /** @type {Promise<import('./store.js').BootStore> | undefined} */
  let storePromise

  const store = () => {
    if (storePromise === undefined) {
      storePromise = import('./store.js').then(module => module.createStore({
        directory: storageDirectory(ctx),
        profile: profileName,
        keep: settings.keep,
        onError: () => {},
      }))
    }
    return storePromise
  }

  // ---- snapshot: every row that already exists, in one pass -----------------

  const entries = (() => {
    try {
      return [...(loader?.entries?.() ?? [])]
    } catch {
      return []
    }
  })()
  const snapshotStarted = performance.now()
  for (const entry of entries) {
    const row = rowFromEntry(entry, { observerAt, loaderStart })
    rows.set(row.id, row)
    rowByEntry.set(entry, row)
  }
  const snapshotMs = performance.now() - snapshotStarted
  // Our own row's mount fired a moment before this callback, so its observer
  // window starts here: we are, by construction, at the start of our own apply.
  const ownRow = ownEntryId === undefined ? undefined : rows.get(ownEntryId)
  if (ownRow !== undefined && ownRow.status !== 'disabled') {
    ownRow.mountAt = observerAt
    ownRow.applyStartAt = observerAt
    ownRow.precision = 'exact'
    ownRow.mountRange = undefined
    ownRow.applyStartRange = undefined
    ownRow.takeover = undefined
  }

  /**
   * Resolve the row an event belongs to, creating one for a row that appeared
   * after the snapshot (a nested group's children mount later).
   * @param {object} fiber - the event's fiber.
   * @param {object} entry - `fiber.entry`.
   * @returns {object | null} the row.
   */
  const rowFor = (fiber, entry) => {
    const cached = rowByEntry.get(entry)
    if (cached !== undefined) return cached
    const id = String(safeGet(entry, 'id') ?? '')
    if (id === '') return null
    const existing = rows.get(id)
    if (existing !== undefined) {
      rowByEntry.set(entry, existing)
      return existing
    }
    const identity = rowIdentity(entry)
    const inject = safeGet(fiber, 'inject')
    const created = {
      ...identity,
      uid: typeof safeGet(fiber, 'uid') === 'number' ? fiber.uid : null,
      inject: inject !== null && inject !== undefined && typeof inject === 'object' ? Object.keys(inject) : [],
      status: 'pending',
      precision: 'exact',
    }
    rows.set(id, created)
    rowByEntry.set(entry, created)
    return created
  }

  // ---- live events ---------------------------------------------------------

  /**
   * The hot path: one handler for both lifecycle events, with the cheap
   * rejections (no entry, child pilot, unknown row) before the two clock
   * reads. This runs for every transition of every boot, so it stays a single
   * straight-line function rather than a chain of helpers.
   *
   * @param {'plugin' | 'status'} kind - which event fired.
   * @param {object} fiber - the observed fiber.
   */
  const onLifecycle = (kind, fiber) => {
    const entry = fiber?.entry
    if (entry === undefined || entry === null || !isRootFiber(fiber, entry)) return
    let row = rowByEntry.get(entry)
    if (row === undefined) {
      row = rowFor(fiber, entry)
      if (row === null) return
    }
    if (row.status === 'disabled' || row.takeover === 'settled') return
    const state = kind === 'status' ? fiber.state : undefined
    if (kind === 'status' && state !== FIBER_STATE.LOADING && state !== FIBER_STATE.ACTIVE && state !== FIBER_STATE.FAILED) return
    const started = performance.now()
    if (kind === 'plugin') {
      if (row.uid == null && typeof safeGet(fiber, 'uid') === 'number') row.uid = fiber.uid
      if (!Array.isArray(row.inject) || row.inject.length === 0) {
        const inject = safeGet(fiber, 'inject')
        if (inject !== null && inject !== undefined && typeof inject === 'object') {
          row.inject = Object.keys(inject)
        }
      }
      observeMount(row, started)
    } else if (state === FIBER_STATE.LOADING) {
      observeApplyStart(row, started)
    } else if (state === FIBER_STATE.ACTIVE) {
      observeApplyEnd(row, started, false)
    } else {
      observeApplyEnd(row, started, true, errorSummaryOf(fiber))
    }
    overheadMs += performance.now() - started
  }

  listeners.push(ctx.on('internal/plugin', fiber => onLifecycle('plugin', fiber)))
  listeners.push(ctx.on('internal/status', fiber => onLifecycle('status', fiber)))

  // ---- readiness -----------------------------------------------------------

  /**
   * Close the observation and assemble the record.
   *
   * The heavy modules are imported here on purpose: after readiness they are
   * ordinary background work, and before readiness they would have cost the
   * boot that is being measured.
   *
   * @param {'ready' | 'loader-await' | 'timeout' | 'disposed'} reason - why the window closed.
   * @returns {Promise<void>} settles once the record exists.
   */
  const finalize = async (reason) => {
    if (finalized) return
    finalized = true
    const closingAt = performance.now()
    if (timer !== undefined) clearTimeout(timer)
    for (const off of listeners.splice(0)) {
      try {
        off()
      } catch {
        // A disposed context already removed the listener.
      }
    }
    const readyAt = reason === 'ready' || reason === 'loader-await' ? clock.relative() : null
    const settledAt = readyAt ?? clock.relative()
    for (const row of rows.values()) finalizeRow(row, settledAt)

    const [{ analyzeCriticalPath }, recordModule] = await Promise.all([
      import('./critical-path.js'),
      import('./record.js'),
    ])
    // Support modules are loaded above on purpose; the reported `finalizeMs`
    // measures the assembly work only, not that import.
    const started = performance.now()
    if (reason === 'timeout') warnings.push('readiness was not committed within 30s; timings are bounded, not final')
    const allRows = [...rows.values()]
    const critical = analyzeCriticalPath(allRows, resolvedProviders(ctx, allRows))
    bootId = recordModule.makeBootId(clock.timeOrigin, profileName ?? 'unknown')
    record = recordModule.buildBootRecord({
      bootId,
      clock,
      env: {
        dsh: await readDshVersion(ctx),
        profile: profileName,
        platform: process.platform,
        arch: process.arch,
        node: process.versions.node ?? null,
        electron: process.versions.electron ?? null,
      },
      phases: { shellPreHostMs: null, loaderStart, observedFrom: observerAt, ready: readyAt, interfaceReadyAt: null },
      rows: allRows,
      critical,
      overheadMs,
      finalizeMs: performance.now() - started,
      warnings,
    })
    if (process.env.DSH_BOOT_METER_DEBUG === '1') {
      process.stderr.write(
        `[boot-meter] snapshot=${snapshotMs.toFixed(1)}ms close=${(started - closingAt).toFixed(1)}ms assemble=${(performance.now() - started).toFixed(1)}ms overhead=${overheadMs.toFixed(1)}ms rows=${allRows.length}\n`,
      )
    }
  }

  /** Write after readiness, off the startup path, then trim and probe shell start. */
  const persist = () => new Promise((resolve) => {
    if (record === undefined) {
      resolve()
      return
    }
    const written = record
    setImmediate(() => {
      void store()
        .then(async (handle) => {
          const ok = await handle.append(written)
          resolve()
          if (!ok || disposed) return
          void handle.rotate(settings.keep).catch(() => {})
          void import('./shell-start.js')
            .then(mod => mod.probeShellPreHostMs({ timeOrigin: clock.timeOrigin }))
            .then((shellPreHostMs) => {
              if (typeof shellPreHostMs === 'number' && !disposed) {
                return handle.appendPatch({ bootId: written.bootId, shellPreHostMs })
              }
            })
            .catch(() => {})
        })
        .catch(() => { resolve() })
    })
  })

  /** Stop observing: no timers, no listeners, nothing left on the startup path. */
  function cleanup() {
    if (timer !== undefined) clearTimeout(timer)
    for (const off of listeners.splice(0)) {
      try {
        off()
      } catch {
        // A disposed context already removed the listener.
      }
    }
  }

  const conclude = (reason) => {
    if (lateMount) {
      // Mounting into an already-ready process is a recomposition, not a boot:
      // recording it would report the process's uptime as startup time.
      cleanup()
      void registerRoutes()
      return
    }
    void finalize(reason).then(() => persist()).then(() => registerRoutes(), (error) => {
      // A boot record that cannot be assembled must never fail the host; the
      // reason stays available for diagnosis.
      if (process.env.DSH_BOOT_METER_DEBUG === '1') process.stderr.write(`[boot-meter] finalize failed: ${String(error)}\n`)
    })
  }

  const onReady = () => {
    // A synchronous callback means readiness was committed before this row
    // mounted, so there is no boot left to measure.
    if (!applyFinished) {
      lateMount = true
      return
    }
    conclude('ready')
  }
  let unsubscribeReady
  try {
    unsubscribeReady = ctx.get('appReady')?.onReady?.(onReady)
  } catch {
    unsubscribeReady = undefined
  }
  listeners.push(() => unsubscribeReady?.())
  if (unsubscribeReady === undefined) {
    // No launcher readiness service (an embedding host): Loader settlement is
    // the closest equivalent, still measured, just labelled differently.
    warnings.push('appReady was unavailable; readiness falls back to Loader settlement')
    const pending = (() => {
      try {
        return (loader?.getTasks?.() ?? []).length
      } catch {
        return 0
      }
    })()
    // An already-settled tree means this is a late mount as well.
    if (pending === 0 && applyFinished === false) lateMount = true
    const settled = loader?.await?.()
    if (settled !== undefined && typeof settled.then === 'function') {
      const settledConclude = () => conclude('loader-await')
      settled.then(settledConclude, settledConclude)
    }
  }
  timer = setTimeout(() => {
    conclude('timeout')
  }, FINALIZE_TIMEOUT_MS)
  timer.unref?.()

  // ---- routes: registered only after readiness -----------------------------

  /**
   * Register the four exact Fetch routes.
   *
   * Deliberately called after readiness: the page cannot exist before the
   * launcher commits readiness, and loading these modules any earlier would
   * spend part of the startup this plugin is measuring.
   *
   * @returns {Promise<void>} settles after registration or failure.
   */
  async function registerRoutes() {
    if (routesStarted) return
    routesStarted = true
    try {
      const [module, handle] = await Promise.all([import('./routes.js'), store()])
      const handlers = module.createHandlers({ store: handle, settings, bootId: () => bootId ?? 'unknown' })
      ctx.inject(['connection'], (scoped) => {
        const connection = safeGet(scoped, 'connection')
        if (typeof connection?.fetch?.register !== 'function') return
        for (const [path, handler] of Object.entries(handlers)) {
          try {
            scoped.effect(
              () => connection.fetch.register({ path, methods: ['POST'], requestBody: 'buffered', fetch: handler }),
              `boot-meter: ${path}`,
            )
          } catch {
            // The fiber disposed between resolution and registration.
          }
        }
      })
    } catch {
      // A host without the connection service simply has no dashboard routes.
    }
  }

  // ---- teardown ------------------------------------------------------------

  ctx.effect(() => () => {
    disposed = true
    if (timer !== undefined) clearTimeout(timer)
    for (const off of listeners.splice(0)) {
      try {
        off()
      } catch {
        // Already gone with the context.
      }
    }
  }, 'boot-meter: observers')

  // Charge this row's own synchronous work to the same budget the record
  // reports. `finalize()` runs from a later callback, so by then this segment
  // is already included.
  overheadMs += performance.now() - applyStarted
  applyFinished = true
  if (lateMount) conclude('late-mount')
}
