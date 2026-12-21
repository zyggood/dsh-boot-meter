/**
 * Two fixed layout contracts that are easy to undo by accident:
 * the drawer starts below the desktop caption, and a row's bar never swallows
 * the click that should open that row.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { STYLES } from '../client/styles.ts'

test('the drawer starts below the desktop titlebar', () => {
  const drawer = STYLES.slice(STYLES.indexOf('.bm-drawer {'), STYLES.indexOf('.bm-drawer.open'))
  assert.match(drawer, /top:\s*var\(--dsh-frame-chrome-top,\s*var\(--dsh-frame-top-clearance,\s*0px\)\)/)
  assert.doesNotMatch(drawer, /top:\s*0;/)
})

test('waterfall bars are pictures, not click targets', () => {
  assert.match(STYLES, /\.bm-wf-bar\s*\{[^}]*pointer-events:\s*none/)
})

test('the page owns vertical scrolling, and the drawer is not trapped by its container', () => {
  const start = STYLES.indexOf('.bm-page {')
  const page = STYLES.slice(start, STYLES.indexOf('\n}', start))
  assert.match(page, /height:\s*100%/)
  assert.match(page, /min-height:\s*0/)
  assert.match(page, /overflow-y:\s*auto/)
  assert.doesNotMatch(page, /container-type/, 'a query container makes it the containing block for the fixed drawer')
  assert.match(STYLES, /\.bm-inner \{[^}]*container-type:\s*inline-size/)
})
