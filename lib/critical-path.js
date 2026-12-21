/**
 * Critical-path extraction: which chain of rows actually decided the boot
 * duration.
 *
 * Only *resolved* dependency edges are followed — a service instance that a
 * row actually consumed, recorded from the live registry. There is no
 * time-based backtracking: "finished just before" is not causality, and
 * inventing that edge would make the dashboard accuse an innocent plugin. A
 * row with no resolved provider ends the chain at itself.
 *
 * @module dsh-boot-meter/lib/critical-path
 */

import { PRECISION, rowTiming } from './rows.js'

/** Two timestamps within this many milliseconds are treated as the same instant. */
const TOUCH_MS = 1

/**
 * `end` used for chain ordering: exact when available, otherwise the upper bound.
 * @param {object} row - a finalized row.
 * @returns {number | null} relative end time.
 */
function endOf(row) {
  const timing = rowTiming(row)
  return timing.endAt ?? timing.endRange?.[1] ?? null
}

/**
 * `start` used for chain ordering: exact when available, otherwise the upper bound.
 * @param {object} row - a finalized row.
 * @returns {number | null} relative start time.
 */
function startOf(row) {
  const timing = rowTiming(row)
  return timing.applyAt ?? timing.applyRange?.[1] ?? timing.startAt ?? timing.startRange?.[1] ?? null
}

/**
 * Collect consumer → provider edges from resolved service ownership.
 *
 * @param {readonly { consumerId: string, providerId: string, service: string }[]} pairs -
 *   one row per resolved service a consumer required.
 * @returns {Map<string, { id: string, service: string }[]>} providers by consumer id.
 */
export function buildEdges(pairs) {
  /** @type {Map<string, { id: string, service: string }[]>} */
  const edges = new Map()
  for (const pair of pairs) {
    if (pair.consumerId === pair.providerId) continue
    const list = edges.get(pair.consumerId) ?? []
    if (list.some(edge => edge.id === pair.providerId && edge.service === pair.service)) continue
    list.push({ id: pair.providerId, service: pair.service })
    edges.set(pair.consumerId, list)
  }
  return edges
}

/**
 * Earliest a row could have started, given its dependencies, and the slack that
 * separates that bound from the observed start.
 *
 * @param {object} row - a finalized row.
 * @param {readonly object[]} providers - provider rows for this consumer.
 * @returns {{ earliest: number | null, slack: number | null }} the bound and the slack.
 */
export function scheduleOf(row, providers) {
  const timing = rowTiming(row)
  const start = timing.applyAt ?? timing.applyRange?.[1] ?? null
  const mount = timing.startAt ?? timing.startRange?.[0] ?? null
  if (start === null) return { earliest: null, slack: null }
  let earliest = mount ?? 0
  for (const provider of providers) {
    const end = endOf(provider)
    if (end !== null && end > earliest) earliest = end
  }
  return { earliest, slack: Math.max(0, start - earliest) }
}

/**
 * The chain that determined the boot duration.
 *
 * @param {readonly object[]} rows - finalized rows.
 * @param {Map<string, { id: string, service: string }[]>} edges - from {@link buildEdges}.
 * @returns {{ chain: string[], estimated: boolean, terminal: string | null, reasons: string[] }} the result.
 */
export function criticalChain(rows, edges) {
  const byId = new Map(rows.map(row => [row.id, row]))
  const finished = rows.filter(row => endOf(row) !== null)
  if (finished.length === 0) return { chain: [], estimated: false, terminal: null, reasons: ['no finished row'] }

  let terminal = finished[0]
  for (const row of finished) {
    if ((endOf(row) ?? 0) > (endOf(terminal) ?? 0)) terminal = row
  }

  const chain = [terminal.id]
  const reasons = []
  let current = terminal
  const seen = new Set([terminal.id])
  for (let guard = 0; guard < rows.length; guard += 1) {
    const currentStart = startOf(current)
    if (currentStart === null) {
      reasons.push(`${current.id} has no start time; chain stops here`)
      break
    }
    const candidates = (edges.get(current.id) ?? [])
      .map(edge => byId.get(edge.id))
      .filter(provider => provider !== undefined && endOf(provider) !== null && (endOf(provider) ?? 0) <= currentStart + TOUCH_MS)
      .sort((left, right) => (endOf(right) ?? 0) - (endOf(left) ?? 0))
    if (candidates.length === 0) {
      reasons.push(`${current.id} has no resolved provider that finished before it; chain starts there`)
      break
    }
    const next = candidates[0]
    if (seen.has(next.id)) {
      reasons.push(`${next.id} repeats; chain stops to avoid a cycle`)
      break
    }
    seen.add(next.id)
    chain.push(next.id)
    current = next
  }

  const estimated = chain.some(id => byId.get(id)?.precision !== PRECISION.exact)
  if (estimated) reasons.push('chain includes a row whose timing is not exact; the segment is an estimate')
  return { chain, estimated, terminal: terminal.id, reasons }
}

/**
 * Mark rows that sit on the chain, and rows that finished early enough to have slack.
 *
 * @param {readonly object[]} rows - finalized rows.
 * @param {readonly string[]} chain - ids on the critical chain.
 * @returns {Map<string, { critical: boolean, position: number }>} flags by row id.
 */
export function criticalFlags(rows, chain) {
  const flags = new Map()
  chain.forEach((id, position) => {
    flags.set(id, { critical: true, position })
  })
  for (const row of rows) {
    if (!flags.has(row.id)) flags.set(row.id, { critical: false, position: -1 })
  }
  return flags
}

/**
 * Convenience: the full analysis the dashboard needs for one boot.
 *
 * @param {readonly object[]} rows - finalized rows.
 * @param {readonly { consumerId: string, providerId: string, service: string }[]} pairs - resolved ownership pairs.
 * @returns {{ chain: string[], estimated: boolean, terminal: string | null, reasons: string[], flags: Map<string, { critical: boolean, position: number }> }} the analysis.
 */
export function analyzeCriticalPath(rows, pairs) {
  const edges = buildEdges(pairs)
  const result = criticalChain(rows, edges)
  return { ...result, flags: criticalFlags(rows, result.chain) }
}