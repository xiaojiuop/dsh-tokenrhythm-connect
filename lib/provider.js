/**
 * The TokenRhythm provider adapter — a direct OpenAI-compatible client.
 *
 * Deliberately dependency-free: the harness calls an adapter by duck typing
 * (`providerInfo`, `listModels`, `resolveModel`, `prepareCall`, `stream`), and
 * the pi-ai carrier package lives inside the Desktop archive where a linked
 * profile plugin cannot resolve it. Speaking the wire protocol directly here is
 * both smaller and the only shape that resolves from a plugin directory.
 *
 * The platform is a plain Chat Completions endpoint, so the whole job is:
 * translate the harness message vocabulary into OpenAI messages, open one SSE
 * stream, and translate the deltas back into harness chunks. Tool calls and
 * reasoning deltas are the two places where a careless translation loses
 * information, so both are handled explicitly.
 *
 * @module dsh-tokenrhythm-connect/provider
 */
import { API_BASE } from './upstream.js'

/** The route id this adapter registers. */
export const PROVIDER_ID = 'tokenrhythm'

/** User-Agent for every platform request. */
export const USER_AGENT = 'dsh-tokenrhythm-connect/0.1.0'

/** How long one whole stream may idle before it is abandoned. */
const STREAM_IDLE_TIMEOUT_MS = 300_000

/** The harness chunk vocabulary, produced here and consumed by `ctx.llm`. */
const chunk = {
  blockStart: (index, blockType) => ({ type: 'block-start', index, blockType }),
  textDelta: (index, text) => ({ type: 'text-delta', index, text }),
  reasoningDelta: (index, text) => ({ type: 'reasoning-delta', index, text }),
  toolCallDelta: (index, id, name, argumentsDelta) => ({
    type: 'tool-call-delta',
    index,
    id,
    ...name === undefined ? {} : { name },
    argumentsDelta,
  }),
  blockEnd: (index, block) => ({ type: 'block-end', index, block }),
  usage: usage => ({ type: 'usage', usage }),
  finish: (reason, replayState) => ({
    type: 'finish',
    reason,
    ...replayState === undefined ? {} : { replayState },
  }),
}

/**
 * One assistant message's content, as the platform accepts it.
 *
 * `images` carries the request projections the caller already resolved through
 * the attachment service, keyed by attachment id: this module never touches
 * stored bytes itself, because only that service knows how to produce the
 * deterministic request version a route declared.
 */
function contentParts(blocks, images) {
  const parts = []
  for (const block of blocks) {
    if (block.type === 'text') {
      parts.push({ type: 'text', text: block.text })
    } else if (block.type === 'image') {
      if (block.offloaded === true) {
        // An offloaded occurrence is represented by text by contract: the
        // durable decision said this route must not send its bytes.
        parts.push({ type: 'text', text: `[图片 ${block.attachment.attachmentId} 已按预算卸载]` })
        continue
      }
      const resolved = images?.get(block.attachment.attachmentId)
      if (resolved === undefined) {
        // A route that cannot obtain the projection must say so rather than
        // silently dropping the image: the model would otherwise answer a
        // question about a picture it never saw.
        parts.push({ type: 'text', text: `[图片 ${block.attachment.attachmentId} 无法读取]` })
        continue
      }
      parts.push({
        type: 'image_url',
        image_url: { url: `data:${resolved.mediaType};base64,${resolved.base64}` },
      })
    }
  }
  if (parts.length === 1 && parts[0].type === 'text') return parts[0].text
  // A content array with no visual part is not what the platform expects for a
  // plain text turn, and some gateways reject it outright.
  if (parts.every(part => part.type === 'text')) return parts.map(part => part.text).join('')
  return parts
}

/**
 * Project one harness message onto the OpenAI message it becomes.
 *
 * The harness vocabulary is richer than OpenAI's, and only three mappings are
 * interesting: a tool result becomes a `tool` message keyed by call id, a tool
 * call block becomes the assistant's `tool_calls` entry with stringified
 * arguments, and a reasoning block is dropped — the platform has no field to
 * send historical thinking in, and inventing one would be rejected.
 */
