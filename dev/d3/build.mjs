// Builds orca_board/static/vendor/d3.js from entry.js: one readable script (not minified, UTF-8, one
// statement per line) that defines the global `d3` with only the functions the board uses. Then
// records its sha256 in VENDOR.json. Run from this folder: npm ci && node build.mjs, then
// python3 dev/sync_plugin.py to copy it into the plugin folder.
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const here = new URL('./', import.meta.url)
const vendor = new URL('../../orca_board/static/vendor/', import.meta.url)
const pkg = JSON.parse(readFileSync(new URL('package.json', here), 'utf8'))
const modules = Object.fromEntries(
  Object.keys(pkg.devDependencies)
    .filter((n) => n.startsWith('d3-'))
    .map((n) => [n, JSON.parse(readFileSync(new URL(`node_modules/${n}/package.json`, here), 'utf8')).version])
)
const list = Object.entries(modules).map(([n, v]) => `${n}@${v}`).join(', ')

const out = await build({
  entryPoints: [new URL('entry.js', here).pathname],
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'd3',
  target: 'es2018',
  charset: 'utf8',
  minify: false,
  legalComments: 'none',
  banner: {
    js: `// d3 v7 subset for Orca Board, built by dev/d3/build.mjs (not minified).\n// ${list}\n// Copyright Mike Bostock. ISC License: see LICENSE-d3 beside this file.`
  }
})
const code = out.outputFiles[0].contents
writeFileSync(new URL('d3.js', vendor), code)
const meta = {
  'd3.js': {
    package: 'd3',
    version: '7',
    modules,
    license: 'ISC',
    license_file: 'LICENSE-d3',
    build: 'dev/d3/build.mjs',
    sha256: createHash('sha256').update(code).digest('hex')
  }
}
writeFileSync(new URL('VENDOR.json', vendor), JSON.stringify(meta, null, 2) + '\n')
console.log(`wrote vendor/d3.js (${code.length} bytes): ${list}`)
