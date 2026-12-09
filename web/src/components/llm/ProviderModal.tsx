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

const KEY_MASK = '••••••••••••'

/**
 * 密钥行:名称可空，引用名按行派生(第 1 行沿用旧引用，后续 `_2`、`_3`…)。
 * 名称不影响引用名，所以改名/留空都不会丢凭据。
 *
 * 明文不再下发给前端:行里只保存用户正在输入的草稿;「是否已配置」看凭据台账。
 */
interface KeyRow {
  /** UI 行标识；不落盘。 */
  id: number
  /** 凭据引用名；空串 = 还没拿到网关 id(新增流程第一步)。 */
  ref: string
  name: string
  /** 编辑中的草稿；非编辑态为空。 */
  value: string
  editing: boolean
  revealed: boolean
  busy: boolean
  copied: boolean
  savedJustNow: boolean
  /** 用户主动清空过：本地按未配置展示。 */
  removed: boolean
  /** 来自已存配置（而非用户新添加）：空值行也要保留槽位，避免自动保存抹掉旧引用。 */
  fromProfile: boolean
}

let NEXT_KEY_ROW_ID = 1

/** 取一个当前列表里没用过的引用名：第 1 把是 base，之后 `base_2`、`base_3`… */
function nextKeyRef(base: string, used: Iterable<string>): string {
  const taken = new Set(used)
  if (!taken.has(base)) return base
  for (let n = 2; ; n += 1) {
    const candidate = `${base}_${n}`
    if (!taken.has(candidate)) return candidate
  }
}

function newKeyRow(ref: string, name = '', fromProfile = false): KeyRow {
  return {
    id: NEXT_KEY_ROW_ID++,
    ref,
    name,
    value: '',
    editing: false,
    revealed: false,
    busy: false,
    copied: false,
    savedJustNow: false,
    removed: false,
    fromProfile,
  }
}

function initialKeyRows(initial: OpenAiProfile | null, base: string): KeyRow[] {
  const rows: KeyRow[] = []
  const used = new Set<string>()
  const push = (name: string | undefined, requestedRef: string | undefined) => {
    const ref = requestedRef && !used.has(requestedRef) ? requestedRef : nextKeyRef(base, used)
    used.add(ref)
    rows.push(newKeyRow(ref, name ?? '', true))
  }
  for (const entry of initial?.keys ?? []) {
    push(entry.name, entry.apiKeyEnv?.trim() || undefined)
  }
  if (rows.length === 0 && initial?.apiKeyEnv) push(undefined, initial.apiKeyEnv)
  if (rows.length === 0) rows.push(newKeyRow(base))
  return rows
}

