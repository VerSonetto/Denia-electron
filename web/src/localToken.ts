/**
 * Local-console credentials.
 *
 * The host now requires a per-process API token on every `/api` request, even
 * from 127.0.0.1. Production injects it into index.html before the SPA boots;
 * the Vite dev server serves its own HTML, so this module falls back to the
 * same-origin `/api/bootstrap` endpoint (the Vite proxy makes it same-origin).
 *
 * Remote paired devices get no local token: bootstrap answers 403 and the
 * existing HttpOnly device cookie continues to authenticate their requests.
 * `previewKey` is separate because a sandboxed preview iframe has an opaque
 * origin and can send neither the header nor the cookie.
 */

declare global {
  interface Window {
    __DENIA_LOCAL_TOKEN__?: string
    __DENIA_PREVIEW_KEY__?: string
  }
}

const initialToken = typeof window !== 'undefined' ? window.__DENIA_LOCAL_TOKEN__ ?? '' : ''
const initialPreviewKey = typeof window !== 'undefined' ? window.__DENIA_PREVIEW_KEY__ ?? '' : ''

let token = initialToken
let previewKey = initialPreviewKey
let tokenPending: Promise<string> | null = null
let tokenAttempted = initialToken !== ''
let previewPending: Promise<string> | null = null

export function getLocalToken(): string {
  return token
}

export function getPreviewKey(): string {
  return previewKey
}

/** Header map for fetch/XHR requests; empty for remote clients. */
export function localTokenHeaders(): Record<string, string> {
  return token ? { 'x-denia-local-token': token } : {}
}

/** Append the token for transports that cannot set headers (WebSocket). */
export function withLocalToken(url: string): string {
  if (!token) return url
  const separator = url.includes('?') ? '&' : '?'
  return `${url}${separator}token=${encodeURIComponent(token)}`
}

async function fetchJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetch(path, {
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (!response.ok) return null
    const body = (await response.json()) as unknown
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function adopt(body: Record<string, unknown> | null): string {
  if (typeof body?.token === 'string' && body.token !== '') token = body.token
  if (typeof body?.previewKey === 'string' && body.previewKey !== '') previewKey = body.previewKey
  return token
}

/** Resolve the local token once; resolves to '' for remote clients. */
export function ensureLocalToken(): Promise<string> {
  if (token) return Promise.resolve(token)
  if (tokenPending) return tokenPending
  // Remote devices never get one; do not hit /api/bootstrap on every request.
  if (tokenAttempted) return Promise.resolve('')
  tokenAttempted = true
  tokenPending = fetchJson('/api/bootstrap')
    .then((body) => adopt(body))
    .finally(() => {
      tokenPending = null
    })
  return tokenPending
}

/** Resolve the preview capability (bootstrap locally, dedicated endpoint remotely). */
export async function ensurePreviewKey(): Promise<string> {
  if (previewKey) return previewKey
  await ensureLocalToken()
  if (previewKey) return previewKey
  previewPending ??= fetchJson('/api/fs/preview-key')
    .then((body) => (typeof body?.key === 'string' ? body.key : ''))
    .then((key) => {
      if (key !== '') previewKey = key
      return previewKey
    })
    .finally(() => {
      previewPending = null
    })
  return previewPending
}
