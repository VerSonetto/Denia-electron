// Test harness that mimics the local SPA's bootstrap.
//
// The host now requires the per-process local API token on every `/api`
// request, including loopback ones. The real UI receives it from index.html or
// /api/bootstrap; Node's fetch has neither a cookie jar nor injection, so this
// module (loaded with `node --import`) fetches the same bootstrap endpoint once
// per loopback origin and attaches the header to subsequent API calls.
//
// Tests that must prove a request is rejected use the exported `rawFetch`,
// which is the untouched platform implementation.

const originalFetch = globalThis.fetch.bind(globalThis)

/** Fetch without the local-token harness (for security regression tests). */
export const rawFetch: typeof fetch = originalFetch

const tokens = new Map<string, Promise<string | null>>()

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

function headersOf(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): Headers {
  if (init?.headers) return new Headers(init.headers)
  if (typeof input === 'object' && input !== null && 'headers' in input) {
    return new Headers((input as { headers: Headers }).headers)
  }
  return new Headers()
}

function bootstrapToken(origin: string): Promise<string | null> {
  const cached = tokens.get(origin)
  if (cached) return cached
  const pending = originalFetch(`${origin}/api/bootstrap`, {
    headers: { accept: 'application/json' },
    // A mock server that does not implement bootstrap must not stall the test.
    signal: AbortSignal.timeout(2_000),
  })
    .then(async (response) => {
      if (!response.ok) return null
      const body = (await response.json()) as { token?: unknown }
      return typeof body.token === 'string' && body.token !== '' ? body.token : null
    })
    .catch(() => null)
  tokens.set(origin, pending)
  return pending
}

function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === '127.0.0.1' ||
    hostname === 'localhost' ||
    hostname === '::1' ||
    hostname === '[::1]'
  )
}

globalThis.fetch = (async (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => {
  const rawUrl = urlOf(input)
  let parsed: URL
  try {
    parsed = new URL(rawUrl, 'http://localhost')
  } catch {
    return originalFetch(input, init)
  }
  if (!parsed.pathname.startsWith('/api/') || !isLoopbackHostname(parsed.hostname)) {
    return originalFetch(input, init)
  }
  const headers = headersOf(input, init)
  if (headers.has('x-denia-local-token')) return originalFetch(input, init)
  // Relayed requests carry their own per-process proof and must not trigger a
  // bootstrap to the relay target (relay tests use a mock HTTP server).
  if (headers.has('x-denia-relay-proof')) return originalFetch(input, init)
  // Keep a body reference intact; only the header map changes.
  const token = await bootstrapToken(parsed.origin)
  if (token) headers.set('x-denia-local-token', token)
  return originalFetch(input, { ...init, headers })
}) as typeof fetch
