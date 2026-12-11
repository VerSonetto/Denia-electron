// Shared fixtures for the host security regression tests.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { startHost } from '../../src/host/server.ts'
import type { Host } from '../../src/host/server.ts'

export function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

export function tokenHeaders(host: Host, extra: Record<string, string> = {}): Record<string, string> {
  return { 'x-denia-local-token': host.localToken, ...extra }
}

/** Start a host with a minimal web dir and no browser/CDP dependency. */
export async function startSecureHost(
  home: string,
  webFiles?: Record<string, string>,
): Promise<Host> {
  const webDir = tempDir('denia-security-web-')
  fs.writeFileSync(
    path.join(webDir, 'index.html'),
    '<!doctype html><html><head></head><body><div id="root"></div></body></html>',
    'utf8',
  )
  for (const [name, content] of Object.entries(webFiles ?? {})) {
    fs.writeFileSync(path.join(webDir, name), content, 'utf8')
  }
  return startHost({ home, webDir, port: 0, browser: null })
}