function rowHasValue(row: KeyRow, credential: CredentialInfo | undefined): boolean {
  return (
    !row.removed &&
    (row.value.trim().length > 0 || credential?.configured === true)
  )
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
  const [keyRows, setKeyRows] = useState<KeyRow[]>(() =>
    initialKeyRows(initial, route ? deriveKeyRef(route) : ''),
  )
  /** 待确认的移除目标:清空值(保留行)或删行(连带凭据)共用同一确认框。 */
  const [keyClearTarget, setKeyClearTarget] = useState<{
    rowId: number
    removeRow: boolean
  } | null>(null)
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
  const keyRowsRef = useRef<KeyRow[]>(keyRows)
  keyRowsRef.current = keyRows
  /** 每行输入框/计时器:行被删除后对应条目也随之清掉。 */
  const keyInputRefs = useRef(new Map<number, HTMLInputElement | null>())
  const keyRowTimersRef = useRef(new Map<number, { copy?: number; saved?: number }>())

  /** 改一行的局部状态;行已被删则忽略(迟到响应不能复活空行)。 */
  const patchKeyRow = useCallback((id: number, patch: Partial<KeyRow>) => {
    setKeyRows((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)))
  }, [])
  const timerRef = useRef<number | null>(null)
  /** 最近一次已落盘/已在途的 payload 指纹,用来跳过「没变化」的写入。 */
  const writtenRef = useRef<string | null>(null)
  const inFlightRef = useRef<Promise<boolean> | null>(null)
  /** 改名在途:暂停字段 autosave,避免旧 id 的迟到写入把旧键重新建出来。 */
  const renamingRef = useRef(false)
  // autosave 对象每次渲染都是新的;解构出身份稳定的回调再进依赖数组。
  const { write, rename, flush, has } = autosave

  /**
   * 密钥引用名锚点:已建网关的路由 id,或首次创建时拿到的 id(改名不搬凭据)。
   * 新增流程第二步时还没建网关,此时行 ref 为空,建好后再补。
   */
  const keyAnchorId = keyRoot ?? createdId
  const baseKeyRef = keyAnchorId ? deriveKeyRef(keyAnchorId) : ''
  /** 兼容旧读法的主 key 引用。 */
  const firstKeyRef = keyRows[0]?.ref ?? ''
  // 「所有 key 都没有值」:任一行有已存/草稿/凭据即算配好。
  const anyKeyHasValue = keyRows.some((row) =>
    rowHasValue(row, row.ref ? credentials[row.ref] : undefined),
  )
  const allKeysMissing = !anyKeyHasValue

  /** 没有 ref 的新行(新增流程未建网关前)在拿到锚点后按顺序补上。 */
  useEffect(() => {
    if (!baseKeyRef) return
    setKeyRows((rows) => {
      if (!rows.some((row) => row.ref === '')) return rows
      const used = new Set(rows.map((row) => row.ref).filter(Boolean))
      return rows.map((row) => {
        if (row.ref !== '') return row
        const ref = nextKeyRef(baseKeyRef, used)
        used.add(ref)
        return { ...row, ref }
      })
    })
  }, [baseKeyRef])

  /* ---- 表单 → payload(纯派生) ---- */

  const payload = useMemo<Payload | null>(() => {
    const id = (createdId ?? routeId).trim()
    const url = baseURL.trim()
    if (!id) return null
    if (!BASE_URL_PATTERN.test(url)) return null
    const profile: Record<string, unknown> = {
      baseURL: url,
      displayName: displayName.trim() || undefined,
      protocol,
      models: models.map((entry) => entryToWire(entry)),
    }
    // 空行(无名称也无值)不写进 payload;但已存配置里的引用即使没值也保留槽位,
    // 否则打开弹窗就会被自动保存把这些旧引用抹掉。
    const keyEntries = keyRows
      .filter(
        (row) =>
          row.fromProfile ||
          row.name.trim() !== '' ||
          rowHasValue(row, row.ref ? credentials[row.ref] : undefined),
      )
      .map((row) => ({
        ...(row.name.trim() ? { name: row.name.trim() } : {}),
        ...(row.ref ? { apiKeyEnv: row.ref } : {}),
      }))
      .filter((entry) => entry.apiKeyEnv !== undefined)
    if (keyEntries.length > 0) {
      // 单把且无名称的旧配置保持原样:不主动把 keys 回写进设置,避免光打开弹窗就
      // bump 一次 revision。多把、带名称、或原本就有 keys 时必须写。
      if (
        keyEntries.length > 1 ||
        (initial?.keys?.length ?? 0) > 0 ||
        keyEntries.some((entry) => entry.name !== undefined)
      ) {
        profile.keys = keyEntries
      }
    }
    // 旧读法继续可用。
    const firstRef = keyEntries[0]?.apiKeyEnv
    profile.apiKeyEnv = firstRef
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
    keyRows,
    credentials,
    protocol,
    models,
    ctxWindow,
    maxTokens,
    headers,
    inlineThink,
    replayReasoning,
    initial?.longCache,
    initial?.supportsPromptCacheKey,
    initial?.keys,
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
      for (const timers of keyRowTimersRef.current.values()) {
        if (timers.copy !== undefined) window.clearTimeout(timers.copy)
        if (timers.saved !== undefined) window.clearTimeout(timers.saved)
      }
      keyRowTimersRef.current.clear()
    }
  }, [])

  /* ---- 密钥行:每行独立编辑,回车提交(不参与 debounce) ---- */

  /** 每行的提交在途守卫:同一行连点回车不重复写。 */
  const keyCommitRefs = useRef(new Map<number, Promise<boolean>>())

  const commitKey = useCallback(
    (rowId: number): Promise<boolean> => {
      const running = keyCommitRefs.current.get(rowId)
      if (running) return running
      const task = (async (): Promise<boolean> => {
        const row = keyRowsRef.current.find((entry) => entry.id === rowId)
        if (!row) return true
        const credential = row.ref ? credentials[row.ref] : undefined
        // 环境变量来源只读:这里不写也不删。
        if (credential?.source === 'environment') return true
        const value = row.value.trim()
        // 没有草稿(= 没改动):退出编辑,保留原密钥(清除走独立的移除按钮)。
        if (!value) {
          patchKeyRow(rowId, { editing: false, value: '' })
          keyInputRefs.current.get(rowId)?.blur()
          return true
        }
        if (!row.ref) {
          notify('err', t('llm.field.keyRefMissing'))
          return false
        }
        patchKeyRow(rowId, { busy: true })
        try {
          await api.setCredential(row.ref, value)
          // 明文只留在服务端;本地回到「已设置」状态。
          patchKeyRow(rowId, {
            value: '',
            editing: false,
            removed: false,
            savedJustNow: true,
            busy: false,
          })
          keyInputRefs.current.get(rowId)?.blur()
          const timers = keyRowTimersRef.current.get(rowId) ?? {}
          if (timers.saved !== undefined) window.clearTimeout(timers.saved)
          timers.saved = window.setTimeout(() => {
            patchKeyRow(rowId, { savedJustNow: false })
          }, 2200)
          keyRowTimersRef.current.set(rowId, timers)
          notify('ok', t('keySaved'))
          onChanged()
          return true
        } catch (err) {
          patchKeyRow(rowId, { busy: false })
          notify('err', err instanceof Error ? err.message : String(err))
          return false
        }
      })()
      keyCommitRefs.current.set(rowId, task)
      void task.finally(() => {
        if (keyCommitRefs.current.get(rowId) === task) keyCommitRefs.current.delete(rowId)
      })
      return task
    },
    [credentials, notify, onChanged, patchKeyRow],
  )

  /** 提交所有正在编辑的行(关窗/切换步骤前)。 */
  const commitEditingKeys = useCallback(async (): Promise<boolean> => {
    const editing = keyRowsRef.current.filter((row) => row.editing)
    let ok = true
    for (const row of editing) {
      if (!(await commitKey(row.id))) ok = false
    }
    return ok
  }, [commitKey])

  /** 进入编辑态:输入框从空开始,输入即整把替换(明文永远不下发)。 */
  const startKeyEdit = useCallback(
    (row: KeyRow) => {
      const credential = row.ref ? credentials[row.ref] : undefined
      if (credential?.source === 'environment') return
      if (row.editing) return
      patchKeyRow(row.id, {
        editing: true,
        value: '',
        savedJustNow: false,
      })
    },
    [credentials, patchKeyRow],
  )

  /** Esc/取消:丢弃草稿,回到已存值。 */
  const cancelKeyEdit = useCallback(
    (rowId: number) => {
      keyRowsRef.current.find((row) => row.id === rowId)?.editing &&
        patchKeyRow(rowId, { editing: false, value: '', savedJustNow: false })
      keyInputRefs.current.get(rowId)?.blur()
    },
    [patchKeyRow],
  )

  const copyKey = useCallback(
    async (row: KeyRow) => {
      // 只能复制正在编辑的草稿;已存明文永远不下发。
      const value = (row.editing ? row.value : '').trim()
      if (!value) return
      try {
        await navigator.clipboard.writeText(value)
        patchKeyRow(row.id, { copied: true })
        const timers = keyRowTimersRef.current.get(row.id) ?? {}
        if (timers.copy !== undefined) window.clearTimeout(timers.copy)
        timers.copy = window.setTimeout(() => {
          patchKeyRow(row.id, { copied: false })
        }, 1600)
        keyRowTimersRef.current.set(row.id, timers)
      } catch {
        notify('err', t('copyFailed'))
      }
    },
    [notify, patchKeyRow],
  )

  /** 删除一行:只剩一行时保留空行,不把编辑器清空。 */
  const removeKeyRow = useCallback(
    (rowId: number) => {
      setKeyRows((rows) => {
        const rest = rows.filter((row) => row.id !== rowId)
        if (rest.length > 0) return rest
        const used = new Set(rest.map((row) => row.ref).filter(Boolean))
        return [newKeyRow(nextKeyRef(baseKeyRef, used))]
      })
      keyCommitRefs.current.delete(rowId)
      keyInputRefs.current.delete(rowId)
      keyRowTimersRef.current.delete(rowId)
    },
    [baseKeyRef],
  )

  /** 行内「移除」与「删除行」共用确认:只有真配过值的行才需要确认/删凭据。 */
  const confirmKeyClear = useCallback(async () => {
    const target = keyClearTarget
    if (!target) return
    setKeyClearTarget(null)
    const row = keyRowsRef.current.find((entry) => entry.id === target.rowId)
    if (!row) return
    const credential = row.ref ? credentials[row.ref] : undefined
    const fromEnv = credential?.source === 'environment'
    // 明文不再下发:凭据台账说「已配置」就是有值。
    const hadValue = !fromEnv && credential?.configured === true
    if (hadValue && row.ref) {
      patchKeyRow(row.id, { busy: true })
      try {
        await api.unsetCredential(row.ref)
        notify('ok', t('keyRemoved'))
        onChanged()
      } catch (err) {
        patchKeyRow(row.id, { busy: false })
        notify('err', err instanceof Error ? err.message : String(err))
        return
      }
    }
    if (target.removeRow) {
      removeKeyRow(row.id)
    } else {
      patchKeyRow(row.id, {
        value: '',
        editing: false,
        revealed: false,
        savedJustNow: false,
        removed: true,
        busy: false,
      })
    }
  }, [keyClearTarget, credentials, patchKeyRow, notify, onChanged, removeKeyRow])

  /** 新增一行:引用名按已有行推导(`base_2`、`base_3`…)。 */
  const addKeyRow = useCallback(() => {
    setKeyRows((rows) => {
      const used = new Set(rows.map((row) => row.ref).filter(Boolean))
      return [...rows, newKeyRow(nextKeyRef(baseKeyRef, used))]
    })
  }, [baseKeyRef])

  /** 进入编辑态后展开完整草稿并全选:直接粘贴就是整把替换。 */
  useEffect(() => {
    for (const row of keyRows) {
      if (!row.editing) continue
      keyInputRefs.current.get(row.id)?.select()
    }
  }, [keyRows])

  /* ---- 关窗:先 flush,失败不关 ---- */

  const requestClose = useCallback(async () => {
    if (closing) return
    setClosing(true)
    const keyOk = await commitEditingKeys()
    if (!keyOk) {
      setClosing(false)
      return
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
  }, [closing, commitEditingKeys, createdId, routeId, payload, fingerprint, hasBlocking, flushNow, notify, onClose])

  /* ---- 键盘:Esc 关窗(preventDefault 阻断设置弹窗同关) ---- */

  const editingKeyRow = keyRows.find((row) => row.editing)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 确认移除的弹层自己处理 Esc,这里不能再把整窗关掉。
      if (keyClearTarget) return
      // 第一次 Esc 只退出密钥编辑,第二次才关窗。
      if (editingKeyRow) {
        event.preventDefault()
        event.stopPropagation()
        cancelKeyEdit(editingKeyRow.id)
        return
      }
      event.preventDefault()
      event.stopPropagation()
      void requestClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [requestClose, keyClearTarget, editingKeyRow, cancelKeyEdit])

  const discoverParams = useCallback(
    () => ({
      baseURL: baseURL.trim(),
      // 旧字段继续带:只传单把的调用方(老构建的前端)仍能工作。
      apiKey: keyRows[0]?.editing ? keyRows[0].value.trim() || undefined : undefined,
      apiKeyEnv: firstKeyRef || undefined,
      protocol,
      headers: Object.fromEntries(
        headers.map((row) => [row.name.trim(), row.value]).filter(([name]) => name !== ''),
      ),
      // 逐行去探测:未保存的草稿明文优先,没有草稿就用引用名。
      keys: keyRows.map((row) => ({
        apiKey: row.value.trim() || undefined,
        apiKeyEnv: row.value.trim() ? undefined : row.ref || undefined,
      })),
    }),
    [baseURL, keyRows, firstKeyRef, protocol, headers],
  )

  const stepItems: { id: 1 | 2; label: string }[] = [
    { id: 1, label: t('llm.step.gateway') },
    { id: 2, label: t('llm.step.key') },
  ]

  const goStep = (next: 1 | 2) => {
    void commitEditingKeys()
    void flushNow()
    setStep(next)
  }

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
                <p className={styles.sectionHint}>{t('llm.field.keysHint')}</p>
                <div className={styles.keyRows}>
                  {keyRows.map((row) => {
                    const credential = row.ref ? credentials[row.ref] : undefined
                    const fromEnv = credential?.source === 'environment'
                    // 明文不再下发:凭据台账说「已配置」就足够展示;输入框只承载新值。
                    const stored = !row.removed && credential?.configured === true
                    const dirty = row.editing && row.value.trim() !== ''
                    const canCopy = dirty
                    const canClear = stored && !fromEnv
                    // 非编辑态只显示掩码;明文只存在于服务端凭据链里。
                    const display = row.editing ? row.value : stored ? KEY_MASK : ''
                    const status = fromEnv
                      ? t('keyViewFromEnv')
                      : row.savedJustNow
                        ? t('keySaved')
                        : row.editing
                          ? t('keyEditingHint')
                          : ''
                    return (
                      <div key={row.id} className={styles.keyRowBlock}>
                        <div className={styles.keyNameRow}>
                          <TextInput
                            placeholder={t('llm.field.keyNamePlaceholder')}
                            value={row.name}
                            disabled={row.busy}
                            onChange={(name) => patchKeyRow(row.id, { name })}
                            onCommit={() => void flushNow()}
                          />
                          <button
                            type="button"
                            className={styles.headerRemove}
                            title={t('llm.field.keyRowRemove')}
                            disabled={row.busy}
                            aria-label={
                              row.name.trim() || row.ref
                                ? `${t('llm.field.keyRowRemove')} ${row.name.trim() || row.ref}`
                                : t('llm.field.keyRowRemove')
                            }
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => {
                              // 有值才需要确认/删凭据;空行直接消失,避免误删提示。
                              if (canClear) {
                                setKeyClearTarget({ rowId: row.id, removeRow: true })
                              } else {
                                removeKeyRow(row.id)
                              }
                            }}
                          >
                            <IconTrash size={14} />
                          </button>
                        </div>
                        <div className={styles.keyViewRow}>
                          <input
                            ref={(node) => {
                              keyInputRefs.current.set(row.id, node)
                            }}
                            className={`${formStyles.input} ${formStyles.mono} ${styles.keyInput}`}
                            type={row.revealed ? 'text' : 'password'}
                            autoComplete="off"
                            spellCheck={false}
                            readOnly={fromEnv || row.busy || !row.editing}
                            aria-label={t('llm.field.keyValueLabel')}
                            placeholder={
                              fromEnv ? t('keyViewFromEnv') : t('llm.field.keyValueEmptyPlaceholder')
                            }
                            value={display}
                            onFocus={() => startKeyEdit(row)}
                            onBlur={() => {
                              // 没改动就离开:收起编辑态,回到省略预览。
                              if (!row.editing || dirty) return
                              patchKeyRow(row.id, { editing: false, value: '' })
                            }}
                            onClick={() => {
                              if (fromEnv || row.editing) return
                              startKeyEdit(row)
                            }}
                            onChange={(event) => {
                              if (fromEnv) return
                              patchKeyRow(row.id, {
                                editing: true,
                                savedJustNow: false,
                                value: event.target.value,
                              })
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                event.preventDefault()
                                void commitKey(row.id)
                              }
                            }}
                          />
                          <div className={styles.keyActions}>
                            <button
                              type="button"
                              className={styles.keyViewBtn}
                              title={row.revealed ? t('keyViewHide') : t('keyViewReveal')}
                              aria-label={row.revealed ? t('keyViewHide') : t('keyViewReveal')}
                              aria-pressed={row.revealed}
                              disabled={!canCopy}
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => patchKeyRow(row.id, { revealed: !row.revealed })}
                            >
                              {row.revealed ? <IconEyeOff size={14} /> : <IconEye size={14} />}
                            </button>
                            <button
                              type="button"
                              className={styles.keyViewBtn}
                              title={row.copied ? t('copied') : t('keyViewCopy')}
                              aria-label={row.copied ? t('copied') : t('keyViewCopy')}
                              disabled={!canCopy}
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => void copyKey(row)}
                            >
                              {row.copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                            </button>
                            {canClear && (
                              <button
                                type="button"
                                className={styles.keyViewBtn}
                                title={t('removeKey')}
                                aria-label={t('removeKey')}
                                disabled={row.busy}
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => {
                                  cancelKeyEdit(row.id)
                                  setKeyClearTarget({ rowId: row.id, removeRow: false })
                                }}
                              >
                                <IconTrash size={14} />
                              </button>
                            )}
                          </div>
                        </div>
                        <div className={styles.keyMeta}>
                          {stored && <Badge tone="ok">{t('apiKeySet')}</Badge>}
                          {status && <span className={styles.keyMetaText}>{status}</span>}
                          {dirty && (
                            <div
                              className={styles.keyMetaActions}
                              onMouseDown={(event) => event.preventDefault()}
                            >
                              <button
                                type="button"
                                className={styles.keyTextBtn}
                                onClick={() => cancelKeyEdit(row.id)}
                              >
                                {t('cancel')}
                              </button>
                              <Button
                                small
                                variant="primary"
                                // 允许提交空值:它的语义是「清空这把凭据」。
                                disabled={!dirty || row.busy}
                                onClick={() => void commitKey(row.id)}
                              >
                                {row.busy ? t('llm.autosave.saving') : t('saveKey')}
                              </Button>
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
                <button type="button" className={styles.headerAdd} onClick={addKeyRow}>
                  + {t('llm.field.keysAdd')}
                </button>
                {allKeysMissing && keyRows.some((row) => row.ref) && (
                  <div className={styles.keyWarn}>
                    <Badge tone="err">{t('apiKeyMissing')}</Badge>
                    <span className={styles.keyWarnText}>{t('llm.credential.missingHint')}</span>
                    <Button
                      small
                      onClick={() => {
                        const first = keyRows[0]
                        if (!first) return
                        startKeyEdit(first)
                        keyInputRefs.current.get(first.id)?.focus()
                      }}
                    >
                      {t('llm.credential.setCta')}
                    </Button>
                  </div>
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
        open={keyClearTarget !== null}
        title={t('keyClearTitle')}
        desc={t('keyClearDesc', {
          ref: keyRows.find((row) => row.id === keyClearTarget?.rowId)?.ref ?? '',
        })}
        confirmLabel={t('removeKey')}
        danger
        onConfirm={() => void confirmKeyClear()}
        onCancel={() => setKeyClearTarget(null)}
      />
    </div>
  )
}
