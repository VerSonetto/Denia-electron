/**
 * 提供方编辑弹窗(居中模态):全自动保存,**没有保存按钮**。
 * - 表单快照随时按 payload 比对,变化后停笔约 0.8s 自动落盘;没变化不重复写。
 * - 新增的路由 ID 以失焦为「开工」信号:在此之前不落盘,避免半途碎片建出孤儿网关。
 * - 已存在的路由 ID 仍可修改:失焦/关窗时把旧键与新键放在同一个 PUT 里原子迁移。
 * - 密钥值在输入框里直接编辑,回车/保存按钮是显式提交点(不参与 debounce);
 *   眼睛查看、复制、清除都在同一行完成。
 * - 校验就地即时跑;不合法的字段保持上一次的已存值,不把坏 URL 推给在跑的路由。
 * Esc / 遮罩双击 / 「完成」都先 flush 在途改动再关窗。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as api from '../../api'
import { t } from '../../i18n'
import {
  WIRE_PROTOCOLS,
  entryFromWire,
  entryToWire,
  type CatalogModelEntry,
} from '../../modelCatalog'
import { Badge, Button, ChipRadio, Field, NumberInput, TextInput } from './atoms/form'
import { ConfirmDialog } from '../ConfirmDialog'
import { IconCheck, IconCopy, IconEye, IconEyeOff, IconTrash } from '../icons'
import formStyles from './atoms/atoms.module.css'
import { AutosaveStatus } from './AutosaveStatus'
import { ModelRowsEditor } from './ModelRowsEditor'
import type { ProviderAutosave } from './useProviderAutosave'
import type { Notify } from '../../App'
import type { CredentialInfo, OpenAiProfile, WireProtocol } from '../../types'
import styles from './ProviderModal.module.css'

/** 密钥引用名:由路由 ID 派生,必须是合法环境变量名(数字开头补 `_`)。 */
function deriveKeyRef(routeId: string): string {
  const base = routeId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')
  const head = base.length > 0 && base[0] >= '0' && base[0] <= '9' ? '_' : ''
  return head + base + '_API_KEY'
}

