// Model capability resolution for context compaction.
//
// Compaction policy must not be inferred from model-name substrings. The only
// authoritative signals are the provider/model declaration and the wire
// protocol. When a capability is unknown, callers get `unknown` and must stay
// conservative instead of silently enabling a lossy rewrite.

import type { ImageData } from '../core/wire.ts'
import type { ProviderConfig, ProviderModelConfig, WireProtocol } from '../config.ts'

export type VisionSupport = 'yes' | 'no' | 'unknown'

export type ImageFamily = 'openai' | 'anthropic' | 'google' | 'unknown'

export type NativeCompactionSupport =
  | { kind: 'openai-v2'; endpoint?: string }
  | { kind: 'openai-v1'; endpoint?: string }
  | { kind: 'anthropic' }
  | { kind: 'none' }

export interface ModelCapabilities {
  /** Declared image input support. */
  vision: VisionSupport
  /** How the vision answer was derived; useful for diagnostics. */
  visionSource: 'model' | 'provider' | 'none'
  /** Wire family used for image token pricing. */
  imageFamily: ImageFamily
  /** True when the active protocol can encode image blocks at all. */
  wireSupportsImages: boolean
  /** Provider-native compaction lane, when the route declares one. */
  nativeCompaction: NativeCompactionSupport
  /** Effective context window, when declared. */
  contextWindow?: number
}

function normalized(value: string | undefined): string {
  return value?.trim().toLowerCase() ?? ''
}

function modalitiesOf(model: ProviderModelConfig | undefined): string[] | undefined {
  if (!model?.inputModalities) return undefined
  return model.inputModalities.map((entry) => normalized(entry))
}

function modalityAnswer(modalities: string[] | undefined): VisionSupport {
  if (!modalities || modalities.length === 0) return 'unknown'
  return modalities.some((entry) => entry === 'image' || entry === 'images' || entry === 'vision')
    ? 'yes'
    : 'no'
}

/** Whether a protocol is able to carry an image part on the wire. */
export function protocolSupportsImages(protocol: WireProtocol | undefined): boolean {
  switch (protocol ?? 'openai-completions') {
    case 'openai-completions':
    case 'openai-responses':
    case 'anthropic-messages':
    case 'gemini-generate-content':
      return true
    default:
      return false
  }
}

/**
 * Resolve image input support from the model declaration, then the provider
 * declaration. No model-name heuristic: a wrong `no` disables a useful method,
 * but a wrong `yes` sends images to a text-only endpoint and loses the turn.
 */
export function resolveVisionSupport(
  provider: ProviderConfig,
  modelId: string,
): { vision: VisionSupport; source: 'model' | 'provider' | 'none' } {
  const model = provider.models.find((entry) => entry.id === modelId)
  const modelAnswer = modalityAnswer(modalitiesOf(model))
  if (modelAnswer !== 'unknown') return { vision: modelAnswer, source: 'model' }
  const providerAnswer = modalityAnswer(
    provider.inputModalities?.map((entry) => normalized(entry)),
  )
  if (providerAnswer !== 'unknown') return { vision: providerAnswer, source: 'provider' }
  return { vision: 'unknown', source: 'none' }
}

/** Image pricing family from the wire protocol. */
export function imageFamilyOf(provider: ProviderConfig): ImageFamily {
  switch (provider.protocol ?? 'openai-completions') {
    case 'anthropic-messages':
      return 'anthropic'
    case 'gemini-generate-content':
      return 'google'
    case 'openai-completions':
    case 'openai-responses':
      return 'openai'
    default:
      return 'unknown'
  }
}

function sameOrigin(left: string, right: string): boolean {
  try {
    const a = new URL(left)
    const b = new URL(right)
    return a.protocol === b.protocol && a.host === b.host
  } catch {
    return false
  }
}

function joinResponseEndpoint(baseURL: string, suffix: string): string {
  const base = baseURL.replace(/\/+$/, '')
  if (base.endsWith(suffix)) return base
  if (/\/(?:v1|v1beta\d*)$/.test(base)) {
    return suffix.startsWith('/') ? `${base}${suffix}` : `${base}/${suffix}`
  }
  return `${base}/v1/${suffix.replace(/^\/+/, '')}`
}

/**
 * Provider-native compaction capability. This only reports what the route is
 * configured/known to expose; the request itself is implemented separately so
 * a capability probe can never mutate a session.
 */
export function resolveNativeCompaction(
  provider: ProviderConfig,
  modelId: string,
): NativeCompactionSupport {
  const model = provider.models.find((entry) => entry.id === modelId)
  if (model?.remoteCompaction?.enabled === false) return { kind: 'none' }
  if (provider.protocol !== 'openai-responses') return { kind: 'none' }

  const configured = model?.remoteCompaction
  const endpoint = configured?.endpoint?.trim()
  const v2Endpoint = configured?.v2Endpoint?.trim() ?? configured?.streamingEndpoint?.trim()
  if (v2Endpoint) return { kind: 'openai-v2', endpoint: v2Endpoint }
  if (endpoint) return { kind: 'openai-v1', endpoint }

  // The official OpenAI route exposes both lanes; a custom OpenAI-compatible
  // gateway does not, even though it speaks the same protocol.
  const official = provider.id === 'openai' && sameOrigin(provider.baseURL, 'https://api.openai.com')
  if (official) {
    return { kind: 'openai-v2', endpoint: joinResponseEndpoint(provider.baseURL, '/responses') }
  }
  return { kind: 'none' }
}