function toWireMessage(message, images) {
  if (message.role === 'system') {
    return { role: 'system', content: blocksToText(message.content) }
  }
  if (message.role === 'developer') {
    // Developer messages carry tool add/remove bookkeeping, which Chat
    // Completions has no field for; their text still matters.
    const text = blocksToText(message.content)
    return text === '' ? undefined : { role: 'system', content: text }
  }
  if (message.role === 'user') {
    return { role: 'user', content: contentParts(message.content, images) }
  }
  if (message.role === 'assistant') {
    const text = blocksToText(message.content)
    const toolCalls = message.content
      .filter(block => block.type === 'tool-call')
      .map(block => ({
        id: block.id,
        type: 'function',
        function: { name: block.name, arguments: block.arguments },
      }))
    if (toolCalls.length === 0) {
      return text === '' ? undefined : { role: 'assistant', content: text }
    }
    return {
      role: 'assistant',
      ...text === '' ? { content: null } : { content: text },
      tool_calls: toolCalls,
    }
  }
  if (message.role === 'tool') {
    return {
      role: 'tool',
      tool_call_id: message.toolCallId,
      content: blocksToText(message.content) || '(no output)',
    }
  }
  return undefined
}

/** Join the text blocks of one message. */
function blocksToText(blocks) {
  const parts = []
  for (const block of blocks) {
    if (block.type === 'text') parts.push(block.text)
    else if (block.type === 'reasoning') parts.push(block.text)
  }
  return parts.join('')
}

/** Split an SSE byte stream into `data:` payload lines. */
async function* sseEvents(response, signal) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      if (signal?.aborted === true) throw new DOMException('aborted', 'AbortError')
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary = buffer.indexOf('\n\n')
      while (boundary >= 0) {
        const raw = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        for (const line of raw.split('\n')) {
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (payload !== '') yield payload
        }
        boundary = buffer.indexOf('\n\n')
      }
    }
  } finally {
    reader.cancel().catch(() => {})
  }
}

/**
 * The adapter.
 *
 * `profiles` is a live getter: the catalog can refresh between two calls, and a
 * cached model list would keep offering a model the platform dropped.
 */
export class TokenRhythmAdapter {
  /**
   * @param {object} options
   * @param {TokenRhythmCatalog} options.catalog The live catalog.
   * @param {() => string} options.resolveApiKey Current platform API key.
   * @param {() => object|undefined} [options.resolveAttachments] Attachment service lookup.
   * @param {string} [options.displayName] Provider label.
   */
  constructor(options) {
    this.catalog = options.catalog
    this.resolveApiKey = options.resolveApiKey
    this.resolveAttachments = options.resolveAttachments
    this.displayName = options.displayName ?? '基元律动'
  }

  /**
   * Resolve the request bytes of every image one request carries.
   *
   * The attachment service owns the route-specific transform, so this asks it
   * for the same target the harness advertises and keeps the result as base64.
   * A failure to read one image is not fatal: `contentParts` degrades that
   * occurrence to descriptive text the model can see.
   */
  async requestImages(messages, signal) {
    const attachments = this.resolveAttachments?.()
    if (attachments === undefined) return undefined
    const wanted = []
    for (const message of messages) {
      for (const block of message.content ?? []) {
        if (block.type === 'image' && block.offloaded !== true) wanted.push(block.attachment)
      }
    }
    if (wanted.length === 0) return undefined
    const images = new Map()
    for (const ref of wanted) {
      if (images.has(ref.attachmentId)) continue
      try {
        const projected = await attachments.readImageRequest(
          ref,
          { width: ref.width, height: ref.height, maxBytes: ref.bytes },
          signal,
        )
        images.set(ref.attachmentId, {
          mediaType: projected.mediaType,
          base64: Buffer.from(projected.data).toString('base64'),
        })
      } catch {
        // Left absent on purpose: `contentParts` turns it into visible text.
      }
    }
    return images
  }

  /** Display metadata for the route. */
  providerInfo(provider) {
    return { id: provider, name: this.displayName }
  }

  /** No adapter-owned retry policy: the harness default applies. */
  providerRetryPolicy() {
    return undefined
  }

  /**
   * The models this route can serve right now.
   *
   * An empty catalog offers nothing in the picker, which is how a route with
   * nothing usable disappears without unregistering.
   */
  async listModels(provider) {
    return this.catalog.current().map(row => ({
      provider,
      id: row.id,
      name: row.name,
      ...row.supportsVision === true ? { inputModalities: ['text', 'image'] } : {},
      ...row.providerName === undefined ? {} : { description: row.providerName },
    }))
  }