/** HTTP 请求头名称的 token 语法(与后端 reqwest 校验一致)。 */
const HEADER_NAME_PATTERN = /^[!#%&'*+\-.^_`|~0-9A-Za-z$]+$/

const BASE_URL_PATTERN = /^https?:\/\//i

/**
 * 密钥预览:中段省略,避免一把长 key 在输入框里横向滚动。
 * 完整值仍保留在状态里,复制按钮拿到的永远是整把密钥。
 */
const KEY_PREVIEW_HEAD = 12
const KEY_PREVIEW_TAIL = 6
const KEY_MASK = '••••••••••••'

function keyPreview(value: string): string {
  const key = value.trim()
  if (key.length <= KEY_PREVIEW_HEAD + KEY_PREVIEW_TAIL + 1) return key
  return `${key.slice(0, KEY_PREVIEW_HEAD)}…${key.slice(-KEY_PREVIEW_TAIL)}`
}

/** 停笔多久落盘:够跨过一次中文补选的停顿,又不至于让人怀疑"存了没"。 */
const AUTOSAVE_DEBOUNCE_MS = 800

interface FormErrors {
  routeId?: string
  baseURL?: string
  ctx?: string
  maxTokens?: string
  models?: string
  headers?: string
}

interface HeaderRow {
  name: string
  value: string
}

/** 一次落盘的完整内容:key = providers 的键,value = 该键的 profile。 */
interface Payload {
  id: string
  profile: Record<string, unknown>
  modelsRaw: string
}

function headerErrorOf(rows: HeaderRow[]): string | undefined {
  for (const row of rows) {
    const name = row.name.trim()
    if (!name) continue
    if (!HEADER_NAME_PATTERN.test(name) || !row.value.trim()) {
      return t('llm.field.headersInvalid')
    }
  }
  return undefined
}

function modelsErrorOf(entries: CatalogModelEntry[]): string | undefined {
  const seen = new Set<string>()
  for (const entry of entries) {
    const modelId = entry.id.trim()
    // 只拦非空与重复;不校验字符格式(网关模型 id 常含 `/`、`:` 等)。
    if (!modelId) return t('modelsInvalid')
    if (seen.has(modelId)) return t('llm.models.duplicate', { id: modelId })
    seen.add(modelId)
  }
  return undefined
}

export function ProviderModal({
  route,
  initial,
  credentials,
  notify,
  autosave,
  onChanged,
  onClose,
}: {
  /** 编辑的路由 id;null = 新增两步流程。 */
  route: string | null
  initial: OpenAiProfile | null
  credentials: Record<string, CredentialInfo>
  notify: Notify
  autosave: ProviderAutosave
  /** 凭据等旁路改动后重拉设置(刷新密钥徽标)。 */
  onChanged: () => void
  onClose: () => void
}) {
  /** 已落盘的路由 id;null = 还没建出来(新增且尚未提交过)。 */
  const [createdId, setCreatedId] = useState<string | null>(route)
  const isFresh = createdId === null
  const [step, setStep] = useState<1 | 2>(1)
  const [routeId, setRouteId] = useState(route ?? '')
  const [displayName, setDisplayName] = useState(initial?.displayName ?? '')
  const [baseURL, setBaseURL] = useState(initial?.baseURL ?? '')
  const [protocol, setProtocol] = useState<WireProtocol>(initial?.protocol ?? 'openai-completions')
  const [ctxWindow, setCtxWindow] = useState<number | undefined>(initial?.defaultContextWindow)
  const [maxTokens, setMaxTokens] = useState<number | undefined>(initial?.defaultMaxTokens)
  const [models, setModels] = useState<CatalogModelEntry[]>(() =>
    (initial?.models ?? []).map(
      (entry) => entryFromWire(entry as unknown as Record<string, unknown>),
    ),
  )
  const [keyValue, setKeyValue] = useState('')
  // 已存密钥的查看态:null = 还没拉到;非空后可直接在输入框里编辑。
  const [storedKeyValue, setStoredKeyValue] = useState<string | null>(null)
  const [keyRevealed, setKeyRevealed] = useState(false)
  // 输入框获得焦点即进入编辑:不再需要单独的铅笔按钮。
  const [keyEditing, setKeyEditing] = useState(false)
  const [keyBusy, setKeyBusy] = useState(false)
  const [keyCopied, setKeyCopied] = useState(false)
  const [keyJustSaved, setKeyJustSaved] = useState(false)
  const [keyClearOpen, setKeyClearOpen] = useState(false)
  // 清除后本地立即按未配置展示,不等父级重新拉取凭据状态。
  const [keyRemoved, setKeyRemoved] = useState(false)
  const [headers, setHeaders] = useState<HeaderRow[]>(() =>
    Object.entries(initial?.headers ?? {}).map(([name, value]) => ({ name, value })),
  )
  const [inlineThink, setInlineThink] = useState(initial?.inlineThinkTags ?? false)
  const [replayReasoning, setReplayReasoning] = useState(initial?.replayReasoning === true)
  const [errors, setErrors] = useState<FormErrors>({})
  /** 新增时:路由 ID 失焦过 = 允许建网关。 */
  const [routeIdTouched, setRouteIdTouched] = useState(route !== null)
  const [closing, setClosing] = useState(false)
  /**
   * 密钥引用名跟随「第一次创建时的路由 id」而不是当前 id:改名只迁移
   * providers 的键,不改凭据存储的引用名,否则用户已配好的密钥会被孤儿化。
   */
  const [keyRoot, setKeyRoot] = useState<string | null>(route)
  const keyInputRef = useRef<HTMLInputElement | null>(null)
  const keyCommitRef = useRef<Promise<boolean> | null>(null)
  const keyCopyTimerRef = useRef<number | null>(null)
  const keySavedTimerRef = useRef<number | null>(null)
  const timerRef = useRef<number | null>(null)
  /** 最近一次已落盘/已在途的 payload 指纹,用来跳过「没变化」的写入。 */
  const writtenRef = useRef<string | null>(null)
  const inFlightRef = useRef<Promise<boolean> | null>(null)
  /** 改名在途:暂停字段 autosave,避免旧 id 的迟到写入把旧键重新建出来。 */
  const renamingRef = useRef(false)
  // autosave 对象每次渲染都是新的;解构出身份稳定的回调再进依赖数组。
  const { write, rename, flush, has } = autosave

  const effectiveKeyRef =
    initial?.apiKeyEnv ?? (keyRoot ? deriveKeyRef(keyRoot) : '')
  const credentialForRef = credentials[effectiveKeyRef]
  const keyFromEnv = credentialForRef?.source === 'environment'
  // 明文还没拉到:此间不允许进入编辑,避免把加载中的旧值当成空值覆盖。
  const keyLoading = storedKeyValue === null && effectiveKeyRef !== ''
  const keyStored =
    !keyRemoved &&
    (credentialForRef?.configured === true || (storedKeyValue ?? '').trim().length > 0)
  // 输入中的新密钥也算有值:未保存前不弹缺少密钥提示。
  const keyHasValue = keyStored || keyValue.trim().length > 0
  const keyDirty = keyEditing && keyValue.trim() !== (storedKeyValue ?? '').trim()
  const keyActionValue = keyEditing ? keyValue : (storedKeyValue ?? '')
  const keyCanCopy = keyActionValue.trim().length > 0
  const keyCanClear = keyStored && !keyFromEnv && effectiveKeyRef !== ''
  // 非编辑态主动省略中段;输入框只在获得焦点后才展开完整值。
  const keyDisplayValue = keyEditing
    ? keyValue
    : keyActionValue.trim() === ''
      ? ''
      : keyRevealed
        ? keyPreview(keyActionValue)
        : KEY_MASK

  /* ---- 表单 → payload(纯派生) ---- */

  const payload = useMemo<Payload | null>(() => {
    const id = (createdId ?? routeId).trim()
    const url = baseURL.trim()
    if (!id) return null
    if (!BASE_URL_PATTERN.test(url)) return null
    const profile: Record<string, unknown> = {
      baseURL: url,
      displayName: displayName.trim() || undefined,
      apiKeyEnv: effectiveKeyRef || undefined,
      protocol,
      models: models.map((entry) => entryToWire(entry)),
    }
    if (ctxWindow && ctxWindow > 0) profile.defaultContextWindow = ctxWindow
    if (maxTokens && maxTokens > 0) profile.defaultMaxTokens = maxTokens
    const headerEntries = headers
      .map((row) => [row.name.trim(), row.value] as const)
      .filter(([name]) => name !== '')
    if (headerEntries.length > 0) profile.headers = Object.fromEntries(headerEntries)
    // 关闭时省略该字段(等同后端默认 false),开启时显式写入;关闭一次即回写清除。
    if (inlineThink) profile.inlineThinkTags = true
    if (replayReasoning) profile.replayReasoning = true
    // 缓存档没有表单控件,但必须原样带回:否则改一次模型列表就把手写的
    // longCache / supportsPromptCacheKey 冲掉。
    if (initial?.longCache === true) profile.longCache = true
    if (initial?.supportsPromptCacheKey === false) profile.supportsPromptCacheKey = false
    return { id, profile, modelsRaw: JSON.stringify(profile.models) }
  }, [
    createdId,
    routeId,
    baseURL,
    displayName,
    effectiveKeyRef,
    protocol,
    models,
    ctxWindow,
    maxTokens,
    headers,
    inlineThink,
    replayReasoning,
    initial?.longCache,
    initial?.supportsPromptCacheKey,
  ])

  const fingerprint = payload ? `${payload.id}\u0000${JSON.stringify(payload.profile)}` : null

  /** payload 之外还缺什么:决定是「静默不写」还是「写了但报错」。 */
  const blocking = useMemo(() => {
    const next: FormErrors = {}
    const id = routeId.trim()
    const current = createdId ?? ''
    if (!id) next.routeId = t('routeIdRequired')
    else if (id !== current && has(id)) next.routeId = t('llm.error.routeIdExists', { id })
    const url = baseURL.trim()
    if (!url) next.baseURL = t('baseURLRequired')
    else if (!BASE_URL_PATTERN.test(url)) next.baseURL = t('llm.error.baseURLFormat')
    const headersErr = headerErrorOf(headers)
    if (headersErr) next.headers = headersErr
    if (ctxWindow !== undefined && (!Number.isFinite(ctxWindow) || ctxWindow <= 0)) {
      next.ctx = t('llm.error.numberPositive')
    }
    if (maxTokens !== undefined && (!Number.isFinite(maxTokens) || maxTokens <= 0)) {
      next.maxTokens = t('llm.error.numberPositive')
    }
    const modelsErr = modelsErrorOf(models)
    if (modelsErr) next.models = modelsErr
    return next
  }, [routeId, createdId, baseURL, headers, ctxWindow, maxTokens, models, has])

  const hasBlocking = Object.keys(blocking).length > 0

  useEffect(() => {
    setErrors((prev) => {
      const next: FormErrors = { ...prev }
      let changed = false
      for (const key of ['routeId', 'baseURL', 'headers', 'ctx', 'maxTokens', 'models'] as const) {
        if (next[key] !== blocking[key]) {
          next[key] = blocking[key]
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [blocking])

  /* ---- 自动落盘 ---- */

  const push = useCallback(
    async (target: Payload): Promise<boolean> => {
      const ok = await write(target.id, target.profile)
      if (ok) {
        setCreatedId((prev) => (prev === null ? target.id : prev))
        // 密钥引用名锚定第一次创建时的 id:后续改名不搬凭据。
        setKeyRoot((prev) => prev ?? target.id)
      }
      return ok
    },
    [write],
  )

  /**
   * 唯一的字段写入触发点:payload 指纹变了就 debounce 写一次。
   * 新增在路由 ID 失焦前不写(不建半成品网关);改名在途时先暂停,
   * 避免用旧 id 的迟到写入把旧键重新建出来。
   */
  useEffect(() => {
    if (renamingRef.current) return
    if (!payload || !fingerprint) return
    if (hasBlocking) return
    if (isFresh && !routeIdTouched) return
    if (fingerprint === writtenRef.current) return
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    const target = payload
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      if (renamingRef.current) return
      writtenRef.current = fingerprint
      inFlightRef.current = push(target).then((ok) => {
        if (!ok) writtenRef.current = null
        return ok
      })
    }, AUTOSAVE_DEBOUNCE_MS)
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [payload, fingerprint, hasBlocking, isFresh, routeIdTouched, push])

  /** 落盘字段改动(跳过 debounce);路由 id 的迁移不在这里。 */
  const flushProfile = useCallback(async (): Promise<boolean> => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const pending = inFlightRef.current
    if (pending) {
      const ok = await pending
      inFlightRef.current = null
      const still = inFlightRef.current
      if (still) await still
      return ok
    }
    if (!payload || !fingerprint || hasBlocking) return true
    if (fingerprint === writtenRef.current) return true
    writtenRef.current = fingerprint
    const done = push(payload)
    inFlightRef.current = done
    const ok = await done
    inFlightRef.current = null
    if (!ok) writtenRef.current = null
    return ok
  }, [payload, fingerprint, hasBlocking, push])

  /**
   * 改名:先等在途字段写入落定,再让 autosave 用同一个 PUT 迁移旧键 → 新键。
   * 不合法(重名/URL/模型等)时不写,错误由表单就地展示。
   */
  const renameNow = useCallback(async (): Promise<boolean> => {
    const from = createdId
    const to = routeId.trim()
    if (!from || !to || to === from) return flushProfile()
    if (hasBlocking) return true
    renamingRef.current = true
    try {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      const pending = inFlightRef.current
      if (pending) await pending
      inFlightRef.current = null
      await flush()
      if (!payload) return false
      const ok = await rename(from, to, payload.profile)
      if (ok) {
        setCreatedId(to)
        writtenRef.current = `${to}\u0000${JSON.stringify(payload.profile)}`
      }
      return ok
    } finally {
      renamingRef.current = false
    }
  }, [createdId, routeId, hasBlocking, flushProfile, flush, payload, rename])

  /** 立刻落盘(跳过 debounce),用于失焦与关窗;有改名意图时先迁移键。 */
  const flushNow = useCallback(async (): Promise<boolean> => {
    if (createdId && routeId.trim() !== createdId) return renameNow()
    return flushProfile()
  }, [createdId, routeId, renameNow, flushProfile])

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      if (keyCopyTimerRef.current !== null) window.clearTimeout(keyCopyTimerRef.current)
      if (keySavedTimerRef.current !== null) window.clearTimeout(keySavedTimerRef.current)
    }
  }, [])

  /* ---- 密钥:输入框直接编辑,回车/保存按钮提交(不参与 debounce) ---- */

  const commitKey = useCallback((): Promise<boolean> => {
    const running = keyCommitRef.current
    if (running) return running
    const task = (async (): Promise<boolean> => {
      if (keyFromEnv) return true
      const value = keyValue.trim()
      // 留空或没有改动:退出编辑,保留原密钥。
      if (!value || value === (storedKeyValue ?? '').trim()) {
        setKeyEditing(false)
        setKeyValue('')
        keyInputRef.current?.blur()
        return true
      }
      if (!effectiveKeyRef) {
        notify('err', t('llm.field.keyRefMissing'))
        return false
      }
      setKeyBusy(true)
      try {
        await api.setCredential(effectiveKeyRef, value)
        setStoredKeyValue(value)
        setKeyValue('')
        setKeyEditing(false)
        setKeyRemoved(false)
        setKeyJustSaved(true)
        keyInputRef.current?.blur()
        if (keySavedTimerRef.current !== null) window.clearTimeout(keySavedTimerRef.current)
        keySavedTimerRef.current = window.setTimeout(() => {
          keySavedTimerRef.current = null
          setKeyJustSaved(false)
        }, 2200)
        notify('ok', t('keySaved'))
        onChanged()
        return true
      } catch (err) {
        notify('err', err instanceof Error ? err.message : String(err))
        return false
      } finally {
        setKeyBusy(false)
      }
    })()
    keyCommitRef.current = task
    void task.finally(() => {
      if (keyCommitRef.current === task) keyCommitRef.current = null
    })
    return task
  }, [keyFromEnv, keyValue, storedKeyValue, effectiveKeyRef, notify, onChanged])

  /** 进入编辑态:输入框从已存值改起;第一次点进来全选,粘贴即替换。 */
  const startKeyEdit = useCallback(() => {
    if (keyFromEnv || keyLoading) return
    setKeyJustSaved(false)
    if (keyEditing) return
    setKeyValue(storedKeyValue ?? '')
    setKeyEditing(true)
  }, [keyFromEnv, keyLoading, keyEditing, storedKeyValue])

  /** Esc/取消:丢弃草稿,回到已存值。 */
  const cancelKeyEdit = useCallback(() => {
    setKeyEditing(false)
    setKeyValue('')
    setKeyJustSaved(false)
    keyInputRef.current?.blur()
  }, [])

  const copyKey = useCallback(async () => {
    const value = (keyEditing ? keyValue : (storedKeyValue ?? '')).trim()
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
      setKeyCopied(true)
      if (keyCopyTimerRef.current !== null) window.clearTimeout(keyCopyTimerRef.current)
      keyCopyTimerRef.current = window.setTimeout(() => {
        keyCopyTimerRef.current = null
        setKeyCopied(false)
      }, 1600)
    } catch {
      notify('err', t('copyFailed'))
    }
  }, [keyEditing, keyValue, storedKeyValue, notify])

  const clearKey = useCallback(async () => {
    if (!effectiveKeyRef || keyFromEnv) return
    setKeyBusy(true)
    try {
      await api.unsetCredential(effectiveKeyRef)
      setStoredKeyValue('')
      setKeyValue('')
      setKeyEditing(false)
      setKeyRevealed(false)
      setKeyJustSaved(false)
      setKeyRemoved(true)
      setKeyClearOpen(false)
      notify('ok', t('keyRemoved'))
      onChanged()
    } catch (err) {
      notify('err', err instanceof Error ? err.message : String(err))
    } finally {
      setKeyBusy(false)
    }
  }, [effectiveKeyRef, keyFromEnv, notify, onChanged])

  /** 打开弹窗时拉取已存明文供直接查看;失败则按空值展示。 */
  useEffect(() => {
    if (!effectiveKeyRef || storedKeyValue !== null) return
    let alive = true
    void api
      .getCredentialValue(effectiveKeyRef)
      .then((value) => {
        if (alive) setStoredKeyValue(value)
      })
      .catch(() => {
        if (alive) setStoredKeyValue('')
      })
    return () => {
      alive = false
    }
  }, [effectiveKeyRef, storedKeyValue])

  /** 进入编辑态后展开完整密钥并全选:直接粘贴就是整把替换。 */
  useEffect(() => {
    if (!keyEditing) return
    keyInputRef.current?.select()
  }, [keyEditing])

  /* ---- 关窗:先 flush,失败不关 ---- */

  const requestClose = useCallback(async () => {
    if (closing) return
    setClosing(true)
    if (keyEditing) {
      const keyOk = await commitKey()
      if (!keyOk) {
        setClosing(false)
        return
      }
    }
    const dirtyId = createdId !== null && routeId.trim() !== createdId
    const dirty =
      dirtyId || (payload !== null && fingerprint !== null && fingerprint !== writtenRef.current)
    const ok = await flushNow()
    if (!ok) {
      setClosing(false)
      return
    }
    if (dirty && hasBlocking) {
      notify('err', t('llm.autosave.dropped'))
    }
    onClose()
  }, [closing, keyEditing, commitKey, createdId, routeId, payload, fingerprint, hasBlocking, flushNow, notify, onClose])

  /* ---- 键盘:Esc 关窗(preventDefault 阻断设置弹窗同关) ---- */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 确认清除的弹层自己处理 Esc,这里不能再把整窗关掉。
      if (keyClearOpen) return
      // 第一次 Esc 只退出密钥编辑,第二次才关窗。
      if (keyEditing) {
        event.preventDefault()
        event.stopPropagation()
        cancelKeyEdit()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      void requestClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [requestClose, keyClearOpen, keyEditing, cancelKeyEdit])

  const discoverParams = useCallback(
    () => ({
      baseURL: baseURL.trim(),
      apiKey: keyValue.trim() || undefined,
      apiKeyEnv: keyValue.trim() ? undefined : effectiveKeyRef || undefined,
      protocol,
      headers: Object.fromEntries(
        headers.map((row) => [row.name.trim(), row.value]).filter(([name]) => name !== ''),
      ),
    }),
    [baseURL, keyValue, effectiveKeyRef, protocol, headers],
  )

  const stepItems: { id: 1 | 2; label: string }[] = [
    { id: 1, label: t('llm.step.gateway') },
    { id: 2, label: t('llm.step.key') },
  ]

  const goStep = (next: 1 | 2) => {
    void flushNow()
    setStep(next)
  }

  const keyStatusText = keyFromEnv
    ? t('keyViewFromEnv')
    : keyJustSaved
      ? t('keySaved')
      : keyEditing
        ? t('keyEditingHint')
        : ''

  return (
    <div className={styles.overlay}>
      {/* 遮罩单击不关窗(与设置弹窗一致:弹层里点空白太容易误触),双击才退出。 */}
      <div className={styles.backdrop} onDoubleClick={() => void requestClose()} aria-hidden="true" />
      <div
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-label={isFresh ? t('llm.modal.new') : t('llm.modal.edit')}
      >
        <header className={styles.head}>
          <h3>{isFresh ? t('llm.modal.new') : t('llm.modal.edit')}</h3>
          <button
            type="button"
            className={styles.close}
            onClick={() => void requestClose()}
            aria-label={t('close')}
          >
            ✕
          </button>
        </header>

        {isFresh && (
          <nav className={styles.steps} aria-label={t('llm.modal.new')}>
            {stepItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`${styles.stepItem}${step === item.id ? ` ${styles.stepActive}` : ''}${
                  step > item.id ? ` ${styles.stepDone}` : ''
                }`}
                onClick={() => goStep(item.id)}
              >
                <span className={styles.stepIndex}>{step > item.id ? '✓' : item.id}</span>
                {item.label}
              </button>
            ))}
          </nav>
        )}

        <div className={styles.body}>
          {/* 步骤 1(新增):网关信息;编辑/已建时常驻 */}
          {(isFresh ? step === 1 : true) && (
            <section className={styles.section}>
              {!isFresh && <h4 className={styles.sectionTitle}>{t('llm.section.basic')}</h4>}
              <div className={styles.gridTwo}>
                <Field
                  label={t('routeIdLabel')}
                  hint={t(isFresh && !createdId ? 'llm.field.routeIdHint' : 'llm.field.routeIdRenameHint')}
                  error={errors.routeId}
                >
                  <TextInput
                    mono
                    placeholder={t('routeIdPlaceholder')}
                    value={routeId}
                    onChange={setRouteId}
                    onCommit={() => {
                      setRouteIdTouched(true)
                      void flushNow()
                    }}
                  />
                </Field>
                <Field label={t('displayNameLabel')} hint={t('llm.field.displayNameHint')}>
                  <TextInput value={displayName} onChange={setDisplayName} onCommit={() => void flushNow()} />
                </Field>
              </div>
              <Field label={t('baseURLLabel')} hint={t('llm.field.baseURLHint')} error={errors.baseURL}>
                <TextInput
                  mono
                  placeholder={
                    protocol === 'gemini-generate-content'
                      ? 'https://generativelanguage.googleapis.com/v1beta'
                      : 'https://gateway.example.com/v1'
                  }
                  value={baseURL}
                  onChange={setBaseURL}
                  onCommit={() => void flushNow()}
                />
              </Field>
              <Field label={t('protocolLabel')} hint={t('protocolHint')}>
                <ChipRadio
                  value={protocol}
                  ariaLabel={t('protocolLabel')}
                  options={WIRE_PROTOCOLS.map(({ id, label, hintKey }) => ({
                    id,
                    label,
                    hint: t(hintKey),
                  }))}
                  onChange={setProtocol}
                />
              </Field>
              <Field
                label={t('llm.field.headersLabel')}
                hint={t('llm.field.headersHint')}
                error={errors.headers}
              >
                <div className={styles.headerRows}>
                  {headers.map((row, index) => (
                    <div key={index} className={styles.headerRow}>
                      <TextInput
                        mono
                        placeholder={t('llm.field.headerNamePlaceholder')}
                        value={row.name}
                        onChange={(name) =>
                          setHeaders((rows) =>
                            rows.map((entry, i) => (i === index ? { ...entry, name } : entry)),
                          )
                        }
                        onCommit={() => void flushNow()}
                      />
                      <TextInput
                        mono
                        placeholder={t('llm.field.headerValuePlaceholder')}
                        value={row.value}
                        onChange={(value) =>
                          setHeaders((rows) =>
                            rows.map((entry, i) => (i === index ? { ...entry, value } : entry)),
                          )
                        }
                        onCommit={() => void flushNow()}
                      />
                      <button
                        type="button"
                        className={styles.headerRemove}
                        title={t('llm.field.headersRemove')}
                        aria-label={`${t('llm.field.headersRemove')} ${row.name || index + 1}`}
                        onClick={() => {
                          setHeaders((rows) => rows.filter((_, i) => i !== index))
                          void flushNow()
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className={styles.headerAdd}
                    onClick={() => setHeaders((rows) => [...rows, { name: '', value: '' }])}
                  >
                    + {t('llm.field.headersAdd')}
                  </button>
                </div>
              </Field>
              <Field
                label={t('llm.field.replayReasoningLabel')}
                hint={t('llm.field.replayReasoningHint')}
              >
                <ChipRadio
                  value={replayReasoning ? 'on' : 'off'}
                  ariaLabel={t('llm.field.replayReasoningLabel')}
                  options={[
                    { id: 'off', label: t('llm.field.replayReasoningOff') },
                    { id: 'on', label: t('llm.field.replayReasoningOn') },
                  ]}
                  onChange={(value) => setReplayReasoning(value === 'on')}
                />
              </Field>
              <Field label={t('llm.field.inlineThinkLabel')} hint={t('llm.field.inlineThinkHint')}>
                <ChipRadio
                  value={inlineThink ? 'on' : 'off'}
                  ariaLabel={t('llm.field.inlineThinkLabel')}
                  options={[
                    { id: 'off', label: t('llm.field.inlineThinkOff') },
                    { id: 'on', label: t('llm.field.inlineThinkOn') },
                  ]}
                  onChange={(value) => setInlineThink(value === 'on')}
                />
              </Field>
              <div className={styles.gridTwo}>
                <Field label={t('defaultContextWindowLabel')} error={errors.ctx}>
                  <NumberInput
                    mono
                    value={ctxWindow}
                    onChange={setCtxWindow}
                    onCommit={() => void flushNow()}
                    placeholder="262144"
                  />
                </Field>
                <Field
                  label={t('llm.field.maxTokensLabel')}
                  hint={t('llm.field.maxTokensHint')}
                  error={errors.maxTokens}
                >
                  <NumberInput
                    mono
                    value={maxTokens}
                    onChange={setMaxTokens}
                    onCommit={() => void flushNow()}
                    placeholder="8192"
                  />
                </Field>
              </div>
              {isFresh && step === 1 && (
                <div className={styles.footRow}>
                  <Button onClick={() => goStep(2)} disabled={hasBlocking}>
                    {t('llm.modal.next')}
                  </Button>
                </div>
              )}
            </section>
          )}

          {/* 步骤 2(新增):密钥 + 模型;编辑/已建时常驻 */}
          {(!isFresh || step === 2) && (
            <>
              <section className={styles.section}>
                <h4 className={styles.sectionTitle}>{t('llm.section.key')}</h4>
                <div className={styles.keyValueWrap}>
                  <Field label={t('llm.field.keyValueLabel')} hint={t('llm.field.keyValueHint')}>
                    <div className={styles.keyViewRow}>
                      <input
                        ref={keyInputRef}
                        className={`${formStyles.input} ${formStyles.mono} ${styles.keyInput}`}
                        type={keyRevealed ? 'text' : 'password'}
                        autoComplete="off"
                        spellCheck={false}
                        readOnly={keyFromEnv || keyBusy || keyLoading || !keyEditing}
                        aria-label={t('llm.field.keyValueLabel')}
                        placeholder={keyLoading ? t('keyLoading') : t('apiKeyPlaceholder')}
                        value={keyDisplayValue}
                        onFocus={startKeyEdit}
                        onBlur={() => {
                          // 没改动就离开:收起编辑态,回到省略预览。
                          if (!keyEditing || keyDirty) return
                          setKeyEditing(false)
                          setKeyValue('')
                        }}
                        onClick={() => {
                          if (keyFromEnv || keyLoading || keyEditing) return
                          startKeyEdit()
                        }}
                        onChange={(event) => {
                          if (keyFromEnv || keyLoading) return
                          if (!keyEditing) setKeyEditing(true)
                          setKeyJustSaved(false)
                          setKeyValue(event.target.value)
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            void commitKey()
                          }
                        }}
                      />
                      <div className={styles.keyActions}>
                        <button
                          type="button"
                          className={styles.keyViewBtn}
                          title={keyRevealed ? t('keyViewHide') : t('keyViewReveal')}
                          aria-label={keyRevealed ? t('keyViewHide') : t('keyViewReveal')}
                          aria-pressed={keyRevealed}
                          disabled={!keyCanCopy}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => setKeyRevealed((prev) => !prev)}
                        >
                          {keyRevealed ? <IconEyeOff size={14} /> : <IconEye size={14} />}
                        </button>
                        <button
                          type="button"
                          className={styles.keyViewBtn}
                          title={keyCopied ? t('copied') : t('keyViewCopy')}
                          aria-label={keyCopied ? t('copied') : t('keyViewCopy')}
                          disabled={!keyCanCopy}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => void copyKey()}
                        >
                          {keyCopied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                        </button>
                        {keyCanClear && (
                          <button
                            type="button"
                            className={styles.keyViewBtn}
                            title={t('removeKey')}
                            aria-label={t('removeKey')}
                            disabled={keyBusy}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => {
                              cancelKeyEdit()
                              setKeyClearOpen(true)
                            }}
                          >
                            <IconTrash size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  </Field>
                  <div className={styles.keyMeta}>
                    {keyStored && <Badge tone="ok">{t('apiKeySet')}</Badge>}
                    {keyStatusText && <span className={styles.keyMetaText}>{keyStatusText}</span>}
                    {keyDirty && (
                      <div
                        className={styles.keyMetaActions}
                        onMouseDown={(event) => event.preventDefault()}
                      >
                        <button type="button" className={styles.keyTextBtn} onClick={cancelKeyEdit}>
                          {t('cancel')}
                        </button>
                        <Button
                          small
                          variant="primary"
                          disabled={!keyValue.trim() || keyBusy}
                          onClick={() => void commitKey()}
                        >
                          {keyBusy ? t('llm.autosave.saving') : t('saveKey')}
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
                {!keyHasValue && effectiveKeyRef && (
                  keyRemoved || (credentialForRef && !credentialForRef.configured) ? (
                    <div className={styles.keyWarn}>
                      <Badge tone="err">{t('apiKeyMissing')}</Badge>
                      <span className={styles.keyWarnText}>{t('llm.credential.missingHint')}</span>
                      <Button
                        small
                        onClick={() => {
                          startKeyEdit()
                          keyInputRef.current?.focus()
                        }}
                      >
                        {t('llm.credential.setCta')}
                      </Button>
                    </div>
                  ) : (
                    <p className={styles.keyUnknown}>{t('llm.field.keyUnknownHint')}</p>
                  )
                )}
              </section>

              <section className={styles.section}>
                <h4 className={styles.sectionTitle}>{t('modelsSectionTitle')}</h4>
                <p className={styles.sectionHint}>{t('modelsSectionHint')}</p>
                <ModelRowsEditor
                  models={models}
                  onChange={setModels}
                  defaultContextWindow={ctxWindow}
                  discoverParams={discoverParams}
                  onCommit={() => void flushNow()}
                />
                {errors.models && (
                  <p className={styles.modelsError} role="alert">
                    {errors.models}
                  </p>
                )}
              </section>
              {isFresh && step === 2 && (
                <div className={styles.footRow}>
                  <Button onClick={() => goStep(1)}>{t('llm.modal.back')}</Button>
                </div>
              )}
            </>
          )}
        </div>

        <footer className={styles.foot}>
          <AutosaveStatus autosave={autosave} align="left" />
          <div className={styles.footActions}>
            <Button disabled={closing} onClick={() => void requestClose()}>
              {closing ? t('llm.autosave.saving') : t('llm.modal.done')}
            </Button>
          </div>
        </footer>
      </div>
      <ConfirmDialog
        open={keyClearOpen}
        title={t('keyClearTitle')}
        desc={t('keyClearDesc', { ref: effectiveKeyRef })}
        confirmLabel={t('removeKey')}
        danger
        onConfirm={() => void clearKey()}
        onCancel={() => setKeyClearOpen(false)}
      />
    </div>
  )
}
