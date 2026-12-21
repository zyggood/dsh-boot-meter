#!/usr/bin/env node
/**
 * Capture a screenshot of a running DeepSeek Harness web page.
 *
 * A development helper, not part of the plugin: it drives a headless Chrome
 * over CDP so the dashboard can be reviewed (light/dark, dashboard/page) without
 * touching the app the user is working in.
 *
 * Usage:
 *   node scripts/screenshot.mjs --url <url> --out <file.png> [--theme dark]
 *        [--width 1440] [--height 960] [--click "<text in aria-label>"]
 *        [--wait 1600] [--after 900]
 *
 * `--click` matches the first button whose accessible label contains the text,
 * which is how the sidebar's panel entries are labelled.
 */
import { spawn } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Parse `--key value` pairs. */
function parseArgs(argv) {
  const out = {}
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index]
    if (!key.startsWith('--')) continue
    const value = argv[index + 1]
    out[key.slice(2)] = value !== undefined && !value.startsWith('--') ? (index += 1, value) : true
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const url = args.url
const out = args.out
const width = Number(args.width ?? 1440)
const height = Number(args.height ?? 960)
const theme = args.theme === 'dark' ? 'dark' : 'light'
const settleMs = Number(args.wait ?? 1600)
const afterMs = Number(args.after ?? 900)
/** Every `--click` value, in order; each is matched by accessible label or text. */
const clickLabels = (() => {
  const found = []
  const argv = process.argv.slice(2)
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--click' && argv[index + 1] !== undefined) found.push(argv[index + 1])
  }
  return found
})()
const port = Number(args.port ?? 9400 + Math.floor(Math.random() * 200))

if (typeof url !== 'string' || typeof out !== 'string') {
  console.error('usage: node scripts/screenshot.mjs --url <url> --out <file.png> [--theme dark] [--click <label>]')
  process.exit(2)
}

const profile = await mkdtemp(join(tmpdir(), 'dsh-shot-'))
const chrome = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'

const child = spawn(chrome, [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,
  `--window-size=${width},${height}`,
  '--hide-scrollbars',
  '--no-first-run',
  '--disable-gpu',
  '--disable-extensions',
  'about:blank',
], { stdio: 'ignore' })

/** Wait until the CDP endpoint answers. */
async function endpoint() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`)
      const targets = await response.json()
      const page = targets.find(target => target.type === 'page')
      if (page !== undefined) return page.webSocketDebuggerUrl
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 120))
  }
  throw new Error('CDP endpoint did not appear')
}

const wsUrl = await endpoint()
const socket = new WebSocket(wsUrl)
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true })
  socket.addEventListener('error', reject, { once: true })
})

let nextId = 1
const pending = new Map()
const events = new Map()
socket.addEventListener('message', (message) => {
  const payload = JSON.parse(message.data)
  if (payload.id !== undefined) {
    const entry = pending.get(payload.id)
    pending.delete(payload.id)
    if (payload.error !== undefined) entry.reject(new Error(payload.error.message))
    else entry.resolve(payload.result)
    return
  }
  const waiter = events.get(payload.method)
  if (waiter !== undefined) {
    events.delete(payload.method)
    waiter(payload.params)
  }
})

/** Send one CDP command. */
function send(method, params = {}) {
  const id = nextId++
  socket.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

/** Resolve on the next occurrence of one CDP event. */
function once(method) {
  return new Promise(resolve => events.set(method, resolve))
}

await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] })
const loaded = once('Page.loadEventFired')
await send('Page.navigate', { url })
await Promise.race([loaded, new Promise(resolve => setTimeout(resolve, 8000))])
await new Promise(resolve => setTimeout(resolve, settleMs))

for (const clickLabel of clickLabels) {
  const expression = `(() => {
    const target = ${JSON.stringify(clickLabel)}
    const candidates = [...document.querySelectorAll('button, a, [role="button"], [role="link"], [role="tab"]')]
    const label = element => (element.getAttribute('aria-label') || element.textContent || '').trim()
    const hit = candidates.find(element => label(element).includes(target))
    if (hit === undefined) return 'no-target:' + candidates.map(label).filter(Boolean).slice(0, 40).join('|')
    hit.click()
    return 'clicked:' + label(hit).slice(0, 60)
  })()`
  const result = await send('Runtime.evaluate', { expression, returnByValue: true })
  const value = result?.result?.value
  console.log(value)
  if (typeof value === 'string' && value.startsWith('no-button')) process.exitCode = 3
  await new Promise(resolve => setTimeout(resolve, afterMs))
}

const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
await writeFile(out, Buffer.from(shot.data, 'base64'))
console.log(`${out} (${width}x${height}, ${theme})`)

socket.close()
child.kill()
