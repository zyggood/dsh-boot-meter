/**
 * Route handlers: all four JSON endpoints, dynamic `bootId` getter,
 * `settings.regressionRatio` forwarding, and body/input validation.
 */
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { ROUTES, createHandlers } from '../lib/routes.js'
import { createStore } from '../lib/store.js'

function makeRequest(body) {
  return new Request('http://localhost/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function makeRecord(bootId, startedAt, ownMs) {
  return {
    kind: 'boot',
    schema: 1,
    bootId,
    startedAt,
    dsh: '0.3.0',
    profile: 'test',
    platform: 'win32',
    arch: 'x64',
    node: '22',
    electron: null,
    totalMs: 1000,
    phases: { loaderStart: 0, observedFrom: 10, ready: 1000, interfaceReadyAt: null },
    counts: { total: 1, ok: 1, failed: 0, inactive: 0, disabled: 0, exact: 1, partial: 0, estimated: 0 },
    precision: 'exact',
    overheadMs: 1,
    finalizeMs: 2,
    blindWindowMs: 10,
    criticalPath: ['include:a'],
    criticalEstimated: false,
    slowest: [],
    notes: [],
    rows: [
      {
        id: 'include:a',
        name: '@example/a',
        short: 'a',
        status: 'ok',
        precision: 'exact',
        mountAt: 10,
        applyStartAt: 20,
        applyEndAt: 20 + ownMs,
      },
    ],
  }
}

async function setup(regressionRatio = 1.5) {
  const directory = await mkdtemp(join(tmpdir(), 'boot-meter-routes-'))
  const store = createStore({ directory, profile: 'test', keep: 10, onError: () => {} })
  await store.append(makeRecord('boot-1', '2026-12-21T00:00:00.000Z', 100))
  await store.append(makeRecord('boot-2', '2026-12-21T01:00:00.000Z', 100))
  await store.append(makeRecord('boot-3', '2026-12-21T02:00:00.000Z', 180))
  let activeBootId = 'boot-2'
  const handlers = createHandlers({
    store,
    settings: { keep: 10, slowThresholdMs: 200, regressionRatio },
    bootId: () => activeBootId,
  })
  return {
    handlers,
    store,
    setActiveBootId: (id) => { activeBootId = id },
  }
}

test('ROUTES.list resolves a function bootId as a string', async () => {
  const { handlers, setActiveBootId } = await setup()
  setActiveBootId('boot-3')
  const res = await handlers[ROUTES.list](makeRequest({}))
  assert.equal(res.status, 200)
  const payload = await res.json()
  assert.equal(payload.ok, true)
  assert.equal(payload.value.current, 'boot-3')
  assert.equal(payload.value.latest, 'boot-3')
  assert.equal(payload.value.boots.length, 3)
  assert.equal(payload.value.boots[0].rows, undefined)
})

test('ROUTES.detail returns latest, specific, and 404 for unknown bootId', async () => {
  const { handlers } = await setup()
  const latestRes = await handlers[ROUTES.detail](makeRequest({}))
  assert.equal(latestRes.status, 200)
  assert.equal((await latestRes.json()).value.bootId, 'boot-3')

  const oneRes = await handlers[ROUTES.detail](makeRequest({ bootId: 'boot-1' }))
  assert.equal(oneRes.status, 200)
  assert.equal((await oneRes.json()).value.bootId, 'boot-1')

  const missingRes = await handlers[ROUTES.detail](makeRequest({ bootId: 'nope' }))
  assert.equal(missingRes.status, 404)
  const missingPayload = await missingRes.json()
  assert.equal(missingPayload.ok, false)
  assert.equal(missingPayload.error.code, 'not-found')
})

test('ROUTES.plugin respects settings.regressionRatio and validates id', async () => {
  const strict = await setup(1.5)
  const strictRes = await strict.handlers[ROUTES.plugin](makeRequest({ id: 'include:a' }))
  assert.equal(strictRes.status, 200)
  const strictPayload = await strictRes.json()
  assert.equal(strictPayload.value.regression.verdict, 'regression')

  const lenient = await setup(2.0)
  const lenientRes = await lenient.handlers[ROUTES.plugin](makeRequest({ id: 'include:a' }))
  assert.equal(lenientRes.status, 200)
  const lenientPayload = await lenientRes.json()
  assert.equal(lenientPayload.value.regression.verdict, 'slower')

  const badRes = await strict.handlers[ROUTES.plugin](makeRequest({}))
  assert.equal(badRes.status, 400)
  assert.equal((await badRes.json()).error.code, 'bad-request')

  const notFoundRes = await strict.handlers[ROUTES.plugin](makeRequest({ id: 'missing' }))
  assert.equal(notFoundRes.status, 404)
  assert.equal((await notFoundRes.json()).error.code, 'not-found')
})

test('ROUTES.clientReady uses function bootId fallback and updates the record', async () => {
  const { handlers, store, setActiveBootId } = await setup()
  setActiveBootId('boot-2')
  const res = await handlers[ROUTES.clientReady](makeRequest({ surface: 'web' }))
  assert.equal(res.status, 200)
  const payload = await res.json()
  assert.equal(payload.ok, true)
  assert.equal(payload.value.bootId, 'boot-2')
  assert.equal(payload.value.recorded, true)
  assert.equal(typeof payload.value.interfaceReadyAt, 'number')

  const secondRes = await handlers[ROUTES.clientReady](makeRequest({ bootId: 'boot-2', surface: 'desktop' }))
  assert.equal(secondRes.status, 200)
  const secondPayload = await secondRes.json()
  assert.equal(secondPayload.ok, true)
  assert.equal(secondPayload.value.recorded, false)
  assert.equal(secondPayload.value.interfaceReadyAt, payload.value.interfaceReadyAt)

  const records = await store.readAll()
  const updated = records.find(r => r.bootId === 'boot-2')
  assert.equal(updated.phases.interfaceReadyAt, payload.value.interfaceReadyAt)
  assert.equal(updated.surface, 'web')

  const missingRes = await handlers[ROUTES.clientReady](makeRequest({ bootId: 'unknown' }))
  assert.equal(missingRes.status, 404)
  assert.equal((await missingRes.json()).error.code, 'not-found')
})

test('body validation rejects oversized, invalid JSON, and non-object JSON payloads', async () => {
  const { handlers } = await setup()

  const largeRes = await handlers[ROUTES.list](makeRequest('x'.repeat(8193)))
  assert.equal(largeRes.status, 400)
  assert.equal((await largeRes.json()).error.code, 'body-too-large')

  const badJsonRes = await handlers[ROUTES.list](makeRequest('{not json'))
  assert.equal(badJsonRes.status, 400)
  assert.equal((await badJsonRes.json()).error.code, 'bad-json')

  const arrayRes = await handlers[ROUTES.list](makeRequest('[]'))
  assert.equal(arrayRes.status, 400)
  assert.equal((await arrayRes.json()).error.code, 'bad-json')

  const nullRes = await handlers[ROUTES.list](makeRequest('null'))
  assert.equal(nullRes.status, 400)
  assert.equal((await nullRes.json()).error.code, 'bad-json')
})
