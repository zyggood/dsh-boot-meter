/**
 * Out-of-band probe for the desktop shell's pre-host startup window.
 *
 * Inside DeepSeek Harness Desktop, the Electron main process starts first,
 * prepares the environment and hidden window, and then spawns
 * `dsh-desktop-host` (where this plugin runs). That means this plugin's
 * `performance.timeOrigin` starts seconds *after* the user clicked the icon.
 *
 * This module is intentionally **only** imported dynamically after `appReady`
 * so it adds zero module-load cost to the measured boot path.
 *
 * @module dsh-boot-meter/lib/shell-start
 */

import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'

import { roundMs } from './clock.js'

/** Upper bound for treating parent start time as part of the same launch. */
const DEFAULT_MAX_WINDOW_MS = 120_000

/** Default timeout for spawning a shell query helper. */
const DEFAULT_TIMEOUT_MS = 10_000

/**
 * Whether a parent process name looks like the DSH/Electron desktop shell
 * rather than a user terminal or launcher such as `pwsh` or `explorer`.
 *
 * @param {unknown} name - parent process name.
 * @returns {boolean} true if it matches the desktop shell.
 */
export function isDesktopShellProcess(name) {
  return typeof name === 'string' && /deepseek|dsh|electron/i.test(name.trim())
}

/**
 * Compute milliseconds elapsed from the desktop shell's start to this host
 * process's `timeOrigin`, rejecting implausible or negative deltas.
 *
 * @param {number} parentStartMs - epoch ms when the parent shell started.
 * @param {number} hostTimeOriginMs - epoch ms of this host's `performance.timeOrigin`.
 * @param {number} [maxWindowMs=120000] - maximum plausible pre-host window.
 * @returns {number | null} rounded milliseconds, or `null` when invalid.
 */
export function computeShellPreHostMs(parentStartMs, hostTimeOriginMs, maxWindowMs = DEFAULT_MAX_WINDOW_MS) {
  if (typeof parentStartMs !== 'number' || !Number.isFinite(parentStartMs) || parentStartMs <= 0) return null
  if (typeof hostTimeOriginMs !== 'number' || !Number.isFinite(hostTimeOriginMs) || hostTimeOriginMs <= 0) return null
  const delta = hostTimeOriginMs - parentStartMs
  if (!Number.isFinite(delta) || delta < 0 || delta > maxWindowMs) return null
  return roundMs(delta)
}

/**
 * Parse Windows PowerShell output formatted as `<ProcessName>|<ISO-8601 UTC>`.
 *
 * @param {string} stdout - raw stdout text.
 * @returns {{ name: string, startMs: number } | null} parsed process info or `null`.
 */
export function parseWindowsParentOutput(stdout) {
  if (typeof stdout !== 'string') return null
  const line = stdout.trim().split(/\r?\n/).findLast(item => item.trim() !== '')
  if (!line) return null
  const sep = line.lastIndexOf('|')
  if (sep <= 0) return null
  const name = line.slice(0, sep).trim()
  const iso = line.slice(sep + 1).trim()
  if (!name || !iso) return null
  const startMs = Date.parse(iso)
  if (!Number.isFinite(startMs) || startMs <= 0) return null
  return { name, startMs }
}

/**
 * Parse Linux `/proc/<pid>/stat` combined with `/proc/stat` `btime`.
 *
 * @param {string} statText - contents of `/proc/<pid>/stat`.
 * @param {number} bootTimeSec - Unix epoch seconds from `/proc/stat` `btime`.
 * @param {number} [clockTicksPerSec=100] - kernel `CLK_TCK` (100 on Linux).
 * @returns {{ name: string, startMs: number } | null} parsed process info or `null`.
 */
export function parseLinuxProcStat(statText, bootTimeSec, clockTicksPerSec = 100) {
  if (typeof statText !== 'string') return null
  if (typeof bootTimeSec !== 'number' || !Number.isFinite(bootTimeSec) || bootTimeSec <= 0) return null
  if (typeof clockTicksPerSec !== 'number' || !Number.isFinite(clockTicksPerSec) || clockTicksPerSec <= 0) return null
  const open = statText.indexOf('(')
  const close = statText.lastIndexOf(')')
  if (open < 0 || close <= open) return null
  const name = statText.slice(open + 1, close).trim()
  if (!name) return null
  // Fields after `) ` start at field 3 (`state`), so `starttime` (field 22) is index 19.
  const fields = statText.slice(close + 1).trim().split(/\s+/)
  if (fields.length <= 19) return null
  const ticks = Number(fields[19])
  if (!Number.isFinite(ticks) || ticks < 0) return null
  const startMs = (bootTimeSec + ticks / clockTicksPerSec) * 1000
  if (!Number.isFinite(startMs) || startMs <= 0) return null
  return { name, startMs }
}

