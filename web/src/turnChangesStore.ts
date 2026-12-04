/**
 * 「本轮改动」的内存态:审查面板的一个**不依赖 git** 的来源。
 *
 * # 为什么单独一个 store,而不是挂在 review tab 上
 *
 * 侧面板 tab 会整体持久化到 localStorage(见 sidePaneStore:标签集合跨刷新
 * 保留)。本轮改动的 diff 帧动辄几十 KB,塞进 tab 等于把会话日志的一大截
 * 复制进用户偏好存储 —— 存不必要、还会在下次启动时加载一堆过期内容。
 * 所以它只在内存里,刷新即失(卡片本身会重新从 transcript 算出,下次点
 * 又会写进来)。
 *
 * # 与 git 来源的关系
 *
 * 两者是**并存的来源**,不是替代关系:
 * - 「未暂存/已暂存/分支」来自 git,覆盖项目的全量改动;
 * - 「本轮」来自对话,只覆盖最近一次点开的那个 turn,且**不要求项目是
 *   git 仓库** —— 没有 git 时它是唯一能看到 diff 的地方。
 *
 * 数据来自 fold 层的 TurnProducedFile(工具参数算出的行级 diff),与 git
 * 无关,所以非 git 目录同样有内容。新会话优先读取后端按轮次记录的**净
 * 变更**(见 turn-changes.ts);旧会话没有记录时回退到工具推导。
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { TurnProducedFile } from './fold'
import { ApiError, getTurnChanges, type TurnChangeRecord } from './api'

/** 一次「查看本轮」的快照。 */
export interface TurnChangesSnapshot {
  /** 轮次号(面板标题里用来标明"第几轮")。 */
  turn: number
  files: readonly TurnProducedFile[]
  /** 打开时要定位/展开的文件(点文件行进来时写入)。 */
  focusPath?: string
  /** 记录时刻:既用于陈旧提示,也作为重复点击同一文件的定位序号。 */
  at: number
  /** 一次新的“打开本轮”请求;面板消费后置回 false。 */
  open?: boolean
}

/** scope 键 → 最近一次查看的本轮改动。 */
let byScope: Record<string, TurnChangesSnapshot | null> = {}
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** 写入某个 scope 的本轮改动(点卡片时调用)。 */
export function setTurnChanges(scope: string, snapshot: TurnChangesSnapshot | null): void {
  if (snapshot === null) {
    if (!(scope in byScope)) return
    const next = { ...byScope }
    delete next[scope]
    byScope = next
    emit()
    return
  }
  byScope = { ...byScope, [scope]: snapshot }
  emit()
}

/** 面板已经处理完一次打开请求;保留数据,只清掉一次性标记。 */
export function acknowledgeTurnChanges(scope: string): void {
  const current = byScope[scope]
  if (!current?.open) return
  byScope = { ...byScope, [scope]: { ...current, open: false } }
  emit()
}

/** 某个 scope 的本轮改动(没有则 null)。 */
export function peekTurnChanges(scope: string): TurnChangesSnapshot | null {
  return byScope[scope] ?? null
}

/** hook 形式:面板组件订阅用。 */
export function useTurnChanges(scope: string): TurnChangesSnapshot | null {
  return useSyncExternalStore(
    subscribe,
    () => byScope[scope] ?? null,
    () => null,
  )
}

/* ---- 后端记录缓存:卡片摘要与审查面板共用 ------------------------------ */

const recordCache = new Map<string, TurnChangeRecord | null>()
const recordRequests = new Map<string, Promise<TurnChangeRecord | null>>()

function recordKey(sessionId: string, turn: number): string {
  return `${sessionId}\u0000${turn}`
}

/** 同步读取已加载记录;undefined = 尚未请求。 */
export function peekTurnChangeRecord(
  sessionId: string | null,
  turn: number | undefined,
): TurnChangeRecord | null | undefined {
  if (!sessionId || turn === undefined) return undefined
  return recordCache.get(recordKey(sessionId, turn))
}

/** 请求一轮的净变更记录;404/旧会话返回 null,后续仍可重试。 */
export function loadTurnChangeRecord(
  sessionId: string,
  turn: number,
): Promise<TurnChangeRecord | null> {
  const key = recordKey(sessionId, turn)
  const cached = recordCache.get(key)
  if (cached !== undefined) return Promise.resolve(cached)
  const pending = recordRequests.get(key)
  if (pending) return pending
  const request = getTurnChanges(sessionId, turn)
    .then((record) => {
      recordCache.set(key, record)
      return record
    })
    .catch((error: unknown) => {
      // 旧会话没有记录:缓存“缺失”,避免每张历史卡片重复请求。
      if (error instanceof ApiError && error.status === 404) recordCache.set(key, null)
      return null
    })
    .finally(() => {
      recordRequests.delete(key)
    })
  recordRequests.set(key, request)
  return request
}

/** 卡片订阅:先给同步缓存,再按需拉取一次。 */
export function useTurnChangeRecord(
  sessionId: string | null,
  turn: number | undefined,
): TurnChangeRecord | null {
  const key = sessionId && turn !== undefined ? recordKey(sessionId, turn) : ''
  const [record, setRecord] = useState<TurnChangeRecord | null>(() => {
    if (!sessionId || turn === undefined) return null
    return recordCache.get(recordKey(sessionId, turn)) ?? null
  })
  useEffect(() => {
    if (!sessionId || turn === undefined) {
      setRecord(null)
      return
    }
    const cached = recordCache.get(recordKey(sessionId, turn))
    if (cached !== undefined) {
      setRecord(cached)
      return
    }
    let alive = true
    void loadTurnChangeRecord(sessionId, turn).then((next) => {
      if (alive) setRecord(next)
    })
    return () => {
      alive = false
    }
    // key 已包含 session/turn;避免把对象引用作为重新请求条件。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return record
}

/** 回退会物理删除后续轮次;同名轮次的新记录不能被旧分支缓存冒充。 */
export function invalidateTurnChangeRecords(sessionId: string): void {
  const prefix = `${sessionId}\u0000`
  for (const key of [...recordCache.keys()]) {
    if (key.startsWith(prefix)) recordCache.delete(key)
  }
  for (const key of [...recordRequests.keys()]) {
    if (key.startsWith(prefix)) recordRequests.delete(key)
  }
}

/** 测试/切会话清理:丢弃所有记录与在途请求。 */
export function clearTurnChangeRecords(): void {
  recordCache.clear()
  recordRequests.clear()
}
