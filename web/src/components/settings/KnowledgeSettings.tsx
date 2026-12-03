import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowsClockwise,
  Books,
  FileText,
  Globe,
  Plus,
  Trash,
  X,
} from '@phosphor-icons/react'

import * as api from '../../api'
import { t } from '../../i18n'
import { subscribeServerEvents } from '../../serverEvents'
import type { Notify } from '../../App'
import type {
  KnowledgeBaseView,
  KnowledgeDocumentPreview,
  KnowledgeDocumentSummary,
  KnowledgeScope,
  KnowledgeSourceView,
} from '../../types'
import { ConfirmDialog } from '../ConfirmDialog'
import styles from './KnowledgeSettings.module.css'

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)

const SOURCE_STATUS_LABEL: Record<KnowledgeSourceView['status'], Parameters<typeof t>[0]> = {
  importing: 'knowledgeStatusImporting',
  ready: 'knowledgeStatusReady',
  partial: 'knowledgeStatusPartial',
  error: 'knowledgeStatusError',
}

export function KnowledgeSettings({ notify }: { notify: Notify }) {
  const [bases, setBases] = useState<KnowledgeBaseView[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [documents, setDocuments] = useState<KnowledgeDocumentSummary[]>([])
  const [docsLoading, setDocsLoading] = useState(false)
  const [preview, setPreview] = useState<KnowledgeDocumentPreview | null>(null)
  const [previewText, setPreviewText] = useState('')
  const [previewHeading, setPreviewHeading] = useState('')
  const [previewBusy, setPreviewBusy] = useState(false)

  const [createOpen, setCreateOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [renameName, setRenameName] = useState('')
  const [webUrl, setWebUrl] = useState('')
  const [webScope, setWebScope] = useState<KnowledgeScope>('auto')
  const [busy, setBusy] = useState('')
  const [deleteBase, setDeleteBase] = useState<KnowledgeBaseView | null>(null)
  const [deleteSource, setDeleteSource] = useState<KnowledgeSourceView | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const selected = bases.find((base) => base.id === selectedId) ?? null
  const importing = selected?.sources.some((source) => source.status === 'importing') ?? false
  const docsKey = selected ? `${selected.id}:${selected.updatedAt}` : ''

  const loadBases = useCallback(async () => {
    try {
      const { bases: next } = await api.getKnowledgeBases()
      setBases(next)
      setSelectedId((current) => (
        current && next.some((base) => base.id === current) ? current : next[0]?.id ?? ''
      ))
      setError('')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [])

  const loadDocuments = useCallback(async (baseId: string) => {
    if (!baseId) {
      setDocuments([])
      return
    }
    setDocsLoading(true)
    try {
      const { documents: next } = await api.getKnowledgeDocuments(baseId)
      setDocuments(next)
    } catch (err) {
      notify('err', errorMessage(err))
    } finally {
      setDocsLoading(false)
    }
  }, [notify])

  useEffect(() => {
    void loadBases()
    return subscribeServerEvents((type) => {
      if (type === 'knowledge-updated') void loadBases()
    })
  }, [loadBases])

  useEffect(() => {
    if (!importing) return
    const timer = window.setInterval(() => void loadBases(), 1_200)
    return () => window.clearInterval(timer)
  }, [importing, loadBases])

  useEffect(() => {
    if (!docsKey) {
      setDocuments([])
      return
    }
    void loadDocuments(selectedId)
  }, [docsKey, selectedId, loadDocuments])

  useEffect(() => {
    setPreview(null)
    setPreviewText('')
    setPreviewHeading('')
    setRenaming(false)
  }, [selectedId])

  const createBase = async () => {
    if (!newName.trim() || busy) return
    setBusy('create')
    try {
      const { base } = await api.createKnowledgeBase(newName.trim())
      setNewName('')
      setCreateOpen(false)
      setSelectedId(base.id)
      await loadBases()
      notify('ok', t('knowledgeCreated'))
    } catch (err) {
      notify('err', errorMessage(err))
    } finally {
      setBusy('')
    }
  }

  const renameBase = async () => {
    if (!selected || !renameName.trim() || busy) return
    setBusy('rename')
    try {
      await api.renameKnowledgeBase(selected.id, renameName.trim())
      setRenaming(false)
      await loadBases()
    } catch (err) {
      notify('err', errorMessage(err))
    } finally {
      setBusy('')
    }
  }

  const confirmDeleteBase = async () => {
    if (!deleteBase) return
    const target = deleteBase
    setDeleteBase(null)
    setBusy('delete-base')
    try {
      await api.deleteKnowledgeBase(target.id)
      await loadBases()
      notify('ok', t('knowledgeDeleted'))
    } catch (err) {
      notify('err', errorMessage(err))
    } finally {
      setBusy('')
    }
  }

  const importMarkdown = async (files: File[]) => {
    if (!selected || files.length === 0 || busy) return
    setBusy('markdown')
    try {
      const payload = await Promise.all(files.map(async (file) => ({
        name: file.name,
        text: await file.text(),
      })))
      const { sources } = await api.importKnowledgeMarkdown(selected.id, payload)
      notify('ok', t('knowledgeImportStarted', { count: sources.length }))
      await loadBases()
    } catch (err) {
      notify('err', errorMessage(err))
    } finally {
      setBusy('')
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const importWeb = async () => {
    if (!selected || !webUrl.trim() || busy) return
    setBusy('web')
    try {
      await api.importKnowledgeWeb(selected.id, webUrl.trim(), webScope)
      setWebUrl('')
      notify('ok', t('knowledgeWebStarted'))
      await loadBases()
    } catch (err) {
      notify('err', errorMessage(err))
    } finally {
      setBusy('')
    }
  }

  const retrySource = async (source: KnowledgeSourceView) => {
    if (!selected || busy) return
    setBusy(`retry:${source.id}`)
    try {
      await api.retryKnowledgeSource(selected.id, source.id)
      await loadBases()
    } catch (err) {
      notify('err', errorMessage(err))
    } finally {
      setBusy('')
    }
  }

  const cancelSource = async (source: KnowledgeSourceView) => {
    if (!selected || busy) return
    setBusy(`cancel:${source.id}`)
    try {
      await api.cancelKnowledgeSource(selected.id, source.id)
      await loadBases()
    } catch (err) {
      notify('err', errorMessage(err))
    } finally {
      setBusy('')
    }
  }

  const confirmDeleteSource = async () => {
    if (!selected || !deleteSource) return
    const target = deleteSource
    setDeleteSource(null)
    setBusy(`delete-source:${target.id}`)
    try {
      await api.deleteKnowledgeSource(selected.id, target.id)
      await loadBases()
      await loadDocuments(selected.id)
      notify('ok', t('knowledgeSourceDeleted'))
    } catch (err) {
      notify('err', errorMessage(err))
    } finally {
      setBusy('')
    }
  }

  const openDocument = async (document: KnowledgeDocumentSummary) => {
    if (!selected || previewBusy) return
    setPreviewBusy(true)
    try {
      const view = await api.getKnowledgeDocument(selected.id, document.id)
      setPreview(view)
      setPreviewText(view.preview.text)
      setPreviewHeading(view.document.title)
    } catch (err) {
      notify('err', errorMessage(err))
    } finally {
      setPreviewBusy(false)
    }
  }

  const openSection = async (sectionId: string) => {
    if (!selected || !preview || previewBusy) return
    setPreviewBusy(true)
    try {
      const page = await api.readKnowledgeSection(selected.id, preview.document.id, sectionId, 0, 12_000)
      setPreviewText(page.text)
      setPreviewHeading(page.heading)
    } catch (err) {
      notify('err', errorMessage(err))
    } finally {
      setPreviewBusy(false)
    }
  }

  if (loading) {
    return <section className="setm-section"><p className={styles.muted}>{t('knowledgeLoading')}</p></section>
  }

  return (
    <section className="setm-section">
      <div className={styles.toolbar}>
        <div>
          <h3 className={styles.title}>{t('knowledgeTitle')}</h3>
          <p className={styles.hint}>{t('knowledgeHint')}</p>
        </div>
        <button
          type="button"
          className="setm-btn primary"
          disabled={Boolean(busy)}
          onClick={() => setCreateOpen((open) => !open)}
        >
          <Plus size={14} /> {t('knowledgeNew')}
        </button>
      </div>

      {createOpen && (
        <div className={styles.createRow}>
          <input
            className="setm-input"
            value={newName}
            autoFocus
            maxLength={80}
            placeholder={t('knowledgeNamePlaceholder')}
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void createBase()
              if (event.key === 'Escape') setCreateOpen(false)
            }}
          />
          <button type="button" className="setm-btn primary" disabled={!newName.trim() || Boolean(busy)} onClick={() => void createBase()}>
            {t('knowledgeCreate')}
          </button>
          <button type="button" className="setm-btn ghost" onClick={() => setCreateOpen(false)}>
            {t('cancel')}
          </button>
        </div>
      )}

      {error && <p className={styles.error} role="alert">{error}</p>}

      {bases.length === 0 ? (
        <div className={styles.empty}>
          <Books size={28} weight="duotone" />
          <p>{t('knowledgeEmpty')}</p>
          <p className={styles.muted}>{t('knowledgeEmptyHint')}</p>
        </div>
      ) : (
        <div className={styles.layout}>
          <aside className={styles.bases} aria-label={t('knowledgeTitle')}>
            {bases.map((base) => (
              <button
                key={base.id}
                type="button"
                className={`${styles.baseRow}${base.id === selectedId ? ` ${styles.baseActive}` : ''}`}
                onClick={() => setSelectedId(base.id)}
              >
                <Books size={16} weight="duotone" />
                <span className={styles.baseCopy}>
                  <span className={styles.baseName}>{base.name}</span>
                  <span className={styles.baseMeta}>
                    {t('knowledgeBaseMeta', {
                      documents: base.documentCount,
                      sources: base.sources.length,
                    })}
                  </span>
                </span>
              </button>
            ))}
          </aside>

          <div className={styles.detail}>
            {!selected ? (
              <p className={styles.muted}>{t('knowledgeSelectBase')}</p>
            ) : preview ? (
              <div className={styles.preview}>
                <div className={styles.previewHead}>
                  <button type="button" className="setm-btn ghost small" onClick={() => setPreview(null)}>
                    <ArrowLeft size={14} /> {t('knowledgeBack')}
                  </button>
                  <div className={styles.previewTitle}>
                    <strong>{previewHeading}</strong>
                    <span>{preview.source}</span>
                  </div>
                </div>
                <div className={styles.sectionChips}>
                  {preview.document.sections.filter((section) => section.title).map((section) => (
                    <button
                      key={section.id}
                      type="button"
                      className={styles.sectionChip}
                      disabled={previewBusy}
                      onClick={() => void openSection(section.id)}
                    >
                      {section.title}
                    </button>
                  ))}
                </div>
                <pre className={styles.previewText}>{previewText}</pre>
                {preview.preview.truncated && (
                  <p className={styles.muted}>{t('knowledgePreviewTruncated')}</p>
                )}
              </div>
            ) : (
              <>
                <header className={styles.baseHead}>
                  {renaming ? (
                    <div className={styles.renameRow}>
                      <input
                        className="setm-input"
                        value={renameName}
                        autoFocus
                        maxLength={80}
                        onChange={(event) => setRenameName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void renameBase()
                          if (event.key === 'Escape') setRenaming(false)
                        }}
                      />
                      <button type="button" className="setm-btn primary small" disabled={!renameName.trim() || Boolean(busy)} onClick={() => void renameBase()}>
                        {t('save')}
                      </button>
                      <button type="button" className="setm-btn ghost small" onClick={() => setRenaming(false)}>
                        {t('cancel')}
                      </button>
                    </div>
                  ) : (
                    <>
                      <div>
                        <h4 className={styles.baseTitle}>{selected.name}</h4>
                        <p className={styles.baseStats}>
                          {t('knowledgeBaseStats', {
                            documents: selected.documentCount,
                            chunks: selected.chunkCount,
                          })}
                        </p>
                      </div>
                      <div className={styles.headActions}>
                        <button
                          type="button"
                          className="setm-btn ghost small"
                          onClick={() => {
                            setRenameName(selected.name)
                            setRenaming(true)
                          }}
                        >
                          {t('knowledgeRename')}
                        </button>
                        <button type="button" className="setm-btn danger small" onClick={() => setDeleteBase(selected)}>
                          <Trash size={13} /> {t('knowledgeDelete')}
                        </button>
                      </div>
                    </>
                  )}
                </header>

                <div className={styles.importGrid}>
                  <div className={styles.importCard}>
                    <div className={styles.importTitle}><FileText size={16} /> {t('knowledgeImportMarkdown')}</div>
                    <p className={styles.importHint}>{t('knowledgeImportMarkdownHint')}</p>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".md,.markdown,.mdx,text/markdown"
                      multiple
                      hidden
                      onChange={(event) => void importMarkdown([...(event.target.files ?? [])])}
                    />
                    <button
                      type="button"
                      className="setm-btn primary small"
                      disabled={Boolean(busy)}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {busy === 'markdown' ? t('knowledgeImporting') : t('knowledgeChooseFiles')}
                    </button>
                  </div>
                  <div className={styles.importCard}>
                    <div className={styles.importTitle}><Globe size={16} /> {t('knowledgeImportWeb')}</div>
                    <p className={styles.importHint}>{t('knowledgeImportWebHint')}</p>
                    <div className={styles.webRow}>
                      <input
                        className="setm-input"
                        value={webUrl}
                        placeholder="https://example.com/docs"
                        onChange={(event) => setWebUrl(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void importWeb()
                        }}
                      />
                      <select
                        className={styles.scopeSelect}
                        value={webScope}
                        aria-label={t('knowledgeScope')}
                        onChange={(event) => setWebScope(event.target.value as KnowledgeScope)}
                      >
                        <option value="auto">{t('knowledgeScopeAuto')}</option>
                        <option value="page">{t('knowledgeScopePage')}</option>
                        <option value="section">{t('knowledgeScopeSection')}</option>
                      </select>
                      <button type="button" className="setm-btn primary small" disabled={!webUrl.trim() || Boolean(busy)} onClick={() => void importWeb()}>
                        {busy === 'web' ? t('knowledgeImporting') : t('knowledgeImport')}
                      </button>
                    </div>
                  </div>
                </div>

                <section className={styles.block}>
                  <div className={styles.blockHead}>
                    <h5>{t('knowledgeSources')}</h5>
                    <span>{selected.sources.length}</span>
                  </div>
                  {selected.sources.length === 0 ? (
                    <p className={styles.muted}>{t('knowledgeNoSources')}</p>
                  ) : selected.sources.map((source) => {
                    const progress = source.pagesDiscovered > 0
                      ? Math.min(100, Math.round((source.pagesIndexed / source.pagesDiscovered) * 100))
                      : 20
                    return (
                      <div key={source.id} className={styles.source}>
                        <span className={styles.sourceIcon}>
                          {source.kind === 'web' ? <Globe size={16} /> : <FileText size={16} />}
                        </span>
                        <div className={styles.sourceBody}>
                          <div className={styles.sourceTitle}>{source.title}</div>
                          <div className={styles.sourceLocation}>{source.location}</div>
                          <div className={styles.sourceMeta}>
                            <span className={`${styles.badge} ${styles[`badge_${source.status}`]}`}>
                              {t(SOURCE_STATUS_LABEL[source.status])}
                            </span>
                            <span>{t('knowledgePages', { indexed: source.pagesIndexed, discovered: source.pagesDiscovered })}</span>
                            <span>{t('knowledgeChunks', { count: source.chunks })}</span>
                          </div>
                          {source.status === 'importing' && (
                            <div className={styles.progress} aria-hidden="true">
                              <span style={{ width: `${progress}%` }} />
                            </div>
                          )}
                          {source.error && <p className={styles.sourceError}>{source.error}</p>}
                        </div>
                        <div className={styles.sourceActions}>
                          {source.status === 'importing' ? (
                            <button
                              type="button"
                              className="setm-btn ghost small"
                              disabled={Boolean(busy)}
                              onClick={() => void cancelSource(source)}
                            >
                              <X size={12} /> {t('knowledgeCancel')}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="setm-btn ghost small"
                              disabled={Boolean(busy)}
                              onClick={() => void retrySource(source)}
                            >
                              <ArrowsClockwise size={12} /> {t('knowledgeRetry')}
                            </button>
                          )}
                          <button
                            type="button"
                            className="setm-btn danger small"
                            disabled={Boolean(busy)}
                            onClick={() => setDeleteSource(source)}
                          >
                            <Trash size={12} />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </section>

                <section className={styles.block}>
                  <div className={styles.blockHead}>
                    <h5>{t('knowledgeDocuments')}</h5>
                    <span>{documents.length}</span>
                  </div>
                  {docsLoading ? (
                    <p className={styles.muted}>{t('knowledgeLoading')}</p>
                  ) : documents.length === 0 ? (
                    <p className={styles.muted}>{t('knowledgeNoDocuments')}</p>
                  ) : (
                    <div className={styles.docs}>
                      {documents.map((document) => (
                        <button
                          key={document.id}
                          type="button"
                          className={styles.doc}
                          disabled={previewBusy}
                          onClick={() => void openDocument(document)}
                        >
                          <FileText size={15} />
                          <span className={styles.docTitle}>{document.title}</span>
                          <span className={styles.docMeta}>
                            {t('knowledgeDocMeta', {
                              sections: document.sections,
                              chars: document.charCount,
                            })}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={deleteBase !== null}
        title={t('knowledgeDeleteTitle')}
        desc={t('knowledgeDeleteDesc', { name: deleteBase?.name ?? '' })}
        confirmLabel={t('knowledgeDelete')}
        danger
        onConfirm={() => void confirmDeleteBase()}
        onCancel={() => setDeleteBase(null)}
      />
      <ConfirmDialog
        open={deleteSource !== null}
        title={t('knowledgeDeleteSourceTitle')}
        desc={t('knowledgeDeleteSourceDesc', { name: deleteSource?.title ?? '' })}
        confirmLabel={t('knowledgeDelete')}
        danger
        onConfirm={() => void confirmDeleteSource()}
        onCancel={() => setDeleteSource(null)}
      />
    </section>
  )
}
