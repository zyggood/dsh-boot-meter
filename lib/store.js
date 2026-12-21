/**
 * The JSONL store: one file per profile, append-only, with a bounded rotation.
 *
 * Write discipline that matters for a boot meter:
 * - nothing touches the disk before readiness; the first write is scheduled
 *   from the readiness callback, never from `apply`;
 * - append is a single `appendFile`, so a partially written record cannot
 *   corrupt earlier ones;
 * - rotation runs off the startup path and degrades instead of throwing, since
 *   a Windows rename can be refused by an indexer or antivirus;
 * - reads are served from an in-memory cache validated by `mtime` and size, so
 *   `/list` does not parse the file on every dashboard open.
 *
 * @module dsh-boot-meter/lib/store
 */

import { mkdir, readFile, rename, stat, unlink, writeFile, appendFile } from 'node:fs/promises'
import { join } from 'node:path'

import { applyPatch } from './record.js'

/**
 * Make a profile name safe for a filename.
 * @param {string | null | undefined} profile - profile name.
 * @returns {string} a filename fragment.
 */
export function profileFileName(profile) {
  const text = typeof profile === 'string' && profile.trim() !== '' ? profile.trim() : 'unknown'
  return `boots-${text.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 48)}.jsonl`
}

/**
 * Parse one JSONL file into merged records, newest last.
 *
 * Tolerates a truncated last line (a crash mid-append) and unknown line kinds,
 * so one damaged append never hides the rest of the history.
 *
 * @param {string} text - file contents.
 * @returns {{ records: object[], damaged: number }} parsed records in file order.
 */
export function parseLines(text) {
  /** @type {object[]} */
  const records = []
  const byId = new Map()
  let damaged = 0
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line === '') continue
    let parsed
    try {
      parsed = JSON.parse(line)
    } catch {
      damaged += 1
      continue
    }
    if (parsed === null || typeof parsed !== 'object' || typeof parsed.bootId !== 'string') {
      damaged += 1
      continue
    }
    if (parsed.kind === 'patch') {
      const target = byId.get(parsed.bootId)
      if (target !== undefined) byId.set(parsed.bootId, applyPatch(target, parsed))
      continue
    }
    const record = { ...parsed }
    records.push(record)
    byId.set(record.bootId, record)
  }
  return { records: records.map(record => byId.get(record.bootId) ?? record), damaged }
}

/**
 * @typedef {object} BootStore
 * @property {string} filePath - absolute JSONL path.
 * @property {(record: object) => Promise<boolean>} append - append one record.
 * @property {(patch: object) => Promise<boolean>} appendPatch - append one patch line.
 * @property {(options?: { force?: boolean }) => Promise<object[]>} readAll - merged records, newest first.
 * @property {(keep: number) => Promise<{ rotated: boolean, kept: number, reason?: string }>} rotate - trim to `keep`.
 */

/**
 * Create the store for one profile.
 *
 * @param {object} options - store options.
 * @param {string} options.directory - `$DSH_HOME/state/boot-meter` (or a test temp dir).
 * @param {string | null} options.profile - profile name, used in the filename.
 * @param {number} options.keep - how many boots to retain.
 * @param {(error: unknown, context: string) => void} [options.onError] - sink for degraded operations.
 * @returns {BootStore} the store.
 */
export function createStore(options) {
  const directory = options.directory
  const keep = options.keep
  const filePath = join(directory, profileFileName(options.profile))
  const report = typeof options.onError === 'function' ? options.onError : () => {}
  /** @type {{ records: object[], mtimeMs: number, size: number } | null} */
  let cache = null
  let ensuredDirectory = false

  const ensureDirectory = async () => {
    if (ensuredDirectory) return
    await mkdir(directory, { recursive: true })
    ensuredDirectory = true
  }

  const fileStat = async () => {
    try {
      const info = await stat(filePath)
      return { mtimeMs: info.mtimeMs, size: info.size }
    } catch (error) {
      if (error?.code === 'ENOENT') return { mtimeMs: 0, size: 0 }
      throw error
    }
  }

  const readAll = async (readOptions = {}) => {
    const info = await fileStat()
    if (!readOptions.force && cache !== null && cache.mtimeMs === info.mtimeMs && cache.size === info.size) {
      return cache.records
    }
    if (info.size === 0) {
      cache = { records: [], mtimeMs: info.mtimeMs, size: info.size }
      return cache.records
    }
    const text = await readFile(filePath, 'utf8')
    const parsed = parseLines(text)
    if (parsed.damaged > 0) report(new Error(`${parsed.damaged} damaged JSONL line(s)`), 'read')
    // Every record, not just `keep`: rotation has to see the overflow it is
    // meant to trim, and the routes are what bound a response.
    const newestFirst = parsed.records.slice().reverse()
    cache = { records: newestFirst, mtimeMs: info.mtimeMs, size: info.size }
    return cache.records
  }

  const append = async (record) => {
    try {
      await ensureDirectory()
      await appendFile(filePath, `${JSON.stringify(record)}\n`, 'utf8')
      cache = null
      return true
    } catch (error) {
      report(error, 'append')
      return false
    }
  }

  const appendPatch = async (patch) => {
    try {
      await ensureDirectory()
      await appendFile(filePath, `${JSON.stringify({ kind: 'patch', ...patch })}\n`, 'utf8')
      cache = null
      return true
    } catch (error) {
      report(error, 'append-patch')
      return false
    }
  }

  /**
   * Rewrite the file with at most `keep` records, folding patch lines in.
   *
   * The temporary file is always written and then moved into place. On Windows
   * the move can be refused while another handle is open, so this tries a
   * side-step rename and, failing that, drops the old file and retries once.
   * A rotation that cannot complete leaves the appended history intact.
   */
  const rotate = async (targetKeep = keep) => {
    const temporary = `${filePath}.tmp`
    try {
      await ensureDirectory()
      const records = await readAll({ force: true })
      if (records.length <= targetKeep) return { rotated: false, kept: records.length, reason: 'within keep' }
      const kept = records.slice(0, targetKeep)
      const body = kept.slice().reverse().map(record => `${JSON.stringify(record)}\n`).join('')
      await writeFile(temporary, body, 'utf8')
      try {
        await rename(temporary, filePath)
      } catch (firstError) {
        const backup = `${filePath}.bak`
        try {
          await rename(filePath, backup)
        } catch {
          // The original is already gone or locked; the unlink path below decides.
        }
        try {
          await rename(temporary, filePath)
        } catch (secondError) {
          await unlink(filePath).catch(() => {})
          await rename(temporary, filePath)
          report(secondError, 'rotate-fallback')
        }
        await unlink(`${filePath}.bak`).catch(() => {})
        report(firstError, 'rotate')
      }
      cache = null
      return { rotated: true, kept: kept.length }
    } catch (error) {
      await unlink(temporary).catch(() => {})
      report(error, 'rotate')
      return { rotated: false, kept: 0, reason: String(error?.code ?? error) }
    }
  }

  return {
    filePath,
    append,
    appendPatch,
    readAll,
    rotate,
  }
}
