import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { defineConfig } from 'tsdown'

// Read from cwd: a tsdown config's own URL is not guaranteed to sit at the package root.
const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))

/**
 * Module specifiers the DSH web shell already seeds into its browser module
 * table. They must stay `require(...)` calls: bundling a second React would
 * break hooks across plugins.
 */
const PLATFORM_MODULES = ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives']

const requested = new Set([...PLATFORM_MODULES, ...(pkg.dsh?.client?.external ?? [])])
const isRequested = (specifier: string): boolean => requested.has(specifier)

const banner = `/**
 * ${pkg.name} v${pkg.version} — client bundle
 * ${pkg.description}
 * MIT licensed.
 */`

export default defineConfig([
  {
    name: `${pkg.name}/client`,
    entry: { client: 'client/index.tsx' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    // The cjs format resolves imports against Node conditions; this restores the
    // browser entry points the classic script expects.
    inputOptions: { platform: 'browser' },
    target: 'es2024',
    dts: false,
    sourcemap: false,
    clean: false,
    minify: true,
    deps: {
      neverBundle: isRequested,
      alwaysBundle: (specifier: string) => !isRequested(specifier),
    },
    // Inlined dependencies that probe these would throw ReferenceError inside the factory.
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"production"',
      'import.meta.env': '{}',
    },
    outputOptions: {
      comments: { legal: true, annotation: false, jsdoc: false },
      entryFileNames: 'client.js',
      // The closure-factory handoff every `dsh.client` package's ./client export uses.
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(pkg.name)}, factory: (require) => {\n${banner}`,
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      footer: 'return module.exports; } });',
    },
  },
])