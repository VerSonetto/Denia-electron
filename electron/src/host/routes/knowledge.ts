// Knowledge-base HTTP API: management, imports, search and full reading.

import type { IncomingMessage, ServerResponse } from 'node:http'

import type { KnowledgeService } from '../../knowledge/service.ts'
import type { KnowledgeScope } from '../../knowledge/types.ts'
import { apiError, json, readJson, safeDecode } from '../http.ts'

export interface KnowledgeApiContext {
  knowledge: KnowledgeService
  broadcast: (event: { type: string; [key: string]: unknown }) => void
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function scopeValue(value: unknown): KnowledgeScope {
  return value === 'page' || value === 'section' ? value : 'auto'
}

export async function handleKnowledgeApi(
  ctx: KnowledgeApiContext,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  url: URL,
  method: string,
): Promise<boolean> {
  if (pathname === '/api/knowledge') {
    if (method === 'GET') {
      json(res, 200, { bases: ctx.knowledge.list() })
      return true
    }
    if (method === 'POST') {
      const body = await readJson(req)
      try {
        const base = ctx.knowledge.create(stringValue(body.name))
        ctx.broadcast({ type: 'knowledge-updated', baseId: base.id })
        json(res, 201, { base })
      } catch (error) {
        apiError(res, 400, 'knowledge/invalid', error instanceof Error ? error.message : String(error))
      }
      return true
    }
  }

  const baseMatch = /^\/api\/knowledge\/([^/]+)$/u.exec(pathname)
  if (baseMatch) {
    const baseId = safeDecode(baseMatch[1]!)
    if (method === 'PATCH') {
      const body = await readJson(req)
      try {
        const base = ctx.knowledge.rename(baseId, stringValue(body.name))
        ctx.broadcast({ type: 'knowledge-updated', baseId })
        json(res, 200, { base })
      } catch (error) {
        apiError(res, 400, 'knowledge/invalid', error instanceof Error ? error.message : String(error))
      }
      return true
    }
    if (method === 'DELETE') {
      try {
        ctx.knowledge.remove(baseId)
        ctx.broadcast({ type: 'knowledge-updated', baseId })
        json(res, 200, { ok: true })
      } catch (error) {
        apiError(res, 404, 'knowledge/not-found', error instanceof Error ? error.message : String(error))
      }
      return true
    }
  }

  const sourceMatch = /^\/api\/knowledge\/([^/]+)\/sources\/([^/]+)(?:\/(retry|cancel))?$/u.exec(pathname)
  if (sourceMatch) {
    const baseId = safeDecode(sourceMatch[1]!)
    const sourceId = safeDecode(sourceMatch[2]!)
    const action = sourceMatch[3] ?? ''
    if (method === 'POST' && action === 'retry') {
      try {
        const source = ctx.knowledge.retry(baseId, sourceId)
        ctx.broadcast({ type: 'knowledge-updated', baseId })
        json(res, 202, { source })
      } catch (error) {
        apiError(res, 400, 'knowledge/retry', error instanceof Error ? error.message : String(error))
      }
      return true
    }
    if (method === 'POST' && action === 'cancel') {
      try {
        ctx.knowledge.cancel(baseId, sourceId)
        ctx.broadcast({ type: 'knowledge-updated', baseId })
        json(res, 200, { ok: true })
      } catch (error) {
        apiError(res, 404, 'knowledge/not-found', error instanceof Error ? error.message : String(error))
      }
      return true
    }
    if (method === 'DELETE' && action === '') {
      try {
        ctx.knowledge.removeSource(baseId, sourceId)
        ctx.broadcast({ type: 'knowledge-updated', baseId })
        json(res, 200, { ok: true })
      } catch (error) {
        apiError(res, 404, 'knowledge/not-found', error instanceof Error ? error.message : String(error))
      }
      return true
    }
  }

  const markdownMatch = /^\/api\/knowledge\/([^/]+)\/markdown$/u.exec(pathname)
  if (markdownMatch && method === 'POST') {
    const baseId = safeDecode(markdownMatch[1]!)
    const body = await readJson(req)
    const files = Array.isArray(body.files)
      ? body.files
          .filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null)
          .map((entry) => ({ name: stringValue(entry.name), text: stringValue(entry.text) }))
      : []
    try {
      const sources = ctx.knowledge.importMarkdown(baseId, files)
      ctx.broadcast({ type: 'knowledge-updated', baseId })
      json(res, 202, { sources })
    } catch (error) {
      apiError(res, 400, 'knowledge/import', error instanceof Error ? error.message : String(error))
    }
    return true
  }

