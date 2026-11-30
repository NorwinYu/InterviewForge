import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-providers-test-'))
process.env.IFG_DATA_DIR = dir
process.env.IFG_MOCK = ''
process.env.IFG_SEED_DEMO = '0'
process.env.IFG_PORT = '0'

const { SystemStore } = await import('../store/system-store')
const { ProviderGateway, providerForService } = await import('../providers/gateway')
const { openSystemDb } = await import('../db')
const { SecretStore } = await import('../store/secrets')
const { AnthropicProvider } = await import('../providers/anthropic')

const store = new SystemStore(openSystemDb(), new SecretStore(dir))
const gateway = new ProviderGateway(store)

// The runtime seeds the mock provider on boot; do the same so routes resolve.
store.createProvider({ id: 'mock', name: 'Mock', protocol: 'mock', capabilities: ['chat', 'embedding'] })
const admin = store.createProfile({ name: '网关管理员', title: '测试', role: 'admin' })!
const member = store.createProfile({ name: '网关成员', title: '测试', role: 'member' })!

const chatRequest = (profileId: string) => ({
  agent: 'interviewer' as const,
  tier: 'fast' as const,
  messages: [{ role: 'user' as const, content: '用一句话说明本地优先的意义。' }],
  meta: { profileId, runId: 'run-test', step: 1, streamText: false },
})

test('providers: a service name maps to a provider and model, unknown names do not', () => {
  assert.deepEqual(providerForService('deepseek-flash'), { providerId: 'deepseek', model: 'deepseek-chat' })
  assert.deepEqual(providerForService('deepseek-v4-pro'), { providerId: 'deepseek', model: 'deepseek-reasoner' })
  assert.deepEqual(providerForService('claude-opus'), { providerId: 'anthropic', model: 'claude-sonnet-4-5' })
  // A mock route never overrides, and an unknown service is not silently mapped to something.
  assert.equal(providerForService('mock-fast'), null)
  assert.equal(providerForService(undefined), null)
  assert.equal(providerForService('totally-unknown'), null)
})

test('providers: a provider without a key resolves to the local mock', async () => {
  const res = await gateway.stream(chatRequest(admin.id), {})
  assert.equal(res.providerId, 'mock', 'no key configured must not hit the network')
  // The mock interviewer asks for a KB lookup on its first turn, so a step produces either
  // text or a tool call — what matters is that it stayed local and produced something.
  assert.ok(res.text.length > 0 || res.toolCalls.length > 0, 'the mock still produces a step')
  assert.equal(res.fallback, undefined, 'falling back on purpose is not an error fallback')
})

test('providers: a private provider is not used by a non-admin profile', async () => {
  const created = store.createProvider({
    id: 'scope-test',
    name: '管理员私有',
    protocol: 'deepseek',
    baseUrl: 'http://127.0.0.1:9',
    scope: 'private',
    key: 'sk-scope-test',
  })
  assert.ok(created)
  store.setRoute('chat.fast', 'scope-test', 'deepseek', 'deepseek-chat', 'cloud')
  gateway.invalidate('scope-test')

  const asMember = await gateway.stream(chatRequest(member.id), {})
  assert.equal(asMember.providerId, 'mock', 'a member must not spend the admin key')

  // The admin owns it, so the route is used — and the unreachable baseUrl is a real failure,
  // which must surface as a recorded fallback rather than a silent mock answer.
  const asAdmin = await gateway.stream(chatRequest(admin.id), {})
  assert.equal(asAdmin.providerId, 'mock')
  assert.ok(String(asAdmin.fallback ?? '').length > 0, 'a failed call records why it fell back')

  store.setRoute('chat.fast', 'mock', 'mock', 'mock-fast', 'local')
})

test('providers: probe reports a missing key instead of pretending to be healthy', async () => {
  const keyless = store.createProvider({ id: 'probe-test', name: '无 Key', protocol: 'deepseek', baseUrl: 'https://example.invalid' })
  assert.ok(keyless)
  const res = await gateway.probe('probe-test')
  assert.equal(res.ok, false)
  assert.match(String(res.error ?? ''), /key/i)

  const mock = await gateway.probe('mock')
  assert.equal(mock.ok, true)
  assert.equal(mock.engine, 'mock')

  const missing = await gateway.probe('does-not-exist')
  assert.equal(missing.ok, false)
})

test('providers: an aborted call is not retried against the mock', async () => {
  const keyed = store.createProvider({ id: 'abort-test', name: '中断测试', protocol: 'deepseek', baseUrl: 'http://127.0.0.1:9', key: 'sk-abort' })
  assert.ok(keyed)
  store.setRoute('chat.fast', 'abort-test', 'deepseek', 'deepseek-chat', 'cloud')
  gateway.invalidate('abort-test')

  const controller = new AbortController()
  controller.abort()
  // A shut-down run must surface the abort instead of quietly answering from the mock.
  await assert.rejects(
    () => gateway.stream(chatRequest(admin.id), {}, controller.signal),
    (err: any) => /abort/i.test(String(err?.message ?? err)),
    'an aborted call throws rather than falling back',
  )
  store.setRoute('chat.fast', 'mock', 'mock', 'mock-fast', 'local')
})

test('providers: the key is encrypted at rest and never returned by the list API', () => {
  const created = store.createProvider({ id: 'secret-test', name: '密钥测试', protocol: 'deepseek', baseUrl: 'https://api.example', key: 'sk-plain-value' })
  assert.ok(created)
  const row = store.getProvider('secret-test') as any
  assert.ok(row, 'provider exists')
  assert.ok(!JSON.stringify(row).includes('sk-plain-value'), 'the raw key must not appear in the row')
  assert.equal(store.providerKey('secret-test'), 'sk-plain-value', 'it decrypts for the gateway')
  assert.equal(store.providerKey('probe-test'), undefined, 'a provider without a key returns undefined')
})

