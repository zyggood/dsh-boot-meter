/**
 * The JSONL store against a real temporary directory: append, cache, patch
 * merge, damaged-line tolerance and rotation.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { createStore, parseLines, profileFileName } from '../lib/store.js'

/**
 * A boot record with one row, sufficient for storage tests.
 * @param {string} bootId - record id.
 * @returns {object} the record.
 */
function record(bootId) {
  return { kind: 'boot', schema: 1, bootId, startedAt: '2026-12-21T00:00:00.000Z', totalMs: 100, phases: { ready: 100 } }
}

/**
 * Create a store over a fresh temp directory.
 * @param {number} keep - retention.
 * @returns {Promise<{ store: import('../lib/store.js').BootStore, directory: string, errors: string[] }>} the fixture.
 */
async function fixture(keep = 3) {
  const directory = await mkdtemp(join(tmpdir(), 'boot-meter-'))
  const errors = []
  const store = createStore({ directory, profile: 'web', keep, onError: (error, where) => errors.push(`${where}: ${error.message}`) })
  return { store, directory, errors }
}

test('profileFileName is filesystem-safe and profile-specific', () => {
  assert.equal(profileFileName('web'), 'boots-web.jsonl')
  assert.equal(profileFileName('my profile/2'), 'boots-my_profile_2.jsonl')
  assert.equal(profileFileName(undefined), 'boots-unknown.jsonl')
})

test('parseLines tolerates a truncated line and merges patches', () => {
  const text = [
    JSON.stringify(record('b1')),
    '{"kind":"patch","bootId":"b1","interfaceReadyAt":1234.5,"surface":"web"}',
    '{"broken":',
    JSON.stringify(record('b2')),
  ].join('\n')
  const parsed = parseLines(text)
  assert.equal(parsed.records.length, 2)
  assert.equal(parsed.damaged, 1)
  assert.equal(parsed.records[0].phases.interfaceReadyAt, 1234.5)
  assert.equal(parsed.records[1].bootId, 'b2')
})

test('append then readAll returns newest first, and the cache serves the same array', async () => {
  const { store, errors } = await fixture()
  await store.append(record('b1'))
  await store.append(record('b2'))
  const first = await store.readAll()
  assert.deepEqual(first.map(entry => entry.bootId), ['b2', 'b1'])
  const second = await store.readAll()
  assert.equal(second, first, 'the in-memory cache answers without re-reading')
  assert.deepEqual(errors, [])
})

test('a patch appended later is merged into its boot without rewriting the record', async () => {
  const { store, directory } = await fixture()
  await store.append(record('b1'))
  await store.appendPatch({ bootId: 'b1', interfaceReadyAt: 8123.4, surface: 'web' })
  const records = await store.readAll({ force: true })
  assert.equal(records[0].phases.interfaceReadyAt, 8123.4)
  const text = await readFile(join(directory, 'boots-web.jsonl'), 'utf8')
  assert.equal(text.trim().split('\n').length, 2, 'the boot line is still there and untouched')
})

test('rotation keeps the newest records and folds patches in', async () => {
  const { store, directory, errors } = await fixture(3)
  for (const id of ['b1', 'b2', 'b3', 'b4']) {
    await store.append(record(id))
    if (id === 'b4') await store.appendPatch({ bootId: id, interfaceReadyAt: 42 })
  }
  const result = await store.rotate(3)
  assert.equal(result.rotated, true)
  assert.equal(result.kept, 3)
  const text = await readFile(join(directory, 'boots-web.jsonl'), 'utf8')
  const parsed = parseLines(text)
  assert.deepEqual(parsed.records.map(entry => entry.bootId), ['b2', 'b3', 'b4'])
  assert.equal(parsed.records[2].phases.interfaceReadyAt, 42)
  assert.equal(parsed.damaged, 0)
  assert.deepEqual(errors, [])
})

test('rotation is a no-op while within the retention bound', async () => {
  const { store } = await fixture(5)
  await store.append(record('b1'))
  const result = await store.rotate(5)
  assert.equal(result.rotated, false)
  assert.equal(result.reason, 'within keep')
})

test('a damaged line is reported once, and the rest still loads', async () => {
  const { store, directory, errors } = await fixture()
  await writeFile(join(directory, 'boots-web.jsonl'), `${JSON.stringify(record('b1'))}\nnot json\n`, 'utf8')
  const records = await store.readAll()
  assert.deepEqual(records.map(entry => entry.bootId), ['b1'])
  assert.equal(errors.length, 1)
  assert.match(errors[0], /damaged/)
})

test('an unreadable directory degrades instead of throwing', async () => {
  const errors = []
  // A file where a directory is expected makes mkdir fail with EEXIST/ENOTDIR.
  const directory = await mkdtemp(join(tmpdir(), 'boot-meter-bad-'))
  const blocker = join(directory, 'blocked')
  await writeFile(blocker, 'x', 'utf8')
  const store = createStore({ directory: join(blocker, 'nested'), profile: 'web', keep: 3, onError: (error, where) => errors.push(where) })
  assert.equal(await store.append(record('b1')), false)
  assert.deepEqual(errors, ['append'])
})