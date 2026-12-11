// Navigation policy for the main window.
//
// The console is a local SPA: renderer-initiated navigations may only stay on
// its own origin, and anything the page asks the OS to open must use a scheme
// that cannot launch local content or execute script. Keeping the decisions
// pure makes the allowlists testable without booting Electron.

/** Schemes the console may hand to `shell.openExternal`. */
const EXTERNAL_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:'])

/**
 * Whether a renderer-requested URL (new window / `window.open`) may be opened
 * by the OS. `http:`, `https:` and `mailto:` are allowed; everything else —
 * notably `file:`, `javascript:` and custom protocol handlers — is refused.
 */
export function isExternalNavigationAllowed(target: string): boolean {
  try {
    return EXTERNAL_PROTOCOLS.has(new URL(target).protocol)
  } catch {
    // Relative or malformed destinations have no protocol to trust.
    return false
  }
}

/**
 * Whether a renderer-initiated main-frame navigation may proceed. Only the
 * console's own HTTP(S) origin is trusted; other hosts, `file:`, `javascript:`
 * and anything else is blocked. `allowedOrigin` is empty until the host URL is
 * known, which denies every navigation during the splash phase.
 */
export function isSameOriginNavigation(target: string, allowedOrigin: string): boolean {
  if (allowedOrigin === '') return false
  try {
    const url = new URL(target)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    return url.origin === allowedOrigin
  } catch {
    return false
  }
}
