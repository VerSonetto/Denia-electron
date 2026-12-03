/**
 * Session link health: the transcript stream must tell the UI when it lost
 * the connection, and only claim recovery after the authoritative snapshot
 * has been delivered.
 *   node scripts/check-session-link.mjs
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

let failed = 0
function check(label, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) {
    failed++
    console.log(`FAIL ${label}\n  actual   ${a}\n  expected ${e}`)
  } else {
    console.log(`ok   ${label}`)
  }
}

const stubs = {
  api: `
    export class ApiError extends Error {
      constructor(message, status) { super(message); this.status = status }
    }
    export function getSessionPage(id, options, signal) {
      return globalThis.__linkTest.getPage(id, options, signal)
    }
    export function followSession(id, after, onEnvelope, onEnd, onFrame) {
      return globalThis.__linkTest.follow(id, after, onEnvelope, onEnd, onFrame)
    }
  `,
  pushChannel: `
    export function isPushDead() { return false }
    export function setPushDead() {}
  `,
  pushTransport: `
    export const POLL_HOLD_SEC = 25
    export async function pollSessionFollow() { return { kind: 'aborted' } }
  `,
  sessionMemory: `export const SESSION_PAGE_LIMIT = 100`,
  stats: `export function totalsFromPage(value) { return value ?? {} }`,
}

const dir = mkdtempSync(join(tmpdir(), 'session-link-'))
const output = join(dir, 'sessionStreams.mjs')
await build({
  entryPoints: [fileURLToPath(new URL('../src/sessionStreams.ts', import.meta.url))],
  outfile: output,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
  plugins: [{
    name: 'link-test-stubs',
    setup(build) {
      for (const [name, contents] of Object.entries(stubs)) {
        build.onResolve({ filter: new RegExp(`^\\./${name}$`) }, () => ({ path: name, namespace: 'stub' }))
        build.onLoad({ filter: new RegExp(`^${name}$`), namespace: 'stub' }, () => ({ contents, loader: 'js' }))
      }
    },
  }],
})

globalThis.window = globalThis
const snapshotEvents = [
  { seq: 1, time: 1, type: 'turn-start', turn: 1 },
]
const calls = { pages: 0, follows: 0, followOnEnd: null }
globalThis.__linkTest = {
  async getPage() {
    calls.pages += 1
    return {
      header: { type: 'session', version: 0, id: 's1', created_at: 1, cwd: '.', sandbox: false },
      events: snapshotEvents.slice(),
      total: snapshotEvents.length,
      hasMoreBefore: false,
      anchors: [],
      totals: {},
    }
  },
  follow(id, after, onEnvelope, onEnd) {
    calls.follows += 1
    calls.followOnEnd = onEnd
    return { abort() { this.aborted = true }, aborted: false, id, after }
  },
}

const mod = await import(pathToFileURL(output).href)
const order = []
const linkStates = []
let snapshots = 0
const listener = {
  onSnapshot(_header, events) {
    snapshots += 1
    order.push('snapshot')
    globalThis.__lastSnapshot = events.map((event) => event.seq)
  },
  onEnvelope() {},
  onLinkChange(state) {
    order.push(`link:${state.phase}`)
    linkStates.push(state.phase)
  },
}

async function waitFor(predicate, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  if (!predicate()) throw new Error('waitFor timed out')
}

const detach = mod.attach('s1', listener)
mod.ensureFollowing('s1')
check('attach reports connecting first', linkStates[0], 'connecting')
await waitFor(() => linkStates.includes('live') && calls.follows === 1)
check('healthy snapshot becomes live', linkStates.includes('live'), true)
check('snapshot delivered before live', order.indexOf('snapshot') < order.indexOf('link:live'), true)

/* Transport drop: a retry is scheduled and must be visible immediately. */
calls.followOnEnd()
check('stream loss reports reconnecting', linkStates.at(-1), 'reconnecting')

await waitFor(() => calls.pages >= 2 && linkStates.at(-1) === 'recovered')
check('recovery waits for the new snapshot', order.indexOf('snapshot') < order.indexOf('link:recovered'), true)
check('recovery is reported', linkStates.at(-1), 'recovered')
check('recovered snapshot is not duplicated', globalThis.__lastSnapshot, [1])
check('follow is reopened after recovery', calls.follows >= 2, true)

/* A late listener only needs the current state; adding it must not fake a loss. */
const statesBeforeLateAttach = linkStates.slice()
let lateState = null
const detachLate = mod.attach('s1', {
  onSnapshot() {},
  onEnvelope() {},
  onLinkChange(state) { lateState = state.phase },
})
await waitFor(() => calls.pages >= 3)
check('late listener receives current health', lateState, 'recovered')
check('late listener does not fabricate reconnect', linkStates, statesBeforeLateAttach)

detachLate()
detach()
mod.resetEngine()

if (failed > 0) {
  console.log(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log('\nall session-link checks passed')
