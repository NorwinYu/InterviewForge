import type { ChatMessage, ChatRequest, ChatResult, ModelPort, ToolCall } from '../kernel/types'
import { makeToolNameMap } from './tool-names'
import { fetchWithRetry } from './retry'

interface OpenAIOpts {
  baseUrl: string
  apiKey: string
}

function toOpenAIMessages(messages: ChatMessage[], toWire: (n: string) => string = (n) => n) {
  return messages.map((m) => {
    if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content }
    if (m.role === 'assistant') {
      const reason = m.reasoning ?? ''
      if (m.toolCalls?.length) {
        return {
          role: 'assistant',
          content: m.content || null,
          ...(reason ? { reasoning_content: reason } : {}),
          tool_calls: m.toolCalls.map((t) => ({
            id: t.id,
            type: 'function',
            function: { name: toWire(t.name), arguments: JSON.stringify(t.args ?? {}) },
          })),
        }
      }
      return { role: 'assistant', ...(reason ? { reasoning_content: reason } : {}), content: m.content }
    }
    return { role: m.role, content: m.content }
  })
}

export class OpenAIProvider implements ModelPort {
  id: string
  protocol = 'openai'
  constructor(
    readonly providerId: string,
    private opts: OpenAIOpts,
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
    const body: Record<string, unknown> = {
      model: req.model ?? 'deepseek-chat',
      messages: toOpenAIMessages(req.messages, names.toWire),
      temperature: req.temperature ?? 0.4,
      max_tokens: req.maxTokens ?? 1600,
      stream: true,
      stream_options: { include_usage: true },
    }
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: names.toWire(t.name), description: t.description, parameters: t.parameters },
      }))
      // Deterministic, prefix-cache friendly: no per-turn tool_choice changes.
      body.tool_choice = 'auto'
      body.parallel_tool_calls = true
    }
    // Thinking modification (DeepSeek): effort by explicit override, else tier default.
    // Non-DeepSeek endpoints ignore these fields safely.
    const effort = req.meta.reasoningEffort
    if (effort === 'off' || (effort === 'auto' && req.tier === 'cheap')) {
      body.thinking = { type: 'disabled' }
    } else if (effort && effort !== 'auto') {
      body.reasoning_effort = effort
    } else {
      body.reasoning_effort = req.tier === 'strong' ? 'high' : 'low'
    }
    if (req.json) body.response_format = { type: 'json_object' }
    const url = `${this.opts.baseUrl.replace(/\/$/, '')}/chat/completions`
    const res = await fetchWithRetry(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.opts.apiKey}`,
      },
      body: JSON.stringify(body),
      signal,
    }, { providerId: this.providerId })
    if (!res.ok || !res.body) {
      throw new Error(`provider ${this.providerId} HTTP ${res.status}: ${(await res.text()).slice(0, 400)}`)
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let text = ''
    let reasoning = ''
    const toolAcc = new Map<number, { id: string; name: string; args: string }>()
    let usage: { input: number; output: number; cacheHit?: number; cacheMiss?: number } = { input: 0, output: 0 }
    let finishReason = 'stop'
    let sawDone = false
    let sawFinish = false
    const handleLine = (line: string) => {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data:')) return
      const data = trimmed.slice(5).trim()
      if (data === '[DONE]') {
        sawDone = true
        return
      }
      let chunk: any
      try {
        chunk = JSON.parse(data)
      } catch {
        return
      }
      if (chunk.usage) {
        usage = {
          input: chunk.usage.prompt_tokens ?? 0,
          output: chunk.usage.completion_tokens ?? 0,
          cacheHit: Number(chunk.usage.prompt_cache_hit_tokens ?? 0),
          cacheMiss: Number(chunk.usage.prompt_cache_miss_tokens ?? 0),
        }
      }
      const choice = chunk.choices?.[0]
      if (!choice) return
      if (choice.finish_reason) {
        finishReason = choice.finish_reason
        sawFinish = true
      }
      const delta = choice.delta ?? {}
      if (delta.content) {
        text += delta.content
        handlers.onText?.(delta.content)
      }
      if (delta.reasoning_content) {
        reasoning += delta.reasoning_content
        handlers.onReasoning?.(delta.reasoning_content)
      }
      for (const tc of delta.tool_calls ?? []) {
        const idx = tc.index ?? 0
        const cur = toolAcc.get(idx) ?? { id: '', name: '', args: '' }
        if (tc.id) cur.id = tc.id
        if (tc.function?.name) cur.name += tc.function.name
        if (tc.function?.arguments) cur.args += tc.function.arguments
        toolAcc.set(idx, cur)
      }
    }
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) handleLine(line)
    }
    // Flush the decoder and any trailing line without a final newline (usage often arrives there).
    buffer += decoder.decode()
    if (buffer.trim()) handleLine(buffer)
    // A connection that drops mid-stream must not pass half a JSON answer off as complete.
    if (!sawDone && !sawFinish) {
      throw Object.assign(new Error(`provider ${this.providerId} stream ended without [DONE] (truncated response)`), { code: 'provider_truncated', retryable: true })
    }
    const toolCalls: ToolCall[] = [...toolAcc.entries()]
      .filter(([, v]) => v.name)
      .map(([i, v]) => {
        let args: Record<string, unknown> = {}
        try {
          args = v.args ? JSON.parse(v.args) : {}
        } catch {
          args = {}
        }
        return { id: v.id || `call_${i}`, name: v.name, args }
      })
    for (const call of toolCalls) call.name = names.fromWire(call.name)
    if (!usage.input && !usage.output) {
      usage = {
        input: Math.round(req.messages.reduce((a, b) => a + b.content.length, 0) / 3),
        output: Math.round((text.length + reasoning.length) / 3),
      }
    }
    return {
      text,
      reasoning: reasoning || undefined,
      toolCalls,
      usage,
      engine: this.providerId,
      model: req.model ?? 'unknown',
      protocol: 'openai.chat',
      finishReason: toolCalls.length ? 'tool_calls' : finishReason,
    }
  }
}
