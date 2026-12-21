/**
 * The per-row state machine: one DeepSeek Harness plugin row, from "fiber
 * created" through "callback settled".
 *
 * Everything here is a pure function over plain objects, because this is where
 * the plugin's honesty lives: a row observed from its first event is `exact`,
 * a row that was already running when this plugin mounted is `partial`, and a
 * row that had already settled is `estimated` with two-sided ranges. Nothing
 * is ever guessed as a point value.
 *
 * Times are milliseconds relative to `performance.timeOrigin` (process start).
 *
 * @module dsh-boot-meter/lib/rows
 */

/** Cordis `FiberState` values, repeated here so the host entry needs no import. */
export const FIBER_STATE = Object.freeze({
  PENDING: 0,
  LOADING: 1,
  ACTIVE: 2,
  FAILED: 3,
  DISPOSED: 4,
  UNLOADING: 5,
})

/** Row-level data quality, ordered from best to worst. */
export const PRECISION = Object.freeze({
  exact: 'exact',
  partial: 'partial',
  estimated: 'estimated',
})

/** Rank used when a whole boot reports the worst precision any row has. */
const PRECISION_RANK = Object.freeze({ exact: 0, partial: 1, estimated: 2 })

/** Final row outcomes. */
export const ROW_STATUS = Object.freeze({
  ok: 'ok',
  failed: 'failed',
  inactive: 'inactive',
  disabled: 'disabled',
})

/**
 * Read a property without letting a hostile getter break the collector.
 *
 * Cordis contexts are proxies: a service read on an inactive fiber throws, and
 * a future DSH release may move fields. One failed read must degrade one field,
 * never the whole record.
 *
 * @param {object} target - the object to read from.
 * @param {string} key - property name.
 * @returns {any} the value, or `undefined` when the read threw.
 */
export function safeGet(target, key) {
  try {
    return target?.[key]
  } catch {
    return undefined
  }
}

/**
 * Shorten a module specifier for display: `@deepseek-ai/dsh-rea-mcp` → `dsh-rea-mcp`.
 * @param {string} specifier - the row's `name`.
 * @returns {string} a human-friendly label.
 */
export function shortNameOf(specifier) {
  const text = typeof specifier === 'string' && specifier !== '' ? specifier : 'unknown'
  const withoutSubpath = text.split('/').length > 1 && text.startsWith('@') ? text.split('/').slice(0, 2).join('/') : text
  const slash = withoutSubpath.lastIndexOf('/')
  return slash === -1 ? withoutSubpath : withoutSubpath.slice(slash + 1)
}

/**
 * A row before any event arrives. Used for entries that have no fiber yet.
 *
 * @param {object} entry - a Loader `Entry`.
 * @returns {{ id: string, name: string, short: string }} the skeleton.
 */
export function rowIdentity(entry) {
  const name = String(safeGet(entry, 'options')?.name ?? 'unknown')
  return { id: String(safeGet(entry, 'id') ?? name), name, short: shortNameOf(name) }
}

/**
 * Read the error a failed fiber recorded, as one bounded line.
 *
 * `Fiber._error` is private; a release may rename it. The fallback keeps the
 * row marked `failed` with the generic reason instead of dropping it.
 *
 * @param {object | null | undefined} fiber - the row's fiber, if any.
 * @returns {string | undefined} a summary of at most 200 characters.
 */
export function errorSummaryOf(fiber) {
  const error = safeGet(fiber, '_error')
  if (error === undefined || error === null) return undefined
  const name = safeGet(error, 'name') ?? 'Error'
  const message = safeGet(error, 'message') ?? String(error)
  const text = `${name}: ${message}`.replace(/\s+/g, ' ').trim()
  return text.length > 200 ? `${text.slice(0, 197)}...` : text
}

/**
 * Build the initial row for one entry, from the state observed at plugin mount.
 *
 * The three-way split is the difference between reporting a slow early plugin
 * and silently losing it: a row still `LOADING` when this plugin mounts keeps
 * listening for its end, so its expensive callback is still timed.
 *
 * @param {object} entry - a Loader `Entry`.
 * @param {{ observerAt: number, loaderStart: number | null }} context -
 *   this plugin's own mount time and the Loader start, both relative to process start.
 * @returns {object} the row.
 */
