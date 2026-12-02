// Shared block assembler: every adapter feeds deltas here, so the UI sees one
// stable chunk vocabulary regardless of the provider protocol.
//
// Block indexes are allocated on first appearance. Plain Completions thinking
// shares one block; native reasoning and tool calls keep their item identity.
// Block-end chunks are emitted once, at finish, in index order.

import type { ContentBlock, StreamChunk } from '../core/wire.ts'

interface BlockState {
  index: number
  kind: 'text' | 'reasoning' | 'tool-call'
  text: string
  id?: string
  name?: string
  arguments: string
  replay?: { protocol: string; payload: unknown }
  incomplete?: boolean
}

export interface ToolDelta {
  id?: string
  name?: string
  arguments?: string
}

export class StreamAssembler {
  private readonly states: BlockState[] = []
  private textBlock: BlockState | null = null
  private readonly reasoningBlocks = new Map<string | undefined, BlockState>()
  private readonly toolBlocks = new Map<string, BlockState>()

  private open(kind: BlockState['kind'], id?: string, name?: string): [BlockState, StreamChunk] {
    const state: BlockState = {
      index: this.states.length,
      kind,
      text: '',
      arguments: '',
      ...(id === undefined ? {} : { id }),
      ...(name === undefined ? {} : { name }),
    }
    this.states.push(state)
    return [state, { type: 'block-start', index: state.index, block_type: kind }]
  }

  openText(): StreamChunk[] {
    if (this.textBlock) return []
    const [state, start] = this.open('text')
    this.textBlock = state
    return [start]
  }

  openReasoning(key?: string): StreamChunk[] {
    if (this.reasoningBlocks.has(key)) return []
    const [state, start] = this.open('reasoning')
    this.reasoningBlocks.set(key, state)
    return [start]
  }

  textDelta(delta: string): StreamChunk[] {
    const out = this.openText()
    this.textBlock!.text += delta
    if (delta.length > 0) {
      out.push({ type: 'text-delta', index: this.textBlock!.index, text: delta })
    }
    return out
  }

  reasoningDelta(delta: string, key?: string): StreamChunk[] {
    const out = this.openReasoning(key)
    const state = this.reasoningBlocks.get(key)!
    state.text += delta
    if (delta.length > 0) {
      out.push({ type: 'reasoning-delta', index: state.index, text: delta })
    }
    return out
  }

  /** A finalized native item can be the first (and only) event for this block. */
  setReasoningReplay(key: string, protocol: string, payload: unknown): StreamChunk[] {
    const out = this.openReasoning(key)
    this.reasoningBlocks.get(key)!.replay = { protocol, payload }
    return out
  }

  toolCallDelta(key: string, delta: ToolDelta): StreamChunk[] {
    const out: StreamChunk[] = []
    let state = this.toolBlocks.get(key)
    if (!state) {
      const [created, start] = this.open('tool-call', delta.id, delta.name)
      state = created
      this.toolBlocks.set(key, state)
      out.push(start)
    }
    if (delta.id) state.id = delta.id
    if (delta.name !== undefined) state.name = delta.name
    if (delta.arguments) state.arguments += delta.arguments
    if (delta.id || delta.name !== undefined || delta.arguments) {
      out.push({
        type: 'tool-call-delta',
        index: state.index,
        id: state.id ?? key,
        ...(delta.name === undefined ? {} : { name: delta.name }),
        arguments_delta: delta.arguments ?? '',
      })
    }
    return out
  }

  /** Attach the provider-native call item (thought signature) for replay. */
  setToolReplay(key: string, protocol: string, payload: unknown): void {
    const state = this.toolBlocks.get(key)
    if (state) state.replay = { protocol, payload }
  }

  /** Set the complete argument string when a protocol only reveals it at the end. */
  setToolArguments(key: string, argumentsText: string): void {
    const state = this.toolBlocks.get(key)
    if (!state || state.arguments.length > 0) return
    state.arguments = argumentsText
  }

  /** Mark a tool call whose arguments never completed (stream ended mid-call). */
  setToolIncomplete(key: string): void {
    const state = this.toolBlocks.get(key)
    if (state) state.incomplete = true
  }

  toolKeys(): string[] {
    return [...this.toolBlocks.keys()]
  }

  hasToolCalls(): boolean {
    return this.toolBlocks.size > 0
  }

  blocks(): ContentBlock[] {
    return this.states.map((state): ContentBlock => {
      if (state.kind === 'text') return { type: 'text', text: state.text }
      if (state.kind === 'reasoning') {
        return {
          type: 'reasoning',
          text: state.text,
          ...(state.replay ? { replay: state.replay } : {}),
        }
      }
      return {
        type: 'tool-call',
        id: state.id ?? `call_${state.index}`,
        name: state.name ?? '',
        arguments: state.arguments,
        ...(state.incomplete ? { incomplete: true } : {}),
        ...(state.replay ? { replay: state.replay } : {}),
      }
    })
  }

  finishChunks(): StreamChunk[] {
    return this.blocks().map((block, index) => ({ type: 'block-end', index, block }))
  }
}