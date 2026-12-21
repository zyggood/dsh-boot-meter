/**
 * Cross-plugin navigation from the row drawer to the Plugins page.
 *
 * The drawer used to call `ctx.layout` without declaring `layout` in the
 * client module's inject list; cordis refuses such a read, the error was
 * swallowed, and the button did nothing. These tests pin the two routes the
 * opener may take and the failure signal the drawer needs.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createPluginsOpener, isPackageName } from '../client/nav.ts'

/** A layout stub that records selections. */
function layoutStub(options = {}) {
  const calls = []
  return {
    calls,
    selectPanel(id) {
      calls.push(id)
      if (options.fail === true) throw new Error('not registered')
    },
  }
}

test('opens the bundle through the Plugins page navigation when available', () => {
  const layout = layoutStub()
  const opened = []
  const opener = createPluginsOpener({
    layout,
    navigation: () => ({ openBundle: name => { opened.push(name) } }),
  })

  assert.equal(opener('dsh-boot-meter'), true)
  assert.deepEqual(opened, ['dsh-boot-meter'])
  assert.deepEqual(layout.calls, [], 'the panel switch is only the fallback')
})

test('falls back to selecting the plugins panel while that service is absent', () => {
  const layout = layoutStub()
  const opener = createPluginsOpener({ layout, navigation: () => null })

  assert.equal(opener('dsh-boot-meter'), true)
  assert.deepEqual(layout.calls, ['plugins'])
})

test('falls back when the navigation service throws', () => {
  const layout = layoutStub()
  const failures = []
  const opener = createPluginsOpener({
    layout,
    navigation: () => ({ openBundle: () => { throw new Error('page is closing') } }),
    onFailure: error => { failures.push(error) },
  })

  assert.equal(opener('dsh-boot-meter'), true)
  assert.deepEqual(layout.calls, ['plugins'])
  assert.equal(failures.length, 1)
})

test('reports failure instead of pretending the panel switched', () => {
  const layout = layoutStub({ fail: true })
  const failures = []
  const opener = createPluginsOpener({
    layout,
    navigation: () => null,
    onFailure: error => { failures.push(error) },
  })

  assert.equal(opener('dsh-boot-meter'), false)
  assert.equal(failures.length, 1)
})

test('framework and inner rows open the plugin list, not a missing bundle', () => {
  assert.deepEqual(
    ['cordis:include', 'cordis:group', 'cordis', 'dsh-flash-presets/fl-bash', '@deepseek-ai/dsh-plugin-manager/tools'].filter(isPackageName),
    [],
  )
  assert.equal(isPackageName('dsh-boot-meter'), true)
  assert.equal(isPackageName('@deepseek-ai/dsh-base'), true)

  const layout = layoutStub()
  const opened = []
  const opener = createPluginsOpener({
    layout,
    navigation: () => ({ openBundle: name => { opened.push(name) } }),
  })
  assert.equal(opener('cordis:include'), true)
  assert.deepEqual(opened, [], 'a framework row must not ask for a bundle')
  assert.deepEqual(layout.calls, ['plugins'])
})
