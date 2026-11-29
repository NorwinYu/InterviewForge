import type { ChatMessage, ChatRequest, ChatResult, ModelPort, ToolCall } from '../kernel/types'
import { makeToolNameMap } from './tool-names'
import { fetchWithRetry } from './retry'

function toAnthropic(messages: ChatMessage[], toWire: (n: string) => string = (n) => n) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n')
  const rest: any[] = []
  for (const m of messages) {
    if (m.role === 'system') continue
    if (m.role === 'tool') {
      rest.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content }] })
      continue
    }
    if (m.role === 'assistant' && m.toolCalls?.length) {
      rest.push({
        role: 'assistant',
        content: [
          // Thinking blocks are not replayed: a fabricated signature is rejected by the real
          // API, and we do not carry the original signature through ChatResult.
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...m.toolCalls.map((t) => ({ type: 'tool_use', id: t.id, name: toWire(t.name), input: t.args ?? {} })),
        ],
      })
      continue
    }
    rest.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })
  }
  return { system, messages: rest }
}

export class AnthropicProvider implements ModelPort {
  id: string
  protocol = 'anthropic'
  constructor(
    readonly providerId: string,
    private opts: { baseUrl: string; apiKey: string },
  ) {
    this.id = providerId
  }

  available() {
    return Boolean(this.opts.apiKey)
  }

  async stream(
    req: ChatRequest,
    handlers: { onText?: (d: string) => void; onReasoning?: (d: string) => void },
    signal?: AbortSignal,
  ): Promise<ChatResult> {
    const names = makeToolNameMap((req.tools ?? []).map((t) => t.name))
    const { system, messages } = toAnthropic(req.messages, names.toWire)
    const body: Record<string, unknown> = {
      model: req.model ?? 'claude-sonnet-4-5',
      max_tokens: req.maxTokens ?? 1600,
      temperature: req.temperature ?? 0.4,
      system,
      messages,
      stream: true,
    }
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({ name: names.toWire(t.name), description: t.description, input_schema: t.parameters }))
    }
    // Anthropic reasoning effort: 'none' | 'low' | 'high' | 'max' (no 'medium').
    const effort = req.meta.reasoningEffort
    const anthropicEffort = effort === 'off'
      ? 'none'
      : effort === 'max'
        ? 'max'
        : effort === 'low'
          ? 'low'
          : effort === 'high'
            ? 'high'
            : undefined
    if (effort === 'off') body.thinking = { type: 'disabled' }
    else if (anthropicEffort) body.reasoning = { effort: anthropicEffort }
    const res = await fetchWithRetry(`${this.opts.baseUrl.replace(/\/$/, '')}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.opts.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal,
    }, { providerId: this.providerId })
    if (!res.ok || !res.body) throw new Error(`anthropic HTTP ${res.status}: ${(await res.text()).slice(0, 400)}`)
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let text = ''
    let reasoning = ''
    let sawStop = false
    let stopReason = 'end_turn'
    const usage: { input: number; output: number; cacheHit?: number; cacheMiss?: number } = { input: 0, output: 0 }
    const tools: { id: string; name: string; json: string }[] = []
    const handleLine = (line: string) => {
      if (!line.startsWith('data:')) return
      const raw = line.slice(5).trim()
      if (!raw) return
      let ev: any
      try {
        ev = JSON.parse(raw)
      } catch {
        return
      }
      if (ev.type === 'error') {
        throw new Error(`anthropic stream error: ${JSON.stringify(ev.error ?? ev).slice(0, 300)}`)
      }
      if (ev.type === 'message_start') {
        usage.input = ev.message?.usage?.input_tokens ?? 0
        const read = Number(ev.message?.usage?.cache_read_input_tokens ?? 0)
        if (read > 0) usage.cacheHit = read
      }
      if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
        tools.push({ id: ev.content_block.id, name: names.fromWire(ev.content_block.name), json: '' })
      }
      if (ev.type === 'content_block_delta') {
        if (ev.delta?.type === 'text_delta') {
          text += ev.delta.text
          handlers.onText?.(ev.delta.text)
        }
        if (ev.delta?.type === 'thinking_delta') {
          reasoning += ev.delta.thinking ?? ''
          handlers.onReasoning?.(ev.delta.thinking)
        }
        if (ev.delta?.type === 'input_json_delta' && tools.length) tools[tools.length - 1].json += ev.delta.partial_json
      }
      if (ev.type === 'message_delta') {
        usage.output = ev.usage?.output_tokens ?? usage.output
        if (ev.delta?.stop_reason) stopReason = ev.delta.stop_reason
      }
      if (ev.type === 'message_stop') sawStop = true
    }
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) handleLine(line)
    }
    buffer += decoder.decode()
    if (buffer.trim()) handleLine(buffer)
    // Without message_stop the response may be half a JSON answer; do not pass it off as complete.
    if (!sawStop) {
      throw Object.assign(new Error(`provider ${this.providerId} stream ended without message_stop (truncated response)`), { code: 'provider_truncated', retryable: true })
    }
    const toolCalls: ToolCall[] = tools.map((t) => {
      let args: Record<string, unknown> = {}
      try {
        args = t.json ? JSON.parse(t.json) : {}
      } catch {
        args = {}
      }
      return { id: t.id, name: t.name, args }
    })
    for (const call of toolCalls) call.name = names.fromWire(call.name)
    if (!usage.input) usage.input = Math.round(req.messages.reduce((a, b) => a + b.content.length, 0) / 3)
    if (!usage.output) usage.output = Math.round(text.length / 3)
    return {
      text,
      reasoning: reasoning || undefined,
      toolCalls,
      usage,
      engine: this.providerId,
      model: req.model ?? 'unknown',
      protocol: 'anthropic.messages',
      finishReason: toolCalls.length ? 'tool_calls' : stopReason === 'max_tokens' ? 'length' : 'stop',
    }
  }
}
