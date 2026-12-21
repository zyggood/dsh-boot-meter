/**
 * Config normalization: defaults, bounds, string coercion, hostile input.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CONFIG_BOUNDS, DEFAULT_CONFIG, normalizeConfig } from '../lib/config.js'

test('an absent config yields the documented defaults without warnings', () => {
  const { settings, warnings } = normalizeConfig(undefined)
  assert.deepEqual(settings, DEFAULT_CONFIG)
  assert.deepEqual(warnings, [])
})

test('valid values pass through and keep is truncated to an integer', () => {
  const { settings, warnings } = normalizeConfig({ keep: 12.9, slowThresholdMs: 450, regressionRatio: 2 })
  assert.deepEqual(settings, { keep: 12, slowThresholdMs: 450, regressionRatio: 2 })
  assert.deepEqual(warnings, [])
})

test('numeric strings are accepted, because a YAML scalar can arrive as one', () => {
  const { settings } = normalizeConfig({ keep: '8', slowThresholdMs: '0' })
  assert.equal(settings.keep, 8)
  assert.equal(settings.slowThresholdMs, 0)
})

test('out-of-range values fall back to the default and say why', () => {
  const { settings, warnings } = normalizeConfig({ keep: 0, slowThresholdMs: 90_000, regressionRatio: 0.5 })
  assert.deepEqual(settings, DEFAULT_CONFIG)
  assert.equal(warnings.length, 3)
  assert.match(warnings[0], new RegExp(`keep=0 is outside \\[${CONFIG_BOUNDS.keep[0]}, ${CONFIG_BOUNDS.keep[1]}\\]`))
})

test('non-numeric and non-object config degrade instead of throwing', () => {
  const { settings, warnings } = normalizeConfig({ keep: 'many' })
  assert.equal(settings.keep, DEFAULT_CONFIG.keep)
  assert.match(warnings[0], /not a finite number/)

  const array = normalizeConfig([1, 2, 3])
  assert.deepEqual(array.settings, DEFAULT_CONFIG)
  assert.match(array.warnings[0], /not an object/)
})