export function rowFromEntry(entry, context) {
  const identity = rowIdentity(entry)
  const disabled = safeGet(entry, 'disabled') === true
  if (disabled) return { ...identity, status: ROW_STATUS.disabled }

  const fiber = safeGet(entry, 'fiber')
  if (fiber === undefined || fiber === null) {
    // No fiber yet: the import may still be in flight. `internal/plugin` fills it in.
    return { ...identity, status: 'pending', precision: PRECISION.exact, uid: null }
  }

  const state = safeGet(fiber, 'state')
  const inject = safeGet(fiber, 'inject')
  const row = {
    ...identity,
    uid: typeof safeGet(fiber, 'uid') === 'number' ? fiber.uid : null,
    inject: inject !== undefined && inject !== null && typeof inject === 'object' ? Object.keys(inject) : [],
  }
  const floor = context.loaderStart ?? 0
  const ceiling = context.observerAt

  if (state === FIBER_STATE.ACTIVE || state === FIBER_STATE.FAILED) {
    return {
      ...row,
      status: state === FIBER_STATE.FAILED ? ROW_STATUS.failed : ROW_STATUS.ok,
      precision: PRECISION.estimated,
      takeover: 'settled',
      mountRange: [floor, ceiling],
      applyStartRange: [floor, ceiling],
      applyEndRange: [floor, ceiling],
      error: state === FIBER_STATE.FAILED ? errorSummaryOf(fiber) : undefined,
    }
  }
  if (state === FIBER_STATE.LOADING) {
    return {
      ...row,
      status: 'pending',
      precision: PRECISION.partial,
      takeover: 'loading',
      mountRange: [floor, ceiling],
      applyStartRange: [floor, ceiling],
    }
  }
  // PENDING (or an unknown state): it mounted before us, and has not started.
  return {
    ...row,
    status: 'pending',
    precision: PRECISION.partial,
    takeover: 'pending',
    mountRange: [floor, ceiling],
  }
}

/**
 * Apply one `internal/plugin` observation to a row.
 * @param {object} row - the row to update in place.
 * @param {number} at - relative mount time.
 * @returns {object} the same row.
 */
export function observeMount(row, at) {
  row.mountAt = at
  row.status = 'pending'
  if (row.precision === undefined || row.precision === PRECISION.estimated) row.precision = PRECISION.exact
  return row
}

/**
 * Apply one PENDING → LOADING observation.
 * @param {object} row - the row to update in place.
 * @param {number} at - relative start time.
 * @returns {object} the same row.
 */
export function observeApplyStart(row, at) {
  row.applyStartAt = at
  // Assigning `undefined` rather than `delete` keeps the object shape stable:
  // this runs for every row of every boot, and `delete` de-optimises it.
  row.applyStartRange = undefined
  return row
}

/**
 * Apply one LOADING → ACTIVE/FAILED observation.
 *
 * @param {object} row - the row to update in place.
 * @param {number} at - relative end time.
 * @param {boolean} failed - whether the fiber failed instead of activating.
 * @param {string} [error] - the summarized error when it failed.
 * @returns {object} the same row.
 */
export function observeApplyEnd(row, at, failed, error) {
  row.applyEndAt = at
  row.applyEndRange = undefined
  row.status = failed ? ROW_STATUS.failed : ROW_STATUS.ok
  if (failed && error !== undefined) row.error = error
  return row
}

/**
 * Close a row at readiness: decide what a still-open row really is.
 *
 * @param {object} row - the row to finalize in place.
 * @param {number} readyAt - relative readiness time, the upper bound for "still waiting".
 * @returns {object} the same row.
 */
export function finalizeRow(row, readyAt) {
  if (row.status === ROW_STATUS.disabled) return row
  if (row.status === 'pending') {
    if (row.mountAt === undefined && row.mountRange === undefined) {
      // Never any fiber: the module import failed or the entry was rejected.
      row.status = ROW_STATUS.failed
      row.error ??= 'no fiber: module import failed or entry rejected'
      row.precision = PRECISION.estimated
      return row
    }
    if (row.applyStartAt === undefined && row.applyStartRange === undefined) {
      // Mounted but never started: still waiting for a service that never came.
      row.status = ROW_STATUS.inactive
      row.precision = row.mountAt === undefined ? PRECISION.estimated : PRECISION.partial
      row.waitRange = { min: 0, max: Math.max(0, readyAt - (row.mountAt ?? row.mountRange?.[0] ?? 0)) }
      return row
    }
    // Started but not settled when readiness was committed: the callback is
    // still in flight. Not "active", so the row is reported inactive with the
    // reason, rather than dropped from the counts.
    row.status = ROW_STATUS.inactive
    row.note = 'still loading when readiness was committed'
    row.precision = row.applyStartAt === undefined ? PRECISION.partial : PRECISION.exact
    return row
  }
  return row
}

/**
 * Derive the two durations the dashboard draws, keeping ranges when a point
 * value would be fabricated.
 *
 * @param {object} row - a finalized row.
 * @returns {object} the timing view for one row.
 */