/** All capabilities compaction needs for one selection. */
export function resolveModelCapabilities(
  provider: ProviderConfig,
  modelId: string,
): ModelCapabilities {
  const vision = resolveVisionSupport(provider, modelId)
  const model = provider.models.find((entry) => entry.id === modelId)
  return {
    vision: vision.vision,
    visionSource: vision.source,
    imageFamily: imageFamilyOf(provider),
    wireSupportsImages: protocolSupportsImages(provider.protocol),
    nativeCompaction: resolveNativeCompaction(provider, modelId),
    ...(model?.contextWindow ?? provider.defaultContextWindow
      ? { contextWindow: model?.contextWindow ?? provider.defaultContextWindow }
      : {}),
  }
}

// ============================================================================
// Image token estimation
// ============================================================================

interface ImageSize {
  width: number
  height: number
}

function pngSize(bytes: Buffer): ImageSize | undefined {
  if (bytes.length < 24) return undefined
  if (bytes.readUInt32BE(0) !== 0x89504e47 || bytes.readUInt32BE(4) !== 0x0d0a1a0a) return undefined
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  return width > 0 && height > 0 ? { width, height } : undefined
}

function gifSize(bytes: Buffer): ImageSize | undefined {
  if (bytes.length < 10) return undefined
  if (bytes.toString('ascii', 0, 3) !== 'GIF') return undefined
  const width = bytes.readUInt16LE(6)
  const height = bytes.readUInt16LE(8)
  return width > 0 && height > 0 ? { width, height } : undefined
}

function jpegSize(bytes: Buffer): ImageSize | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1
      continue
    }
    const marker = bytes[offset + 1]!
    // SOF0..SOF15 except DHT/JPG/DAC.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = bytes.readUInt16BE(offset + 5)
      const width = bytes.readUInt16BE(offset + 7)
      return width > 0 && height > 0 ? { width, height } : undefined
    }
    const length = bytes.readUInt16BE(offset + 2)
    if (length < 2) return undefined
    offset += 2 + length
  }
  return undefined
}

function webpSize(bytes: Buffer): ImageSize | undefined {
  if (bytes.length < 30) return undefined
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') {
    return undefined
  }
  const chunk = bytes.toString('ascii', 12, 16)
  if (chunk === 'VP8X') {
    const width = 1 + bytes.readUIntLE(24, 3)
    const height = 1 + bytes.readUIntLE(27, 3)
    return { width, height }
  }
  if (chunk === 'VP8 ') {
    const width = bytes.readUInt16LE(26) & 0x3fff
    const height = bytes.readUInt16LE(28) & 0x3fff
    return width > 0 && height > 0 ? { width, height } : undefined
  }
  if (chunk === 'VP8L') {
    const bits = bytes.readUInt32LE(21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
  }
  return undefined
}

/** Decode just enough of the base64 payload to read image dimensions. */
export function imageSizeOf(image: ImageData): ImageSize | undefined {
  const head = image.data.slice(0, 64 * 1024)
  let bytes: Buffer
  try {
    bytes = Buffer.from(head, 'base64')
  } catch {
    return undefined
  }
  const mime = image.mime.toLowerCase()
  if (mime.includes('png')) return pngSize(bytes)
  if (mime.includes('jpeg') || mime.includes('jpg')) return jpegSize(bytes)
  if (mime.includes('gif')) return gifSize(bytes)
  if (mime.includes('webp')) return webpSize(bytes)
  return pngSize(bytes) ?? jpegSize(bytes) ?? gifSize(bytes) ?? webpSize(bytes)
}

/** Conservative default when the dimensions or the provider rule are unknown. */
export const UNKNOWN_IMAGE_TOKENS = 1600

/**
 * Billed-token estimate for one image. The values are deliberately
 * conservative planning numbers, not a billing replacement: the provider's
 * usage remains the source of truth after a request.
 */
export function estimateImageTokens(
  image: ImageData,
  family: ImageFamily = 'unknown',
): number {
  if (!image.data || !image.mime.startsWith('image/')) return 0
  const size = imageSizeOf(image)
  if (!size) return UNKNOWN_IMAGE_TOKENS
  switch (family) {
    case 'anthropic':
      // Claude's visual-token formula; caps at the high-resolution ceiling.
      return Math.min(4784, Math.max(200, Math.ceil((size.width * size.height) / 750)))
    case 'google':
      // Gemini 3.x bills a fixed media budget regardless of dimensions.
      return 1120
    case 'openai': {
      // 85 base + 170 per 512x512 tile, capped at four tiles.
      const tiles = Math.min(4, Math.ceil(size.width / 512) * Math.ceil(size.height / 512))
      return 85 + 170 * tiles
    }
    default:
      return UNKNOWN_IMAGE_TOKENS
  }
}

/**
 * Convert an internal image to the transport shape used by adapters. Kept in
 * this module so pricing and wire encoding always agree on the data URL.
 */
export function imageDataUrl(image: ImageData): string {
  return `data:${image.mime};base64,${image.data}`
}