test.after(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* the temp dir is disposable */
  }
})

function sseResponse(events: any[]): Response {
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n`).join('\n'), { status: 200 })
}

const anthropic = () => new AnthropicProvider('anthropic-test', { baseUrl: 'https://api.anthropic.test/', apiKey: 'sk-test' })
const anthropicReq = (extra: Record<string, unknown> = {}) => ({
  model: 'claude-sonnet-4-5',
  messages: [{ role: 'user', content: 'hi' }],
  meta: { profileId: 'p', runId: 'r', step: 1, streamText: true },
  ...extra,
}) as any

test('anthropic adapter: SSE events assemble into text, reasoning, tool calls and usage', async () => {
  const origFetch = globalThis.fetch
  let captured: any
  globalThis.fetch = (async (_url: any, init: any) => {
    captured = JSON.parse(String(init.body))
    return sseResponse([
      { type: 'message_start', message: { usage: { input_tokens: 120, cache_read_input_tokens: 40 } } },
      { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '先想一下' } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: ' world' } },
      { type: 'content_block_start', content_block: { type: 'tool_use', id: 'tu_1', name: 'kb_search' } },
      { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"query":' } },
      { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '"local first"}' } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 33 } },
      { type: 'message_stop' },
    ])
  }) as any
  try {
    const texts: string[] = []
    const thoughts: string[] = []
    const res = await anthropic().stream(
      anthropicReq({
        messages: [
          { role: 'system', content: 'be brief' },
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: 'calling', toolCalls: [{ id: 'tu_0', name: 'kb.search', args: { query: 'x' } }] },
          { role: 'tool', toolCallId: 'tu_0', content: 'result' },
        ],
        tools: [{ name: 'kb.search', description: 'search', parameters: { type: 'object' } }],
      }),
      { onText: (d) => texts.push(d), onReasoning: (d) => thoughts.push(d) },
    )
    assert.equal(res.text, 'Hello world')
    assert.deepEqual(texts, ['Hello', ' world'])
    assert.equal(res.reasoning, '先想一下')
    assert.deepEqual(thoughts, ['先想一下'])
    assert.equal(res.toolCalls.length, 1)
    assert.equal(res.toolCalls[0].name, 'kb.search', 'the wire name maps back to the namespaced tool')
    assert.deepEqual(res.toolCalls[0].args, { query: 'local first' })
    assert.equal(res.usage.input, 120)
    assert.equal(res.usage.cacheHit, 40)
    assert.equal(res.usage.output, 33)
    assert.equal(res.finishReason, 'tool_calls')
    assert.equal(captured.system, 'be brief')
    assert.equal(captured.messages[1].content[1].name, 'kb_search', 'tool names are sanitised on the wire')
    assert.equal(captured.messages[2].content[0].type, 'tool_result')
    assert.equal(captured.tools[0].name, 'kb_search')
  } finally {
    globalThis.fetch = origFetch
  }
})

test('anthropic adapter: a stream without message_stop is a retryable truncation, not an answer', async () => {
  const origFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    sseResponse([
      { type: 'message_start', message: { usage: { input_tokens: 5 } } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: 'half an ans' } },
    ])) as any
  try {
    await assert.rejects(
      () => anthropic().stream(anthropicReq(), {}),
      (err: any) => err.code === 'provider_truncated' && err.retryable === true,
    )
  } finally {
    globalThis.fetch = origFetch
  }
})

test('anthropic adapter: effort mapping, mid-stream errors and broken tool JSON', async () => {
  const origFetch = globalThis.fetch
  let captured: any
  globalThis.fetch = (async (_url: any, init: any) => {
    captured = JSON.parse(String(init.body))
    return sseResponse([
      { type: 'message_start', message: { usage: {} } },
      { type: 'content_block_start', content_block: { type: 'tool_use', id: 'tu_b', name: 'kb_search' } },
      { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{broken' } },
      { type: 'message_stop' },
    ])
  }) as any
  try {
    const off = await anthropic().stream(anthropicReq({ meta: { profileId: 'p', runId: 'r', step: 1, streamText: false, reasoningEffort: 'off' }, tools: [{ name: 'kb.search', description: 'd', parameters: {} }] }), {})
    assert.deepEqual(captured.thinking, { type: 'disabled' })
    assert.deepEqual(off.toolCalls[0].args, {}, 'unparseable tool JSON degrades to empty args, not a crash')
    assert.ok(off.usage.input > 0 && off.usage.output >= 0, 'missing usage falls back to an estimate')

    globalThis.fetch = (async (_url: any, init: any) => {
      captured = JSON.parse(String(init.body))
      return sseResponse([
        { type: 'message_start', message: { usage: { input_tokens: 9, output_tokens: 0 } } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'done' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
        { type: 'message_stop' },
      ])
    }) as any
    const high = await anthropic().stream(anthropicReq({ meta: { profileId: 'p', runId: 'r', step: 1, streamText: false, reasoningEffort: 'high' } }), {})
    assert.deepEqual(captured.reasoning, { effort: 'high' })
    assert.equal(high.finishReason, 'stop')

    globalThis.fetch = (async () =>
      sseResponse([
        { type: 'message_start', message: { usage: {} } },
        { type: 'error', error: { type: 'overloaded_error', message: 'busy' } },
      ])) as any
    await assert.rejects(() => anthropic().stream(anthropicReq(), {}), /anthropic stream error/)
  } finally {
    globalThis.fetch = origFetch
  }
})
