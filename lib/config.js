/**
 * Configuration normalization for `dsh-boot-meter`.
 *
 * The plugin deliberately exports no `Config` schema: `@deepseek-ai/schemastery`
 * is neither a dependency of `@deepseek-ai/cordis` nor resolvable from a
 * `file:`-installed profile, so adopting it would add a module evaluation to
 * the very startup path this plugin measures (see `docs/RESEARCH.md` §6.1).
 * A plain normalizer keeps the row dependency-free and gives the same
 * "invalid value falls back to the default" behavior.
 *
 * @module dsh-boot-meter/lib/config
 */

/** Defaults for every knob, also exposed by `/list` so the dashboard can render thresholds. */
export const DEFAULT_CONFIG = Object.freeze({
  /** How many boots one profile file keeps. */
  keep: 50,
  /** A row above this many milliseconds counts as slow. */
  slowThresholdMs: 300,
  /** A row is a regression when it is this many times its historical median. */
  regressionRatio: 1.5,
})

/** Inclusive bounds for every numeric knob. */
export const CONFIG_BOUNDS = Object.freeze({
  keep: Object.freeze([1, 500]),
  slowThresholdMs: Object.freeze([0, 60_000]),
  regressionRatio: Object.freeze([1, 10]),
})

/**
 * Coerce one numeric knob, recording why a value was rejected instead of throwing.
 *
 * Cordis hands a row without a schema its raw YAML config, so anything can
 * arrive here: a string from `!!js`, `null` for an emptied field, a nested
 * object. A boot meter must never turn a typo into a failed plugin row.
 *
 * @param raw - the raw value from the row config.
 * @param key - knob name, used in the warning text.
 * @param warnings - collector for human-readable rejections.
 * @returns the accepted value, or the default when `raw` is unusable.
 */
function numberKnob(raw, key, warnings) {
  const [low, high] = CONFIG_BOUNDS[key]
  const fallback = DEFAULT_CONFIG[key]
  if (raw === undefined || raw === null) return fallback
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    warnings.push(`${key} is not a finite number; using ${fallback}`)
    return fallback
  }
  if (value < low || value > high) {
    warnings.push(`${key}=${value} is outside [${low}, ${high}]; using ${fallback}`)
    return fallback
  }
  return key === 'keep' ? Math.trunc(value) : value
}

/**
 * Normalize a row config into the complete settings set.
 *
 * @param raw - the raw config object Cordis passed to `apply`, if any.
 * @returns `{ settings, warnings }`, where `warnings` is empty for a valid config.
 */
export function normalizeConfig(raw) {
  /** @type {string[]} */
  const warnings = []
  const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  if (raw !== undefined && raw !== null && source !== raw) {
    warnings.push('config is not an object; using defaults')
  }
  const settings = {
    keep: numberKnob(source.keep, 'keep', warnings),
    slowThresholdMs: numberKnob(source.slowThresholdMs, 'slowThresholdMs', warnings),
    regressionRatio: numberKnob(source.regressionRatio, 'regressionRatio', warnings),
  }
  return { settings, warnings }
}