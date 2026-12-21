/**
 * The built client bundle's registration contract.
 *
 * DSH's cordis refuses to read a service that the plugin did not declare in
 * its client-module `inject` list ("cannot get property ... without inject").
 * The bundle reads `ctx.layout` while it applies, so a missing declaration
 * aborts `apply` and every navigation action dies silently. This test runs the
 * real built factory against a context that enforces the cordis rule.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

/** Load the built bundle and return the module it registers. */
function loadBundle() {
  let entry
  const sandbox = {
    window: { __ModuleLoader__: { load: value => { entry = value } } },
    console,
    setTimeout,
    clearTimeout,
    URL,
    Blob: class {},
    navigator: {},
    document: {
      createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
      head: { appendChild() {} },
    },
  }
  runInNewContext(readFileSync('lib/client.js', 'utf8'), sandbox)
  assert.equal(entry.id, 'dsh-boot-meter')
  const nodeRequire = createRequire(import.meta.url)
  return entry.factory(nodeRequire)
}

/**
 * Build a client context whose `layout` read follows cordis' inject rule.
 * @param injectList - services the module declares.
 */
function contextFor(injectList) {
  const registrations = []
  const effects = []
  const selections = []
  const layout = { selectPanel: id => { selections.push(id) } }
  const ctx = {
    slots: {
      inject(_name, factory) { return factory() },
      register(options, component) { registrations.push({ options, component }); return () => {} },
    },
    locale: { register: () => () => {}, bind: () => key => key },
    effect(effect) { const disposer = effect(); effects.push(disposer); return disposer },
    inject(_names, callback) { callback({ pluginNavigation: { openBundle: packageName => { selections.push('bundle:' + packageName) } } }) },
  }
  Object.defineProperty(ctx, 'layout', {
    get() {
      if (!injectList.includes('layout')) throw new Error('cannot get property "layout" without inject')
      return layout
    },
  })
  return { ctx, registrations, effects, selections }
}

test('the bundle declares the layout service it reads', () => {
  const bundle = loadBundle()
  assert.deepEqual([...bundle.inject], ['slots', 'locale', 'layout'])
})

test('apply registers every slot when the declared services resolve', () => {
  const bundle = loadBundle()
  const { ctx, registrations } = contextFor([...bundle.inject])
  bundle.apply(ctx)
  assert.deepEqual(registrations.map(entry => entry.options.name).sort(), ['main', 'plugins.bundle.config', 'sidebar.panellist'])
  assert.equal(registrations.find(entry => entry.options.name === 'main').options.key, 'dsh-boot-meter')
})

test('without layout in the module inject list, apply fails the way the old bundle did', () => {
  const bundle = loadBundle()
  const { ctx } = contextFor(['slots', 'locale'])
  assert.throws(() => bundle.apply(ctx), /without inject/)
})
