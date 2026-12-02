// Edit matching that tolerates formatting noise without rewriting untouched
// bytes. Models emit `\n` while files on Windows use `\r\n`, and a UTF-8 BOM
// sits in front of content the model usually does not include in old_string.
//
// Matching normalizes CRLF/CR to LF and ignores one leading BOM on either
// side, then maps the match back to the original byte offsets. Replacement
// text follows the line-ending style of the region it replaces (falling back
// to the file's dominant style), so a CRLF file stays CRLF and an LF file
// stays LF.

export type Eol = '\r\n' | '\n' | '\r'

export interface EditMatch {
  start: number
  /** Exclusive, in original-text offsets. */
  end: number
}

const BOM = '\uFEFF'

function leadingBomLength(text: string): number {
  return text.charCodeAt(0) === 0xfeff ? 1 : 0
}

function normalizeEol(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/**
 * Normalized text plus a map from every normalized offset (including the end
 * sentinel) back to the original offset. `from` skips a leading BOM.
 */
function normalizeWithMap(text: string, from: number): { text: string; map: number[] } {
  // Native replace builds the normalized string in one pass; the map keeps
  // original offsets so untouched bytes never need to be reconstructed.
  const normalized = (from === 0 ? text : text.slice(from)).replace(/\r\n?/g, '\n')
  const map: number[] = new Array(normalized.length + 1)
  let at = 0
  for (let index = from; index < text.length;) {
    map[at++] = index
    index += text.charCodeAt(index) === 13 && text.charCodeAt(index + 1) === 10 ? 2 : 1
  }
  map[at] = text.length
  return { text: normalized, map }
}

/**
 * All non-overlapping matches of `oldString` in `text`. Line-ending style and
 * a leading BOM are ignored for matching; the returned ranges address the
 * original text so callers preserve every untouched byte.
 */
export function findEditMatches(
  text: string,
  oldString: string,
  replaceAll: boolean,
): EditMatch[] {
  const base = leadingBomLength(text)
  const needle = oldString.charCodeAt(0) === 0xfeff ? oldString.slice(1) : oldString
  if (needle.length === 0) return []

  // Raw search is safe when the needle cannot cross a different line ending:
  // single-line needles always are, and multi-line needles are when the file
  // has no CR at all. This keeps small edits in large CRLF files allocation-free.
  const rawSafe =
    !needle.includes('\r') && (!needle.includes('\n') || !text.includes('\r'))
  if (rawSafe) {
    const matches: EditMatch[] = []
    let from = base
    while (true) {
      const at = text.indexOf(needle, from)
      if (at < 0) break
      matches.push({ start: at, end: at + needle.length })
      if (!replaceAll) break
      from = at + needle.length
    }
    return matches
  }

  const query = normalizeEol(needle)
  if (query.length === 0) return []
  const normalized = normalizeWithMap(text, base)
  const matches: EditMatch[] = []
  let from = 0
  while (true) {
    const at = normalized.text.indexOf(query, from)
    if (at < 0) break
    const end = at + query.length
    matches.push({ start: normalized.map[at]!, end: normalized.map[end]! })
    if (!replaceAll) break
    from = end
  }
  return matches
}

/** First line ending in `text`, or null when it has none. */
export function eolOf(text: string): Eol | null {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code === 10) return '\n'
    if (code === 13) return text.charCodeAt(index + 1) === 10 ? '\r\n' : '\r'
  }
  return null
}

/** Most common line ending, used when the matched region has no newline. */
export function dominantEol(text: string): Eol {
  let crlf = 0
  let lf = 0
  let cr = 0
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code === 13) {
      if (text.charCodeAt(index + 1) === 10) {
        crlf += 1
        index += 1
      } else {
        cr += 1
      }
    } else if (code === 10) {
      lf += 1
    }
  }
  if (crlf > 0 && crlf >= lf && crlf >= cr) return '\r\n'
  if (lf > 0 && lf >= cr) return '\n'
  return cr > 0 ? '\r' : '\n'
}

/**
 * Rewrite `newString` to the line-ending style of the matched region, or the
 * file's dominant style when that region is single-line.
 */
export function adaptReplacement(newString: string, matched: string, fallback: Eol): string {
  if (!newString.includes('\r') && !newString.includes('\n')) return newString
  const target = eolOf(matched) ?? fallback
  if (target === '\r\n') return newString.replace(/\r\n|\r|\n/g, '\r\n')
  if (target === '\r') return newString.replace(/\r\n|\r|\n/g, '\r')
  return newString.replace(/\r\n?/g, '\n')
}
