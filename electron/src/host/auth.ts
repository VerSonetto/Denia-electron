// Local-console authentication: a per-process API token plus a browser-origin
// allowlist.
//
// Before this module the loopback listener trusted every request whose socket
// came from 127.0.0.1. Any web page the user visits can reach that listener
// (`fetch('http://127.0.0.1:43655/api/...')`, a form POST, a terminal
// WebSocket), so "loopback" says nothing about who is asking. The token is
// born with the host and handed to the SPA through the same-origin bootstrap
// (index.html injection, a SameSite=Strict HttpOnly cookie, or the
// `/api/bootstrap` endpoint for the Vite dev proxy). Cross-site browser
// requests are rejected by Origin / Sec-Fetch-Site before the token is read.
//
// Remote paired devices keep their own `denia_client_…` token path; this
// token never authenticates a remote request (relay proofs included).

import crypto from 'node:crypto'
import type { IncomingMessage } from 'node:http'

export const LOCAL_TOKEN_HEADER = 'x-denia-local-token'
export const LOCAL_TOKEN_COOKIE = 'denia_local_token'

/** 256-bit token; unguessable and regenerated every launch. */
export function createLocalToken(): string {
  return crypto.randomBytes(32).toString('base64url')
}

export function tokensEqual(left: string | null | undefined, right: string | null | undefined): boolean {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  if (left === '' || right === '') return false
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

function headerValue(req: IncomingMessage, name: string): string | null {
  const raw = req.headers[name]
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function cookieValue(header: string | undefined, name: string): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    if (part.slice(0, index).trim() !== name) continue
    const raw = part.slice(index + 1).trim()
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  }
  return null
}

/**
 * The local token can arrive as a header (SPA fetch / native clients), as a
 * query parameter (WebSocket handshakes and EventSource, which cannot set
 * headers) or as the bootstrap cookie (the default browser path).
 */
export function localTokenFromRequest(
  req: IncomingMessage,
  queryToken: string | null = null,
): string | null {
  const header = headerValue(req, LOCAL_TOKEN_HEADER)
  if (header) return header
  if (queryToken && queryToken.trim() !== '') return queryToken.trim()
  return cookieValue(
    typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined,
    LOCAL_TOKEN_COOKIE,
  )
}

export function localTokenMatches(
  req: IncomingMessage,
  expected: string | null | undefined,
  queryToken: string | null = null,
): boolean {
  if (!expected) return false
  return tokensEqual(localTokenFromRequest(req, queryToken), expected)
}

export function localTokenCookie(token: string): string {
  return `${LOCAL_TOKEN_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`
}

export interface OriginPolicy {
  /** Configured public address (Cloudflare tunnel / reverse proxy). */
  publicUrl?: string | null
}

function requestHost(req: IncomingMessage): string | null {
  const host = headerValue(req, 'host')
  if (!host) return null
  try {
    return new URL(`http://${host}`).host.toLowerCase()
  } catch {
    return host.toLowerCase()
  }
}

function hostnameOf(host: string): string {
  try {
    return new URL(`http://${host}`).hostname.toLowerCase()
  } catch {
    return host.split(':')[0]?.toLowerCase() ?? ''
  }
}

/** Loopback names browsers use for the local console (any port). */
export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase()
  return (
    normalized === '127.0.0.1' ||
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '[::1]' ||
    normalized.startsWith('127.')
  )
}

function parseOrigin(value: string): URL | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url
  } catch {
    return null
  }
}

/**
 * Allow only Denia's own origins:
 *   - same-origin as the Host the request addressed;
 *   - loopback ↔ loopback (127.0.0.1 / localhost / [::1], any port, so the
 *     Vite dev proxy at :5173 can talk to the host at :43655);
 *   - the configured publicUrl origin for remote devices.
 * Requests without Origin (local processes, native apps) still need the
 * token; a browser-set `Sec-Fetch-Site: cross-site` is rejected outright.
 */
export function isAllowedRequestOrigin(req: IncomingMessage, policy: OriginPolicy = {}): boolean {
  const rawOrigin = headerValue(req, 'origin')
  if (rawOrigin !== null) {
    // Sandboxed iframes serialize to `Origin: null`; they never hold the token.
    if (rawOrigin.toLowerCase() === 'null') return false
    const origin = parseOrigin(rawOrigin)
    if (!origin) return false
    const host = requestHost(req)
    if (host && origin.host.toLowerCase() === host) return true
    if (host && isLoopbackHostname(origin.hostname) && isLoopbackHostname(hostnameOf(host))) {
      return true
    }
    if (policy.publicUrl) {
      const allowed = parseOrigin(policy.publicUrl)
      if (allowed && origin.origin === allowed.origin) return true
    }
    return false
  }
  const site = headerValue(req, 'sec-fetch-site')
  if (site && site.toLowerCase() === 'cross-site') return false
  return true
}
