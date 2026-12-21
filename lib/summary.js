/**
 * Aggregate statistics the dashboard needs: medians, P90, slow-row ranking and
 * regression detection.
 *
 * All functions are total: an empty history yields `null` rather than `NaN`, so
 * a first-ever boot renders without special-casing everywhere.
 *
 * @module dsh-boot-meter/lib/summary
 */

import { ownCostOf, totalCostOf, rowTiming } from './rows.js'

/**
 * Sort a copy of the values, dropping non-finite entries.
 * @param {readonly number[]} values - candidate numbers.
 * @returns {number[]} the finite values, ascending.
 */
function finiteSorted(values) {
  return values.filter(value => typeof value === 'number' && Number.isFinite(value)).sort((left, right) => left - right)
}

/**
 * Linear-interpolated quantile (`q` in `[0, 1]`).
 * @param {readonly number[]} values - candidate numbers.
 * @param {number} q - quantile position.
 * @returns {number | null} the quantile, or `null` for an empty input.
 */
export function quantile(values, q) {
  const sorted = finiteSorted(values)
  if (sorted.length === 0) return null
  if (sorted.length === 1) return sorted[0]
  const position = Math.min(Math.max(q, 0), 1) * (sorted.length - 1)
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  if (lower === upper) return sorted[lower]
  const weight = position - lower
  return sorted[lower] * (1 - weight) + sorted[upper] * weight
}

/**
 * Median of the values.
 * @param {readonly number[]} values - candidate numbers.
 * @returns {number | null} the median, or `null`.
 */
export function median(values) {
  return quantile(values, 0.5)
}

/**
 * Full descriptive statistics for one metric.
 * @param {readonly number[]} values - candidate numbers.
 * @returns {{ count: number, min: number, max: number, mean: number, median: number, p90: number } | null} the stats.
 */
export function statsOf(values) {
  const sorted = finiteSorted(values)
  if (sorted.length === 0) return null
  const sum = sorted.reduce((total, value) => total + value, 0)
  const round = value => Math.round(value * 10) / 10
  return {
    count: sorted.length,
    min: round(sorted[0]),
    max: round(sorted[sorted.length - 1]),
    mean: round(sum / sorted.length),
    median: round(median(sorted)),
    p90: round(quantile(sorted, 0.9)),
  }
}

/**
 * Compare one measurement against a baseline.
 *
 * @param {number | null} value - the current measurement.
 * @param {number | null} baseline - the reference (a median, typically).
 * @param {number} ratio - a change counts as a regression above this factor.
 * @returns {{ value: number, baseline: number, ratio: number, deltaMs: number, verdict: 'faster' | 'same' | 'slower' | 'regression' } | null}
 *   the comparison, or `null` when either side is unknown.
 */
export function compareToBaseline(value, baseline, ratio) {
  if (typeof value !== 'number' || typeof baseline !== 'number') return null
  if (!Number.isFinite(value) || !Number.isFinite(baseline) || baseline <= 0) return null
  const factor = Math.round((value / baseline) * 1000) / 1000
  const deltaMs = Math.round((value - baseline) * 10) / 10
  let verdict = 'same'
  if (factor > Math.max(1.05, ratio)) verdict = 'regression'
  else if (factor > 1.05) verdict = 'slower'
  else if (factor < 0.95) verdict = 'faster'
  return { value, baseline, ratio: factor, deltaMs, verdict }
}

/**
 * Rank rows by own cost or total cost.
 *
 * @param {readonly object[]} rows - finalized rows with timings already derived.
 * @param {object} [options] - ranking options.
 * @param {'own' | 'total'} [options.by] - which cost to rank on.
 * @param {number} [options.limit] - how many rows to return.
 * @returns {{ id: string, name: string, short: string, status: string, precision: string, value: number, ownMs: number | null, ownRange: object | null, totalMs: number | null }[]}
 *   the ranked rows, descending.
 */
export function topRows(rows, options = {}) {
  const by = options.by ?? 'own'
  const limit = options.limit ?? 10
  return rows
    .filter(row => row.status !== 'disabled')
    .map((row) => {
      const timing = rowTiming(row)
      return {
        id: row.id,
        name: row.name,
        short: row.short,
        status: row.status,
        precision: row.precision,
        value: by === 'total' ? totalCostOf(row) : ownCostOf(row),
        ownMs: timing.ownMs,
        ownRange: timing.ownRange,
        totalMs: timing.totalMs,
      }
    })
    .sort((left, right) => right.value - left.value)
    .slice(0, Math.max(1, limit))
}

/**
 * Per-plugin history across boots, for the detail drawer.
 *
 * @param {readonly object[]} records - boot records, newest first.
 * @param {string} id - entry id (or module specifier) to look up.
 * @param {number} [regressionRatio=1.5] - factor above which a change counts as a regression.
 * @returns {{ id: string, name: string | null, points: object[], stats: object | null, regression: object | null } | null} the history.
 */
export function pluginHistory(records, id, regressionRatio = 1.5) {
  const points = []
  let name = null
  for (const record of records) {
    const row = (record.rows ?? []).find(candidate => candidate.id === id || candidate.name === id)
    if (row === undefined) continue
    name = row.name
    const timing = rowTiming(row)
    points.push({
      bootId: record.bootId,
      startedAt: record.startedAt,
      readyMs: record.phases?.ready ?? null,
      status: row.status,
      precision: row.precision,
      ownMs: timing.ownMs,
      ownRange: timing.ownRange,
      totalMs: timing.totalMs,
      error: row.error ?? null,
    })
  }
  if (points.length === 0) return null
  points.reverse()
  const own = points.map(point => point.ownMs).filter(value => typeof value === 'number')
  const stats = statsOf(own)
  const last = own.length > 0 ? own[own.length - 1] : null
  const prior = own.slice(0, -1)
  const baseline = median(prior)
  return {
    id,
    name,
    points,
    stats,
    regression: compareToBaseline(last, baseline, regressionRatio),
  }
}

/**
 * The compact shape `/list` returns for one boot: everything except rows.
 *
 * Rows are the large part of a record (hundreds of entries), so the list view
 * carries counts plus the slowest few, and `/detail` serves the rest on demand.
 *
 * @param {object} record - a boot record.
 * @returns {object} the list entry.
 */
export function listEntryOf(record) {
  return {
    bootId: record.bootId,
    startedAt: record.startedAt,
    dsh: record.dsh,
    profile: record.profile,
    platform: record.platform,
    node: record.node,
    electron: record.electron,
    totalMs: record.totalMs,
    phases: record.phases,
    counts: record.counts,
    precision: record.precision,
    overheadMs: record.overheadMs,
    finalizeMs: record.finalizeMs,
    blindWindowMs: record.blindWindowMs,
    criticalPath: record.criticalPath,
    criticalEstimated: record.criticalEstimated,
    slowest: record.slowest ?? [],
    notes: record.notes ?? [],
  }
}