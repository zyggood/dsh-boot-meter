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
 * Detect whether this client is running inside the Electron desktop shell.
 * @returns `'desktop'` for the Electron shell, `'web'` otherwise.
 */
export function detectSurface(): 'desktop' | 'web' {
  const protocol = globalThis.location?.protocol
  const userAgent = globalThis.navigator?.userAgent ?? ''
  if (protocol === 'dsh-app:' || /Electron\//i.test(userAgent)) return 'desktop'
  return 'web'
}

/**
 * Report that the dashboard page is up (fallback when the initial window
 * visibility hook could not reach the Host yet).
 *
 * Best-effort and once per page session: a failure changes nothing the user
 * can act on, and the Host preserves the first recorded timestamp.
 */
export function reportClientReady(bootId: string): void {
  try {
    const key = `dsh-boot-meter:ready:${bootId}`
    if (globalThis.sessionStorage?.getItem(key) === '1') return
    globalThis.sessionStorage?.setItem(key, '1')
  } catch {
    // A blocked storage partition just means we may report twice.
  }
  void post('client-ready', { bootId, surface: detectSurface() }).catch(() => {})
}

/**
 * Report the moment the window first becomes visible and paints a frame.
 *
 * On Electron desktop the main window starts hidden (`show: false`) and only
 * becomes visible after `dsh-desktop-host` reports ready. Waiting for
 * `visibilityState === 'visible'` plus one animation frame therefore captures
 * the user-perceived end of startup even if the dashboard page is never opened.
 *
 * @returns a disposer that cancels any pending listener, frame or request.
 */
export function scheduleFirstVisibleReady(): () => void {
  if (typeof globalThis.fetch !== 'function') return () => {}

  const storageKey = 'dsh-boot-meter:first-visible-reported'
  let cancelled = false
  let triggered = false
  let rafId: number | null = null
  let timerId: ReturnType<typeof setTimeout> | null = null
  let removeVisibilityListener: (() => void) | null = null
  const controller = typeof AbortController === 'function' ? new AbortController() : undefined

  const send = (attempt = 0): void => {
    if (cancelled) return
    try {
      if (globalThis.sessionStorage?.getItem(storageKey) === '1') return
    } catch {
      // Blocked storage: let the Host enforce write-once semantics.
    }
    void post('client-ready', { surface: detectSurface() }, controller?.signal)
      .then(() => {
        try {
          globalThis.sessionStorage?.setItem(storageKey, '1')
        } catch {
          // Ignore storage write errors.
        }
      })
      .catch((error: unknown) => {
        if (cancelled || (error as Error)?.name === 'AbortError' || attempt >= 2) return
        const delay = attempt === 0 ? 300 : 1000
        timerId = setTimeout(() => {
          timerId = null
          send(attempt + 1)
        }, delay)
      })
  }

  const fireOnNextFrame = (): void => {
    if (triggered || cancelled) return
    triggered = true
    if (typeof globalThis.requestAnimationFrame === 'function') {
      rafId = globalThis.requestAnimationFrame(() => {
        rafId = null
        send(0)
      })
    } else {
      timerId = setTimeout(() => {
        timerId = null
        send(0)
      }, 0)
    }
  }

  if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && typeof document.addEventListener === 'function') {
    const onVisibilityChange = (): void => {
      if (document.visibilityState !== 'visible') return
      removeVisibilityListener?.()
      removeVisibilityListener = null
      fireOnNextFrame()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    removeVisibilityListener = () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  } else {
    fireOnNextFrame()
  }

  return () => {
    cancelled = true
    removeVisibilityListener?.()
    removeVisibilityListener = null
    if (rafId !== null && typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(rafId)
      rafId = null
    }
    if (timerId !== null) {
      clearTimeout(timerId)
      timerId = null
    }
    controller?.abort()
  }
}