/**
 * Parse macOS `ps -o lstart=,comm= -p <ppid>` output.
 *
 * @param {string} stdout - raw stdout text.
 * @returns {{ name: string, startMs: number } | null} parsed process info or `null`.
 */
export function parseMacPsOutput(stdout) {
  if (typeof stdout !== 'string') return null
  const line = stdout.trim().split(/\r?\n/).find(item => item.trim() !== '')
  if (!line) return null
  const match = line.trim().match(/^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/)
  if (!match) return null
  const startMs = Date.parse(match[1])
  const name = match[2].trim()
  if (!name || !Number.isFinite(startMs) || startMs <= 0) return null
  return { name, startMs }
}

/**
 * Spawn a helper command and collect stdout with a hard timeout.
 *
 * @param {string} command - executable path or name.
 * @param {string[]} args - command arguments.
 * @param {number} timeoutMs - timeout in milliseconds.
 * @param {object} [spawnOptions] - extra spawn options.
 * @returns {Promise<string | null>} stdout on exit code 0, otherwise `null`.
 */
function runHelper(command, args, timeoutMs, spawnOptions = {}) {
  return new Promise((resolve) => {
    let settled = false
    let stdout = ''
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer
    const finish = (value) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve(value)
    }
    let child
    try {
      child = spawn(command, args, { ...spawnOptions, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      finish(null)
      return
    }
    timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // Already exited.
      }
      finish(null)
    }, timeoutMs)
    timer.unref?.()
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      stdout += chunk
    })
    child.on('error', () => finish(null))
    child.on('close', (code) => finish(code === 0 ? stdout : null))
  })
}

/**
 * Probe the parent desktop shell's process start time on the current platform.
 *
 * @param {object} [options] - probe options (injectable for tests).
 * @param {number} [options.ppid] - parent PID (defaults to `process.ppid`).
 * @param {number} [options.timeOrigin] - host `performance.timeOrigin`.
 * @param {string} [options.platform] - OS platform (defaults to `process.platform`).
 * @param {Record<string, string | undefined>} [options.env] - environment map.
 * @param {Record<string, string | undefined>} [options.versions] - `process.versions`.
 * @param {number} [options.timeoutMs] - helper command timeout.
 * @param {boolean} [options.force] - bypass Electron environment guard.
 * @returns {Promise<number | null>} elapsed pre-host milliseconds, or `null`.
 */
export async function probeShellPreHostMs(options = {}) {
  const ppid = options.ppid ?? process.ppid
  const timeOrigin = options.timeOrigin ?? Number(globalThis.performance?.timeOrigin)
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const versions = options.versions ?? process.versions
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const force = options.force === true

  if (!force && env?.ELECTRON_RUN_AS_NODE !== '1' && !versions?.electron) return null
  if (!Number.isInteger(ppid) || ppid <= 1) return null

  try {
    /** @type {{ name: string, startMs: number } | null} */
    let info = null
    if (platform === 'win32') {
      const script = `$p=[System.Diagnostics.Process]::GetProcessById(${ppid}); "$($p.ProcessName)|$($p.StartTime.ToUniversalTime().ToString('o'))"`
      const stdout = await runHelper(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', script],
        timeoutMs,
        { windowsHide: true },
      )
      info = stdout === null ? null : parseWindowsParentOutput(stdout)
    } else if (platform === 'linux') {
      const [procStat, systemStat] = await Promise.all([
        readFile(`/proc/${ppid}/stat`, 'utf8'),
        readFile('/proc/stat', 'utf8'),
      ])
      const match = systemStat.match(/^btime\s+(\d+)/m)
      const bootTimeSec = match ? Number(match[1]) : Number.NaN
      info = parseLinuxProcStat(procStat, bootTimeSec)
    } else if (platform === 'darwin') {
      const stdout = await runHelper('ps', ['-o', 'lstart=,comm=', '-p', String(ppid)], timeoutMs)
      info = stdout === null ? null : parseMacPsOutput(stdout)
    } else {
      return null
    }
    if (info === null || !isDesktopShellProcess(info.name)) return null
    return computeShellPreHostMs(info.startMs, timeOrigin)
  } catch {
    return null
  }
}
