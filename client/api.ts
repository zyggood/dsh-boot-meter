/**
 * The Host routes this bundle consumes.
 *
 * `dsh-context` and this plugin share the same transport: an exact Fetch route
 * on DSH's `/api` channel, called with a plain `fetch` from the page. Every
 * answer is the `{ ok, value } | { ok: false, error }` envelope, so one decoder
 * serves all four endpoints.
 */
import type { BootRecord, ListAnswer, PluginAnswer } from './model'

const BASE = '/api/dsh-boot-meter'

/** A route failure with the Host's reason attached. */
export class BootMeterError extends Error {
  constructor(message: string, readonly code?: string, readonly status?: number) {
    super(message)
    this.name = 'BootMeterError'
  }
}

/**
 * POST JSON to one route and decode the envelope.
 * @param path - route suffix.
 * @param body - request body.
 * @param signal - abort signal.
 */
async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${BASE}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error
    throw new BootMeterError(`route ${path} unreachable`)
  }
  let envelope: unknown
  try {
    envelope = await response.json()
  } catch {
    throw new BootMeterError(`route ${path} returned no JSON`, undefined, response.status)
  }
  const record = envelope as { ok?: boolean; value?: T; error?: { code?: string; message?: string } } | null
  if (record === null || record.ok !== true) {
    throw new BootMeterError(record?.error?.message ?? `route ${path} failed`, record?.error?.code, response.status)
  }
  return record.value as T
}

/** Recent boots plus the Host's normalized settings. */
export function fetchList(signal?: AbortSignal): Promise<ListAnswer> {
  return post<ListAnswer>('list', {}, signal)
}

/** One full boot record. */
export function fetchDetail(bootId: string, signal?: AbortSignal): Promise<BootRecord> {
  return post<BootRecord>('detail', { bootId }, signal)
}

/** One row's history across boots. */
export function fetchPlugin(id: string, signal?: AbortSignal): Promise<PluginAnswer> {
  return post<PluginAnswer>('plugin', { id, limit: 30 }, signal)
}

/**
 * Report that the dashboard page is up.
 *
 * Best-effort and once per page session: a failure changes nothing the user
 * can act on, and the record simply keeps `interfaceReadyAt: null`.
 */
export function reportClientReady(bootId: string): void {
  try {
    const key = `dsh-boot-meter:ready:${bootId}`
    if (globalThis.sessionStorage?.getItem(key) === '1') return
    globalThis.sessionStorage?.setItem(key, '1')
  } catch {
    // A blocked storage partition just means we may report twice.
  }
  void post('client-ready', { bootId, surface: 'web' }).catch(() => {})
}