export function rowTiming(row) {
  const startAt = row.mountAt ?? null
  const startRange = row.mountRange ?? null
  const applyAt = row.applyStartAt ?? null
  const applyRange = row.applyStartRange ?? null
  const endAt = row.applyEndAt ?? null
  const endRange = row.applyEndRange ?? null

  /** @type {null | {min: number, max: number}} */
  let ownRange = null
  let ownMs = null
  if (endAt !== null && applyAt !== null) {
    ownMs = endedDelta(applyAt, endAt)
  } else if (endAt !== null && applyRange !== null) {
    ownRange = { min: endedDelta(applyRange[1], endAt), max: endedDelta(applyRange[0], endAt) }
  } else if (endRange !== null && applyRange !== null) {
    ownRange = {
      min: endedDelta(applyRange[1], endRange[0]),
      max: endedDelta(applyRange[0], endRange[1]),
    }
  }

  /** @type {null | {min: number, max: number}} */
  let waitRange = row.waitRange ?? null
  let waitMs = null
  if (applyAt !== null && startAt !== null) {
    waitMs = endedDelta(startAt, applyAt)
  } else if (applyAt !== null && startRange !== null) {
    waitRange = { min: endedDelta(startRange[1], applyAt), max: endedDelta(startRange[0], applyAt) }
  } else if (applyRange !== null && startRange !== null) {
    waitRange = {
      min: endedDelta(startRange[1], applyRange[1]),
      max: endedDelta(startRange[0], applyRange[0]),
    }
  }

  return {
    startAt,
    startRange,
    applyAt,
    applyRange,
    endAt,
    endRange,
    ownMs: ownMs === null ? null : ownMs,
    ownRange,
    waitMs: waitMs === null ? null : waitMs,
    waitRange,
    totalMs: endAt !== null && startAt !== null ? endedDelta(startAt, endAt) : null,
  }
}

/**
 * Clamp a measured span, never returning a negative duration.
 * @param {number} from - earlier relative time.
 * @param {number} to - later relative time.
 * @returns {number} the span, rounded to one decimal.
 */
function endedDelta(from, to) {
  return Math.round(Math.max(0, to - from) * 10) / 10
}

/**
 * The best point estimate for a row's own cost, for ranking purposes.
 * @param {object} row - a finalized row.
 * @returns {number} a non-negative duration, `0` when nothing is known.
 */
export function ownCostOf(row) {
  const timing = rowTiming(row)
  if (timing.ownMs !== null) return timing.ownMs
  if (timing.ownRange !== null) return timing.ownRange.max
  return 0
}

/**
 * The best point estimate for a row's total cost (mount → settled).
 * @param {object} row - a finalized row.
 * @returns {number} a non-negative duration, `0` when nothing is known.
 */
export function totalCostOf(row) {
  const timing = rowTiming(row)
  if (timing.totalMs !== null) return timing.totalMs
  if (timing.endAt !== null && timing.startRange !== null) {
    return Math.max(0, timing.endAt - timing.startRange[0])
  }
  if (timing.endRange !== null && timing.startRange !== null) {
    return Math.max(0, timing.endRange[1] - timing.startRange[0])
  }
  return 0
}

/**
 * Aggregate per-status and per-precision counts for a boot record.
 *
 * @param {readonly object[]} rows - finalized rows.
 * @returns {{ total: number, ok: number, failed: number, inactive: number, disabled: number, exact: number, partial: number, estimated: number }} counts.
 */
export function countRows(rows) {
  const counts = {
    total: rows.length,
    ok: 0,
    failed: 0,
    inactive: 0,
    disabled: 0,
    exact: 0,
    partial: 0,
    estimated: 0,
  }
  for (const row of rows) {
    if (Object.hasOwn(counts, row.status)) counts[row.status] += 1
    if (Object.hasOwn(counts, row.precision)) counts[row.precision] += 1
  }
  return counts
}

/**
 * The worst precision among rows, used for the boot-level badge.
 * @param {readonly object[]} rows - finalized rows.
 * @returns {'exact' | 'partial' | 'estimated'} the worst precision.
 */
export function worstPrecision(rows) {
  let worst = PRECISION.exact
  for (const row of rows) {
    const rank = PRECISION_RANK[row.precision] ?? 0
    if (rank > PRECISION_RANK[worst]) worst = row.precision
  }
  return worst
}

/**
 * Compare two relative times with a tolerance, for chain ordering.
 * @param {number} left - first value.
 * @param {number} right - second value.
 * @returns {number} negative, zero, or positive `right - left`.
 */
export function byEndDesc(left, right) {
  return right - left
}
