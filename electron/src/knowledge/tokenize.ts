// Tokenization shared by indexing and search.
//
// Chinese has no spaces, so a plain whitespace tokenizer misses almost every
// useful query. We combine:
//   - ASCII/identifier words (`connect`, `knowledge_read`, `v1`);
//   - Intl.Segmenter words (when the runtime recognizes them);
//   - overlapping Han bigrams, which match compound nouns even when the
//     segmenter splits them differently from the user's query.
//
// The same function runs over titles and body text. Titles are weighted by
// repeating their tokens when the index is built.

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })

const STOPWORDS = new Set([
  '的', '了', '和', '与', '及', '或', '在', '是', '有', '为', '被', '把', '让',
  '我', '你', '他', '她', '它', '我们', '你们', '他们',
  '这', '那', '这个', '那个', '这些', '那些', '一个', '一种', '一些',
  '怎么', '如何', '什么', '哪些', '是否', '能否', '可以', '需要', '应该',
  '吗', '呢', '吧', '啊', '呀', '着', '过', '也', '还', '就', '都', '而',
  '因为', '所以', '如果', '但是', '然后', '已经', '还是', '就是', '没有',
  '进行', '使用', '通过', '对于', '关于', '以及', '并且', '或者',
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with',
  'is', 'are', 'was', 'were', 'be', 'been', 'this', 'that', 'these', 'those',
  'how', 'what', 'which', 'can', 'could', 'should', 'would', 'do', 'does',
])

/** Split a Han run into overlapping bigrams, keeping single characters alone. */
function hanTerms(run: string): string[] {
  const chars = [...run]
  if (chars.length === 1) return [chars[0]!]
  const terms: string[] = []
  for (let index = 0; index + 1 < chars.length; index += 1) {
    const term = `${chars[index]!}${chars[index + 1]!}`
    if (!STOPWORDS.has(term)) terms.push(term)
  }
  return terms
}

function asciiTerms(text: string): string[] {
  const terms: string[] = []
  for (const match of text.matchAll(/[a-z0-9][a-z0-9_.:/+-]*/gu)) {
    let term = match[0]
    // A URL or path often ends in punctuation that is not part of the name.
    term = term.replace(/[.:/+-]+$/u, '')
    if (term.length < 2) continue
    if (STOPWORDS.has(term)) continue
    terms.push(term)
  }
  return terms
}

function segmentedTerms(run: string): string[] {
  const terms: string[] = []
  for (const part of segmenter.segment(run)) {
    if (!part.isWordLike) continue
    const term = part.segment.trim()
    if (term.length < 2 || STOPWORDS.has(term)) continue
    terms.push(term)
  }
  return terms
}

/** Index tokens, with duplicates preserved so term frequency is meaningful. */
export function tokenize(text: string): string[] {
  const normalized = text.normalize('NFKC').toLowerCase()
  const terms = asciiTerms(normalized)
  for (const match of normalized.matchAll(/\p{Script=Han}+/gu)) {
    terms.push(...segmentedTerms(match[0]), ...hanTerms(match[0]))
  }
  return terms
}

/** Query tokens: unique, stopword-filtered, preserving first-seen order. */
export function queryTerms(text: string): string[] {
  const seen = new Set<string>()
  const terms: string[] = []
  for (const term of tokenize(text)) {
    if (seen.has(term)) continue
    seen.add(term)
    terms.push(term)
  }
  return terms
}

/** Normalized text used for the small exact-phrase bonus in ranking. */
export function phraseText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
}

/** Remove markup noise while keeping readable text for snippets. */
export function plainText(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}
