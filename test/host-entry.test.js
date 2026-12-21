/**
 * The Host entry against a stub Cordis context: the two paths that matter in
 * production and are easy to regress.
 *
 * 1. A real boot (readiness commits after `apply` returns) writes exactly one
 *    record whose rows keep the observed mount/start/end trio.
 * 2. A late mount (readiness already committed, callback fires synchronously)
 *    writes nothing, because the process's uptime is not a startup time.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { apply } from '../lib/index.js'

/** A minimal Loader entry with one fiber. */
function makeEntry() {
  const entry = {
    id: 'include:example',
    options: { name: '@example/dsh-example' },
    disabled: false,
    ctx: {},
    fiber: { state: 0, uid: 7, inject: { sessionProjections: {} }, parent: undefined },
  }
  entry.ctx = { fiber: entry.fiber }
  entry.fiber.entry = entry
  entry.fiber.parent = entry.ctx
  return entry
}

/**
 * Build a stub context that implements only the surface `apply` touches.
 * @param {object} options - stub options.
 * @param {string} options.directory - where `dshHomePath` maps.
 * @param {object[]} options.entries - Loader entries.
 * @param {'async' | 'sync' | 'none'} options.ready - when `appReady.onReady` fires.
 */
function makeContext({ directory, entries, ready }) {
  const listeners = new Map()
  const disposers = []
  const fiber = { entry: { id: 'include:boot-meter' } }
  const ctx = {
    baseUrl: 'file:///tmp/',
    fiber,
    reflect: { store: {} },
    on(event, callback) {
      const list = listeners.get(event) ?? []
      list.push(callback)
      listeners.set(event, list)
      return () => {
        const index = list.indexOf(callback)
        if (index >= 0) list.splice(index, 1)
      }
    },
    effect(effect) {
      const dispose = effect()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    inject(_deps, callback) {
      callback(ctx)
    },
    get(name) {
      if (name === 'loader') {
        return {
          entries: () => entries,
          envData: { startTime: Date.now() - 500 },
          await: () => Promise.resolve(),
          getTasks: () => [],
        }
      }
      if (name === 'appReady') {
        if (ready === 'none') return undefined
        return {
          onReady(callback) {
            if (ready === 'sync') {
              callback()
              return () => {}
            }
            setTimeout(callback, 0)
            return () => {}
          },
        }
      }
      if (name === 'dshHomePath') return (...segments) => join(directory, ...segments)
      if (name === 'profileContext') return { name: 'test-profile' }
      return undefined
    },
    fire(event, value) {
      for (const callback of listeners.get(event) ?? []) callback(value)
    },
  }
  return { ctx, dispose: () => { for (const d of disposers) d() } }
}

/** Wait until `predicate` holds, or fail the test. */
async function until(predicate, timeoutMs = 5000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return true
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  return false
}

test('a real boot writes one record with the observed row timings', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'boot-meter-entry-'))
  const entry = makeEntry()
  const { ctx, dispose } = makeContext({ directory, entries: [], ready: 'async' })
  apply(ctx, {})

  // The Loader creates the fiber, then the row starts and settles.
  const at = performance.now()
  ctx.fire('internal/plugin', entry.fiber)
  entry.fiber.state = 1
  ctx.fire('internal/status', entry.fiber)
  entry.fiber.state = 2
  ctx.fire('internal/status', entry.fiber)
  assert.ok(at > 0)

  const file = join(directory, 'state', 'boot-meter', 'boots-test-profile.jsonl')
  assert.ok(await until(() => existsSync(file)), 'a record must be written after readiness')
  const [record] = (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(record.kind, 'boot')
  assert.equal(record.profile, 'test-profile')
  assert.equal(record.counts.total, 1, 'only the entries this stub Loader reported')
  assert.equal(record.counts.ok, 1)
  const row = record.rows.find(candidate => candidate.id === 'include:example')
  assert.equal(row.precision, 'exact')
  assert.equal(row.status, 'ok')
  assert.ok(row.mountAt >= 0)
  assert.ok(row.applyStartAt >= row.mountAt)
  assert.ok(row.applyEndAt >= row.applyStartAt)
  // Each stored time is rounded on its own, so subtracting the two rounded
  // endpoints can differ from the separately rounded own duration by 0.1ms.
  const ownFromStored = Math.round((row.applyEndAt - row.applyStartAt) * 10) / 10
  assert.ok(Math.abs(row.ownMs - ownFromStored) <= 0.1, `${row.ownMs} vs ${ownFromStored}`)
  assert.ok(record.phases.observedFrom >= 0)
  assert.ok(record.phases.ready >= record.phases.observedFrom)
  assert.equal(record.phases.ready >= 0, true)
  dispose()
})

