/**
 * Validate the bundle's display resources the way Plugin Manager reads them:
 * the icon must be a self-contained SVG on the 36x36 grid, both locale files
 * must parse and carry `meta`, and `package.json` must expose what the Host
 * and the Client loader need. Once `npm run build` has run, the client bundle
 * is checked for the module-loader handoff.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const root = resolve(import.meta.dirname, '..')

test('icon.svg is self-contained geometry on the package grid', () => {
  const path = join(root, 'icon.svg')
  const text = readFileSync(path, 'utf8')
  assert.ok(text.trimStart().startsWith('<svg'), 'icon.svg is not an SVG document')
  assert.match(text, /viewBox="0 0 36 36"/)
  assert.ok(statSync(path).size <= 256 * 1024)
  assert.doesNotMatch(text, /<script|<style|<image|<foreignObject|on[a-z]+=/i)
})

test('both locales parse, carry meta, and name an existing detail document', () => {
  for (const lang of ['en', 'zh']) {
    const locale = JSON.parse(readFileSync(join(root, 'locale', `${lang}.json`), 'utf8'))
    assert.equal(typeof locale.meta.title, 'string', `locale/${lang}.json meta.title`)
    assert.ok(locale.meta.title.length > 0)
    assert.equal(typeof locale.meta.description, 'string')
    const detail = join(root, locale.meta.detail)
    assert.ok(existsSync(detail), `${locale.meta.detail} must exist`)
    assert.ok(statSync(detail).size <= 1024 * 1024)
    assert.equal(typeof locale.client, 'object', `locale/${lang}.json client dictionary`)
  }
})

test('the English and Chinese dictionaries declare the same keys', () => {
  const en = JSON.parse(readFileSync(join(root, 'locale', 'en.json'), 'utf8')).client
  const zh = JSON.parse(readFileSync(join(root, 'locale', 'zh.json'), 'utf8')).client
  const enKeys = Object.keys(en).sort()
  const zhKeys = Object.keys(zh).sort()
  assert.deepEqual(zhKeys, enKeys)
  for (const key of enKeys) assert.ok(String(zh[key]).length > 0, `zh.${key} is empty`)
})

test('package.json exposes the Host entry, the client bundle and the patch', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.exports['.'], './lib/index.js')
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.ok(Array.isArray(manifest.dsh.client.inject))
  for (const required of ['lib', 'cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg']) {
    assert.ok(manifest.files.includes(required), `files must include ${required}`)
  }
  assert.ok(existsSync(join(root, 'lib', 'index.js')))
})

test('cordis.patch.yml inserts exactly one row', () => {
  const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  const rows = patch.split('\n').filter(line => /^\s+-\s+id:/.test(line))
  assert.equal(rows.length, 1)
  assert.match(patch, /id: boot-meter/)
  assert.match(patch, /name: dsh-boot-meter/)
})

test('the built client bundle uses the module-loader handoff', () => {
  const path = join(root, 'lib', 'client.js')
  if (!existsSync(path)) {
    assert.ok(true, 'lib/client.js is absent before the first build')
    return
  }
  const head = readFileSync(path, 'utf8').slice(0, 400)
  // The minifier re-quotes the id, so accept any quote style around the name.
  assert.match(head, /window\.__ModuleLoader__\.load\(\{\s*id:\s*["'`]dsh-boot-meter["'`]/)
})