  /** Everything the harness can know about one exact model. */
  async resolveModel(provider, model) {
    const row = this.catalog.current().find(entry => entry.id === model)
    if (row === undefined) return { provider, id: model, name: model }
    const efforts = (row.efforts ?? []).map(effort => ({
      id: effort,
      name: effort.toUpperCase(),
    }))
    return {
      provider,
      id: model,
      name: row.name,
      ...row.supportsVision === true ? { inputModalities: ['text', 'image'] } : {},
      context: { contextWindow: row.contextWindow },
      defaultMaxTokens: row.maxTokens,
      ...efforts.length === 0 ? {} : {
        reasoning: {
          efforts,
          // The platform's own default, mirroring what its console sends when a
          // caller names no effort. Without it, a request that names none (a
          // compaction summary is exactly such a caller) would send no
          // `reasoning_effort` and fall to whatever the gateway does.
          defaultEffort: efforts.some(effort => effort.id === 'high') ? 'high' : efforts.at(-1).id,
        },
      },
    }
  }

  /** Bind model metadata and dispatch to one generation. */
  async prepareCall(provider, model, signal) {
    const resolved = await this.resolveModel(provider, model, signal)
    return { model: resolved, stream: options => this.stream(options) }
  }

  /**
   * Stream one call.
   *
   * Emitted in block order: any reasoning blocks first (the platform streams
   * `reasoning_content` before `content`), then text, then tool calls. The
   * harness correlates deltas by index, so each block gets one stable index for
   * the whole stream.
   */
  async *stream(options) {
    const apiKey = this.resolveApiKey()
    if (apiKey === '') {
      yield chunk.finish({
        kind: 'error',
        failure: { code: 'MISSING_CREDENTIAL', message: '尚未配置基元律动 API Key' },
      })
      return
    }

    const row = this.catalog.current().find(entry => entry.id === options.model)
    const images = await this.requestImages(options.messages ?? [], options.signal)
    const wireMessages = []
    if (typeof options.system === 'string' && options.system !== '') {
      wireMessages.push({ role: 'system', content: options.system })
    }
    for (const message of options.messages ?? []) {
      const wire = toWireMessage(message, images)
      if (wire !== undefined) wireMessages.push(wire)
    }

    const body = {
      model: options.model,
      messages: wireMessages,
      stream: true,
      // The platform reports usage on a final chunk only when asked; without
      // this the harness records zero tokens for every call.
      stream_options: { include_usage: true },
      ...options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens },
      ...options.temperature === undefined ? {} : { temperature: options.temperature },
      ...Array.isArray(options.stop) && options.stop.length > 0 ? { stop: options.stop } : {},
      ...(options.tools ?? []).length === 0 ? {} : {
        tools: options.tools.map(tool => ({
          type: 'function',
          function: { name: tool.name, description: tool.description, parameters: tool.parameters },
        })),
      },
    }
    const effort = options.reasoningEffort
    if (typeof effort === 'string' && effort !== '' && effort !== 'off'
      && row?.supportsReasoning === true && (row.efforts ?? []).includes(effort)) {
      // Only a level the catalog declares is ever sent: this gateway rejects
      // an unknown effort rather than ignoring it.
      body.reasoning_effort = effort
    }