test('a late mount writes nothing, because it is not a boot', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'boot-meter-late-'))
  const entry = makeEntry()
  const { ctx, dispose } = makeContext({ directory, entries: [], ready: 'sync' })
  apply(ctx, {})
  entry.fiber.state = 2
  ctx.fire('internal/status', entry.fiber)

  // Give the async parts (store import, setImmediate write) a chance to run.
  await new Promise(resolve => setTimeout(resolve, 600))
  assert.equal(existsSync(join(directory, 'state', 'boot-meter', 'boots-test-profile.jsonl')), false, 'no record for a recomposition')
  dispose()
})

test('an embedding host without appReady falls back to Loader settlement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'boot-meter-fallback-'))
  const entry = makeEntry()
  const { ctx, dispose } = makeContext({ directory, entries: [entry], ready: 'none' })
  // A pending task keeps this from being classified as a late mount.
  ctx.get = ((original) => {
    return function get(name) {
      if (name === 'loader') {
        const loader = original.call(this, name)
        return { ...loader, getTasks: () => [Promise.resolve()], await: () => Promise.resolve() }
      }
      return original.call(this, name)
    }
  })(ctx.get)

  apply(ctx, {})
  entry.fiber.state = 1
  ctx.fire('internal/status', entry.fiber)
  entry.fiber.state = 2
  ctx.fire('internal/status', entry.fiber)

  const file = join(directory, 'state', 'boot-meter', 'boots-test-profile.jsonl')
  assert.ok(await until(() => existsSync(file)), 'the fallback still records a boot')
  const [record] = (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(record.phases.ready >= 0, true)
  assert.equal(record.notes.some(note => note.includes('appReady was unavailable')), true)
  dispose()
})

test('an entry with no fiber at snapshot time keeps uid, inject, and critical path edges once mounted', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'boot-meter-null-fiber-'))
  const provider = {
    id: 'include:provider',
    options: { name: '@example/dsh-provider' },
    disabled: false,
    ctx: {},
    fiber: { state: 0, uid: 1, inject: {}, parent: undefined },
  }
  provider.ctx = { fiber: provider.fiber }
  provider.fiber.entry = provider
  provider.fiber.parent = provider.ctx

  const consumer = {
    id: 'include:consumer',
    options: { name: '@example/dsh-consumer' },
    disabled: false,
    ctx: {},
    fiber: null,
  }
  consumer.ctx = { fiber: null }

  const { ctx, dispose } = makeContext({ directory, entries: [provider, consumer], ready: 'async' })
  ctx.reflect.store = {
    [Symbol('myService')]: { name: 'myService', ctx: { fiber: { entry: provider } } },
  }
  apply(ctx, {})

  // Provider activates first.
  provider.fiber.state = 1
  ctx.fire('internal/status', provider.fiber)
  provider.fiber.state = 2
  ctx.fire('internal/status', provider.fiber)

  // Consumer's fiber is created later with uid and inject.
  const consumerFiber = {
    state: 0,
    uid: 42,
    inject: { myService: {} },
    entry: consumer,
    parent: consumer.ctx,
  }
  consumer.fiber = consumerFiber
  consumer.ctx.fiber = consumerFiber
  ctx.fire('internal/plugin', consumerFiber)
  consumerFiber.state = 1
  ctx.fire('internal/status', consumerFiber)
  consumerFiber.state = 2
  ctx.fire('internal/status', consumerFiber)

  const file = join(directory, 'state', 'boot-meter', 'boots-test-profile.jsonl')
  assert.ok(await until(() => existsSync(file)), 'a record must be written after readiness')
  const [record] = (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const row = record.rows.find(candidate => candidate.id === 'include:consumer')
  assert.ok(row !== undefined)
  assert.equal(row.uid, 42)
  assert.deepEqual(row.inject, ['myService'])
  assert.deepEqual(record.criticalPath, ['include:consumer', 'include:provider'])
  dispose()
})
