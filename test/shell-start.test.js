/**
 * Parent desktop shell probe helpers: process filtering, delta clamping, and
 * cross-platform output parsers.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  computeShellPreHostMs,
  isDesktopShellProcess,
  parseLinuxProcStat,
  parseMacPsOutput,
  parseWindowsParentOutput,
  probeShellPreHostMs,
} from '../lib/shell-start.js'

test('isDesktopShellProcess matches DSH/Electron shells and rejects terminals', () => {
  assert.equal(isDesktopShellProcess('DeepSeek Harness'), true)
  assert.equal(isDesktopShellProcess('DeepSeek Harness.exe'), true)
  assert.equal(isDesktopShellProcess('electron'), true)
  assert.equal(isDesktopShellProcess('dsh-desktop'), true)
  assert.equal(isDesktopShellProcess('pwsh'), false)
  assert.equal(isDesktopShellProcess('powershell'), false)
  assert.equal(isDesktopShellProcess('explorer'), false)
  assert.equal(isDesktopShellProcess('node'), false)
  assert.equal(isDesktopShellProcess('bash'), false)
  assert.equal(isDesktopShellProcess(''), false)
})

test('computeShellPreHostMs validates bounds and rounds to 0.1 ms', () => {
  const host = 1_798_011_657_451.44
  assert.equal(computeShellPreHostMs(host - 5063.67, host), 5063.7)
  assert.equal(computeShellPreHostMs(host, host), 0)
  assert.equal(computeShellPreHostMs(host + 10, host), null)
  assert.equal(computeShellPreHostMs(host - 120_001, host), null)
  assert.equal(computeShellPreHostMs(Number.NaN, host), null)
  assert.equal(computeShellPreHostMs(0, host), null)
})

test('parseWindowsParentOutput parses ProcessName|ISO lines', () => {
  const parsed = parseWindowsParentOutput('DeepSeek Harness|2026-12-23T07:40:52.3877153Z\r\n')
  assert.ok(parsed !== null)
  assert.equal(parsed.name, 'DeepSeek Harness')
  assert.equal(parsed.startMs, Date.parse('2026-12-23T07:40:52.3877153Z'))

  assert.equal(parseWindowsParentOutput(''), null)
  assert.equal(parseWindowsParentOutput('no-separator'), null)
  assert.equal(parseWindowsParentOutput('DeepSeek Harness|not-a-date'), null)
})

test('parseLinuxProcStat handles spaces and parentheses in process name', () => {
  // Fields after `) `: index 0 = state, index 19 = starttime (field 22).
  const afterParen = [
    'S', '1', '2', '3', '4', '5', '6', '7', '8', '9',
    '10', '11', '12', '13', '14', '15', '16', '17', '18', '12345',
  ].join(' ')
  const stat = `4210 (DeepSeek (Harness)) ${afterParen}`
  const parsed = parseLinuxProcStat(stat, 1_700_000_000, 100)
  assert.ok(parsed !== null)
  assert.equal(parsed.name, 'DeepSeek (Harness)')
  assert.equal(parsed.startMs, (1_700_000_000 + 123.45) * 1000)

  assert.equal(parseLinuxProcStat('4210 (short) S 1 2', 1_700_000_000), null)
})

test('parseMacPsOutput parses lstart and comm', () => {
  const parsed = parseMacPsOutput('Wed Dec 23 15:40:52 2026 /Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness\n')
  assert.ok(parsed !== null)
  assert.equal(parsed.name, '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness')
  assert.equal(parsed.startMs, Date.parse('Wed Dec 23 15:40:52 2026'))

  assert.equal(parseMacPsOutput('bad output'), null)
})

test('probeShellPreHostMs skips non-Electron hosts without spawning helpers', async () => {
  const result = await probeShellPreHostMs({
    ppid: process.ppid,
    timeOrigin: Date.now(),
    env: {},
    versions: {},
  })
  assert.equal(result, null)
})