    const signal = options.signal
    let response
    try {
      response = await fetch(`${API_BASE}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          authorization: `Bearer ${apiKey}`,
          'user-agent': USER_AGENT,
        },
        body: JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(STREAM_IDLE_TIMEOUT_MS),
      })
    } catch (error) {
      yield chunk.finish({
        kind: 'error',
        failure: {
          code: error?.name === 'AbortError' ? 'ABORTED' : 'NETWORK',
          message: `无法连接基元律动：${error?.message ?? String(error)}`,
        },
      })
      return
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      let detail = text.slice(0, 300)
      try {
        const parsed = JSON.parse(text)
        detail = parsed?.error?.message ?? parsed?.message ?? detail
      } catch {
        // A non-JSON error body is reported verbatim (truncated).
      }
      const code = response.status === 401 ? 'INVALID_CREDENTIAL'
        : response.status === 402 ? 'QUOTA'
          : response.status === 429 ? 'RATE_LIMIT'
            : response.status >= 500 ? 'PROVIDER'
              : 'INVALID_REQUEST'
      yield chunk.finish({
        kind: 'error',
        failure: { code, message: `基元律动返回 HTTP ${response.status}：${detail}`, status: response.status },
      })
      return
    }

    // Block bookkeeping. The platform interleaves a reasoning stream, a text
    // stream, and indexed tool calls, so each gets its own harness block index
    // allocated on first sight and kept for the whole response.
    let nextIndex = 0
    let reasoningIndex
    let textIndex
    const toolBlocks = new Map()
    const toolOrder = []
    let reasoningText = ''
    let textOut = ''
    let usage
    let finishReason

    try {
      for await (const payload of sseEvents(response, signal)) {
        if (payload === '[DONE]') break
        let event
        try {
          event = JSON.parse(payload)
        } catch {
          continue
        }
        if (event?.usage !== undefined && event.usage !== null) {
          const prompt = Number(event.usage.prompt_tokens) || 0
          const completion = Number(event.usage.completion_tokens) || 0
          const cached = Number(event.usage.prompt_tokens_details?.cached_tokens) || 0
          usage = {
            // DSH counts uncached input separately from cache reads; the
            // platform's `prompt_tokens` already includes the cached part, so
            // it is subtracted out rather than double-counted.
            inputTokens: Math.max(0, prompt - cached),
            outputTokens: completion,
            totalTokens: Number(event.usage.total_tokens) || prompt + completion,
            ...cached > 0 ? { cacheReadTokens: cached } : {},
            ...Number(event.usage.completion_tokens_details?.reasoning_tokens) > 0
              ? { reasoningTokens: Number(event.usage.completion_tokens_details.reasoning_tokens) }
              : {},
          }
        }
        const choice = event?.choices?.[0]
        if (choice === undefined) continue
        const delta = choice.delta ?? {}

        const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : undefined
        if (reasoning !== undefined && reasoning !== '') {
          if (reasoningIndex === undefined) {
            reasoningIndex = nextIndex++
            yield chunk.blockStart(reasoningIndex, 'reasoning')
          }
          reasoningText += reasoning
          yield chunk.reasoningDelta(reasoningIndex, reasoning)
        }

        const text = typeof delta.content === 'string' ? delta.content : undefined
        if (text !== undefined && text !== '') {
          if (textIndex === undefined) {
            textIndex = nextIndex++
            yield chunk.blockStart(textIndex, 'text')
          }
          if (reasoningIndex !== undefined) {
            yield chunk.blockEnd(reasoningIndex, { type: 'reasoning', text: reasoningText })
            reasoningIndex = undefined
          }
          textOut += text
          yield chunk.textDelta(textIndex, text)
        }

        for (const call of delta.tool_calls ?? []) {
          const key = typeof call.index === 'number' ? call.index : toolOrder.length
          let entry = toolBlocks.get(key)
          if (entry === undefined) {
            if (reasoningIndex !== undefined) {
              yield chunk.blockEnd(reasoningIndex, { type: 'reasoning', text: reasoningText })
              reasoningIndex = undefined
            }
            if (textIndex !== undefined) {
              yield chunk.blockEnd(textIndex, { type: 'text', text: textOut })
              textIndex = undefined
            }
            entry = {
              index: nextIndex++,
              id: typeof call.id === 'string' && call.id !== '' ? call.id : `call_${key}`,
              name: call.function?.name,
              arguments: '',
            }
            toolBlocks.set(key, entry)
            toolOrder.push(entry)
            yield chunk.blockStart(entry.index, 'tool-call')
          }
          if (typeof call.id === 'string' && call.id !== '' && entry.id.startsWith('call_')) entry.id = call.id
          if (typeof call.function?.name === 'string' && call.function.name !== '' && entry.name === undefined) {
            entry.name = call.function.name
          }
          const fragment = typeof call.function?.arguments === 'string' ? call.function.arguments : ''
          entry.arguments += fragment
          yield chunk.toolCallDelta(entry.index, entry.id, entry.name, fragment)
        }

        if (typeof choice.finish_reason === 'string' && choice.finish_reason !== '') {
          finishReason = choice.finish_reason
        }
      }
    } catch (error) {
      if (reasoningIndex !== undefined) yield chunk.blockEnd(reasoningIndex, { type: 'reasoning', text: reasoningText })
      if (textIndex !== undefined) yield chunk.blockEnd(textIndex, { type: 'text', text: textOut })
      yield chunk.finish({
        kind: error?.name === 'AbortError' ? 'aborted' : 'error',
        failure: {
          code: error?.name === 'AbortError' ? 'ABORTED' : 'STREAM',
          message: `基元律动流中断：${error?.message ?? String(error)}`,
        },
      })
      return
    }

    if (reasoningIndex !== undefined) yield chunk.blockEnd(reasoningIndex, { type: 'reasoning', text: reasoningText })
    if (textIndex !== undefined) yield chunk.blockEnd(textIndex, { type: 'text', text: textOut })
    for (const entry of toolOrder) {
      yield chunk.blockEnd(entry.index, {
        type: 'tool-call',
        id: entry.id,
        name: entry.name ?? '',
        arguments: entry.arguments,
      })
    }
    if (usage !== undefined) yield chunk.usage(usage)

    const reason = toolOrder.length > 0
      ? { kind: 'tool-calls' }
      : finishReason === 'length' ? { kind: 'max-tokens' }
        : { kind: 'stop' }
    yield chunk.finish(reason)
  }
}
