// File reader preview wiring: the HTML iframe must point at the path-shaped
// asset route (so relative resources resolve), and Markdown images must use
// the same route for relative and root-relative destinations.

import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const output = join(webRoot, 'node_modules', '.shots', 'file-preview.mjs')
mkdirSync(dirname(output), { recursive: true })
await build({
  stdin: {
    contents: `export { FilePreview } from './components/FilePreview'`,
    resolveDir: join(webRoot, 'src'),
    loader: 'tsx',
  },
  outfile: output,
  bundle: true,
  format: 'esm',
  platform: 'node',
  jsx: 'automatic',
  loader: { '.css': 'empty' },
  external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
  logLevel: 'silent',
})

const dom = new JSDOM('<!doctype html><div id="root"></div>', {
  url: 'http://127.0.0.1:5173/',
  pretendToBeVisual: true,
})
for (const key of [
  'window', 'document', 'HTMLElement', 'Element', 'Node', 'MutationObserver',
  'navigator', 'getComputedStyle', 'localStorage',
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
// The app's URL helper converts UTF-8 bytes to a Latin-1 string before btoa;
// jsdom's implementation is stricter about some byte sequences, so use the
// Node primitive with the same semantics.
globalThis.btoa = (value) => Buffer.from(value, 'latin1').toString('base64')
globalThis.atob = (value) => Buffer.from(value, 'base64').toString('latin1')
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.CSS = { escape: (value) => value.replace(/[^a-zA-Z0-9_-]/g, (character) => `\\${character}`) }

const { FilePreview } = await import(pathToFileURL(output).href)
const container = document.getElementById('root')
const root = createRoot(container)
const element = React.createElement
const projectPath = 'D:/项目/app'
const token = Buffer.from(projectPath, 'utf8').toString('base64url')
const route = `/api/fs/preview/${token}`

await act(async () => {
  root.render(element(FilePreview, {
    projectPath,
    file: 'docs/index.html',
    name: 'index.html',
    content: '<h1>ignored</h1>',
  }))
})
const frame = container.querySelector('iframe')
assert.ok(frame, 'HTML preview renders an iframe')
assert.equal(frame.getAttribute('src'), `${route}/docs/index.html`)
assert.equal(frame.getAttribute('sandbox'), 'allow-popups')
assert.doesNotMatch(frame.getAttribute('sandbox') ?? '', /allow-scripts/)

await act(async () => {
  root.render(element(FilePreview, {
    projectPath,
    file: 'docs/guide.md',
    name: 'guide.md',
    content: [
      '![relative](./img/a.png)',
      '',
      '![root](/img/b.png)',
      '',
      '![remote](https://example.com/c.png)',
      '',
      '![unsafe](javascript:alert(1))',
    ].join('\n'),
  }))
})
await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
const images = [...container.querySelectorAll('img')]
const sources = images.map((image) => image.getAttribute('src'))
const paths = sources.map((source) => {
  try {
    return new URL(source).pathname
  } catch {
    return source
  }
})
assert.ok(paths.includes(`${route}/docs/img/a.png`), sources.join('\n'))
assert.ok(paths.includes(`${route}/img/b.png`), sources.join('\n'))
assert.ok(sources.includes('https://example.com/c.png'), sources.join('\n'))
assert.equal(images.length, 3, 'javascript: image source is dropped')
console.log('ALL PASS: HTML iframe route, sandbox, and local Markdown image resolution')
await act(async () => root.unmount())
dom.window.close()