  const webMatch = /^\/api\/knowledge\/([^/]+)\/web$/u.exec(pathname)
  if (webMatch && method === 'POST') {
    const baseId = safeDecode(webMatch[1]!)
    const body = await readJson(req)
    try {
      const source = ctx.knowledge.addWeb(
        baseId,
        stringValue(body.url),
        scopeValue(body.scope),
      )
      ctx.broadcast({ type: 'knowledge-updated', baseId })
      json(res, 202, { source })
    } catch (error) {
      apiError(res, 400, 'knowledge/import', error instanceof Error ? error.message : String(error))
    }
    return true
  }

  const searchMatch = /^\/api\/knowledge\/([^/]+)\/search$/u.exec(pathname)
  if (searchMatch && method === 'GET') {
    const baseId = safeDecode(searchMatch[1]!)
    const query = (url.searchParams.get('q') ?? '').trim()
    if (!query) {
      apiError(res, 400, 'knowledge/query-empty', '检索关键词不能为空')
      return true
    }
    const limit = Number(url.searchParams.get('limit') ?? '8')
    try {
      const hits = ctx.knowledge.store.search([baseId], query, Number.isFinite(limit) ? limit : 8)
      json(res, 200, { hits })
    } catch (error) {
      apiError(res, 404, 'knowledge/not-found', error instanceof Error ? error.message : String(error))
    }
    return true
  }

  const documentMatch = /^\/api\/knowledge\/([^/]+)\/documents(?:\/([^/]+))?(?:\/(sections|read))?$/u.exec(pathname)
  if (documentMatch) {
    const baseId = safeDecode(documentMatch[1]!)
    const documentId = documentMatch[2] ? safeDecode(documentMatch[2]) : ''
    const action = documentMatch[3] ?? ''
    try {
      if (!documentId && method === 'GET') {
        const sourceId = url.searchParams.get('sourceId') ?? undefined
        json(res, 200, { documents: ctx.knowledge.store.listDocuments(baseId, sourceId) })
        return true
      }
      if (documentId && method === 'GET' && action === 'sections') {
        json(res, 200, { sections: ctx.knowledge.store.sectionsOf(baseId, documentId) })
        return true
      }
      if (documentId && method === 'GET' && action === 'read') {
        const sectionId = url.searchParams.get('sectionId')
        const cursor = Number(url.searchParams.get('cursor') ?? '0')
        const limit = Number(url.searchParams.get('limit') ?? '8000')
        json(res, 200, ctx.knowledge.store.read(
          baseId,
          documentId,
          sectionId,
          Number.isFinite(cursor) ? cursor : 0,
          Number.isFinite(limit) ? limit : 8000,
        ))
        return true
      }
      if (documentId && method === 'GET' && action === '') {
        const view = ctx.knowledge.store.documentView(baseId, documentId)
        if (url.searchParams.get('preview') === '1') {
          const page = ctx.knowledge.store.read(baseId, documentId, null, 0, 20_000)
          json(res, 200, {
            ...view,
            document: {
              id: view.document.id,
              sourceId: view.document.sourceId,
              title: view.document.title,
              ...(view.document.url ? { url: view.document.url } : {}),
              ...(view.document.path ? { path: view.document.path } : {}),
              charCount: view.document.charCount,
              sections: view.document.sections,
              updatedAt: view.document.updatedAt,
            },
            preview: {
              text: page.text,
              truncated: !page.done,
              totalChars: page.totalChars,
            },
          })
          return true
        }
        json(res, 200, view)
        return true
      }
    } catch (error) {
      apiError(res, 404, 'knowledge/not-found', error instanceof Error ? error.message : String(error))
      return true
    }
  }

  return false
}
