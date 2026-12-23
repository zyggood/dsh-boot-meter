/**
 * The four JSON endpoints the dashboard talks to.
 *
 * They are registered as exact Fetch routes on DSH's shared `/api` channel
 * (the same mechanism `dsh-context` uses), which means: owner peer only, no
 * RPC framework, and a plain `fetch` from the page. Every handler answers the
 * `{ ok, value } | { ok: false, error }` envelope so the client has one shape
 * to decode.
 *
 * @module dsh-boot-meter/lib/routes
 */

import { listEntryOf, pluginHistory } from './summary.js'

/** Exact route paths, shared with the client bundle. */
export const ROUTES = Object.freeze({
  list: '/api/dsh-boot-meter/list',
  detail: '/api/dsh-boot-meter/detail',
  plugin: '/api/dsh-boot-meter/plugin',
  clientReady: '/api/dsh-boot-meter/client-ready',
})

/** Bodies are JSON and small; anything larger is a mistake, not a report. */
const MAX_BODY_CHARS = 8_192

/**
 * Build one JSON response.
 * @param {object} value - the envelope.
 * @param {number} [status] - HTTP status.
 * @returns {Response} the response.
 */
export function json(value, status = 200) {
  return Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
}

/**
 * Build one failure response.
 * @param {string} code - stable machine-readable reason.
 * @param {string} message - human-readable detail.
 * @param {number} [status] - HTTP status.
 * @returns {Response} the response.
 */
export function failure(code, message, status = 400) {
  return json({ ok: false, error: { code, message } }, status)
}

/**
 * Read a JSON object body, refusing oversized or non-object payloads.
 * @param {Request} request - the request.
 * @returns {Promise<{ ok: true, body: Record<string, unknown> } | { ok: false, response: Response }>} the body or a refusal.
 */
async function readBody(request) {
  let text
  try {
    text = await request.text()
  } catch {
    return { ok: false, response: failure('bad-body', 'request body is not readable') }
  }
  if (text.length > MAX_BODY_CHARS) return { ok: false, response: failure('body-too-large', `body exceeds ${MAX_BODY_CHARS} characters`) }
  if (text.trim() === '') return { ok: true, body: {} }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, response: failure('bad-json', 'body is not JSON') }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, response: failure('bad-json', 'body must be a JSON object') }
  }
  return { ok: true, body: parsed }
}

/**
 * Build every handler for one process.
 *
 * @param {object} options - handler input.
 * @param {import('./store.js').BootStore} options.store - the profile store.
 * @param {{ keep: number, slowThresholdMs: number, regressionRatio: number }} options.settings - normalized config.
 * @param {string | (() => string)} options.bootId - the boot this process is recording, or a getter for it.
 * @returns {Record<string, (request: Request) => Promise<Response>>} handlers keyed by path.
 */
export function createHandlers(options) {
  const store = options.store
  const settings = options.settings
  const currentBootId = () => (typeof options.bootId === 'function' ? options.bootId() : options.bootId)

  const limitOf = (body, fallback) => {
    const raw = body.limit
    const value = typeof raw === 'number' ? Math.trunc(raw) : fallback
    return Math.min(Math.max(value, 1), settings.keep)
  }

  return {
    [ROUTES.list]: async (request) => {
      const read = await readBody(request)
      if (!read.ok) return read.response
      const records = await store.readAll()
      return json({
        ok: true,
        value: {
          boots: records.slice(0, settings.keep).map(listEntryOf),
          config: settings,
          latest: records.length > 0 ? records[0].bootId : null,
          current: currentBootId(),
        },
      })
    },

    [ROUTES.detail]: async (request) => {
      const read = await readBody(request)
      if (!read.ok) return read.response
      const records = await store.readAll()
      const wanted = typeof read.body.bootId === 'string' ? read.body.bootId : undefined
      const record = wanted === undefined ? records[0] : records.find(candidate => candidate.bootId === wanted)
      if (record === undefined) return failure('not-found', 'no such boot', 404)
      return json({ ok: true, value: record })
    },

    [ROUTES.plugin]: async (request) => {
      const read = await readBody(request)
      if (!read.ok) return read.response
      const id = typeof read.body.id === 'string' ? read.body.id : undefined
      if (id === undefined || id === '') return failure('bad-request', 'id is required')
      const records = await store.readAll()
      const history = pluginHistory(records.slice(0, limitOf(read.body, 30)), id, settings.regressionRatio)
      if (history === null) return failure('not-found', 'no history for that row', 404)
      return json({ ok: true, value: { ...history, slowThresholdMs: settings.slowThresholdMs } })
    },

    [ROUTES.clientReady]: async (request) => {
      const read = await readBody(request)
      if (!read.ok) return read.response
      const records = await store.readAll()
      const wanted = typeof read.body.bootId === 'string' && read.body.bootId !== '' ? read.body.bootId : currentBootId()
      const record = records.find(candidate => candidate.bootId === wanted)
      if (record === undefined) return failure('not-found', 'no such boot', 404)
      if (typeof record.phases?.interfaceReadyAt === 'number') {
        return json({
          ok: true,
          value: { bootId: record.bootId, interfaceReadyAt: record.phases.interfaceReadyAt, recorded: false },
        })
      }
      const startedAt = Date.parse(record.startedAt ?? '')
      const interfaceReadyAt = Number.isFinite(startedAt) ? Math.max(0, Date.now() - startedAt) : null
      if (interfaceReadyAt === null) return failure('bad-record', 'boot has no readable start time')
      const surface = typeof read.body.surface === 'string' ? read.body.surface.slice(0, 16) : 'web'
      const written = await store.appendPatch({ bootId: record.bootId, interfaceReadyAt, surface })
      if (!written) return failure('write-failed', 'the boot record could not be updated', 500)
      return json({ ok: true, value: { bootId: record.bootId, interfaceReadyAt, recorded: true } })
    },
  }
}