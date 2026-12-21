/**
 * The single time base every number in this plugin is expressed against.
 *
 * `performance.timeOrigin` is the process start (sub-millisecond on Node and on
 * the Electron main process), so `relative()` returns milliseconds since boot
 * with `0` at process launch. Absolute wall-clock values are derived only when
 * a record is serialized, never stored as a second coordinate system.
 *
 * @module dsh-boot-meter/lib/clock
 */

/**
 * @typedef {object} Clock
 * @property {number} timeOrigin - epoch milliseconds at process start.
 * @property {() => number} relative - milliseconds since `timeOrigin`.
 * @property {() => number} epoch - current epoch milliseconds.
 */

/**
 * Build the process clock, degrading to `Date.now()` when `performance` is
 * missing or its origin is not a finite number.
 *
 * @param {object} [options] - injection points for tests.
 * @param {{ timeOrigin?: number, now: () => number } | undefined} [options.performance] - a `performance`-shaped object.
 * @param {number} [options.wallClock] - epoch milliseconds corresponding to `now() === 0`.
 * @returns {Clock} the clock.
 */
export function createClock(options = {}) {
  const perf = options.performance ?? globalThis.performance
  const now = typeof perf?.now === 'function' ? () => perf.now() : () => Date.now()
  const origin = Number(perf?.timeOrigin)
  if (Number.isFinite(origin) && origin > 0) {
    return {
      timeOrigin: origin,
      relative: () => now(),
      epoch: () => origin + now(),
    }
  }
  // No performance origin: treat this instant as relative zero and remember the
  // wall clock so `epoch()` still reports a real date.
  const wallClock = Number.isFinite(options.wallClock) ? options.wallClock : Date.now()
  const startedAt = now()
  return {
    timeOrigin: wallClock - startedAt,
    relative: () => now() - startedAt,
    epoch: () => wallClock + (now() - startedAt),
  }
}

/**
 * Round a duration for storage: one decimal place, negatives clamped to zero.
 *
 * Sub-millisecond precision matters for the plugin's own overhead and for
 * tight dependency hand-offs, but float noise beyond 0.1 ms is meaningless.
 *
 * @param {number} milliseconds - raw duration.
 * @returns {number} the rounded duration.
 */
export function roundMs(milliseconds) {
  if (typeof milliseconds !== 'number' || !Number.isFinite(milliseconds)) return 0
  return Math.round(Math.max(0, milliseconds) * 10) / 10
}

/**
 * Format an ISO timestamp for display and for `startedAt`.
 * @param {number} epochMilliseconds - epoch milliseconds.
 * @returns {string} the ISO-8601 string.
 */
export function isoOf(epochMilliseconds) {
  const date = new Date(epochMilliseconds)
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString()
}