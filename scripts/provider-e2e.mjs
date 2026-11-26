#!/usr/bin/env node
/**
 * Provider end-to-end check.
 *
 * Usage:
 *   node scripts/provider-e2e.mjs                      # local OpenAI-compatible stub
 *   node scripts/provider-e2e.mjs --protocol anthropic # local Anthropic stub
 *   IFG_E2E_BASE_URL=https://api.deepseek.com/v1 IFG_E2E_KEY=sk-... \
 *     node scripts/provider-e2e.mjs --model deepseek-chat   # real endpoint
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(name)
  if (i >= 0 && args[i + 1] && !args[i + 1].startsWith('--')) return args[i + 1]
  return process.env[`IFG_E2E_${name.replace(/^--/, '').replace(/-/g, '_').toUpperCase()}`] ?? fallback
}

const protocol = flag('--protocol', 'openai')
const stubPort = protocol === 'anthropic' ? 8898 : 8899
const external = flag('--base-url', '')
const baseUrl = external || `http://127.0.0.1:${stubPort}${protocol === 'anthropic' ? '' : '/v1'}`
const key = flag('--key', `sk-${protocol}-e2e`)
const model = flag('--model', protocol === 'anthropic' ? 'claude-stub' : 'stub-strong')
const api = flag('--api', 'http://127.0.0.1:8787/api/v1')

let stub
if (!external) {
  const script = protocol === 'anthropic' ? 'mock-anthropic-server.mjs' : 'mock-openai-server.mjs'
  stub = spawn(process.execPath, [path.join(process.cwd(), 'scripts', script)], { stdio: 'ignore' })
  await new Promise((r) => setTimeout(r, 800))
}

const cleanup = async () => {
  try {
    if (createdProfile && adminToken) {
      await fetch(`${api}/profiles/${createdProfile}`, { method: 'DELETE', headers: { authorization: `Bearer ${adminToken}` } })
    }
    if (providerId && adminToken) {
      await fetch(`${api}/providers/${providerId}`, { method: 'DELETE', headers: { authorization: `Bearer ${adminToken}` } })
      await fetch(`${api}/capability-routes/chat.strong`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ providerId: 'mock', engine: 'mock', model: 'mock-strong', locality: 'local' }),
      })
    }
  } catch {
    /* ignore */
  }
  stub?.kill()
}

let providerId
let createdProfile
let adminToken
try {
  const unlock = await (await fetch(`${api}/profiles/lin/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin: process.env.IFG_PIN ?? '1234' }),
  })).json()
  adminToken = unlock.token
  const H = { authorization: `Bearer ${unlock.token}`, 'content-type': 'application/json' }

  const provider = await (await fetch(`${api}/providers`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({ name: `E2E ${protocol}`, protocol, baseUrl, key, capabilities: ['chat'] }),
  })).json()
  providerId = provider.provider?.id
  if (!providerId) throw new Error(`add provider failed: ${JSON.stringify(provider)}`)

  const probe = await (await fetch(`${api}/providers/${providerId}/probe`, { method: 'POST', headers: H, body: '{}' })).json()
  console.log(`probe      ${probe.ok ? 'ok' : 'failed'} · ${probe.latencyMs ?? 0}ms · ${String(probe.sample ?? probe.error ?? '').slice(0, 40)}`)

  await fetch(`${api}/capability-routes/chat.strong`, {
    method: 'PUT',
    headers: H,
    body: JSON.stringify({ providerId, engine: providerId, model, locality: 'cloud' }),
  })

  const created = await (await fetch(`${api}/profiles`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify({ name: `E2E ${protocol}`, role: 'member', pin: '1234' }),
  })).json()
  createdProfile = created.profile?.id
  if (!createdProfile) throw new Error(`create profile failed: ${JSON.stringify(created)}`)
  const member = await (await fetch(`${api}/profiles/${createdProfile}/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin: '1234' }),
  })).json()
  const MH = { authorization: `Bearer ${member.token}`, 'content-type': 'application/json' }

  const started = await (await fetch(`${api}/sessions`, {
    method: 'POST',
    headers: MH,
    body: JSON.stringify({ config: { type: 'fundamentals', counts: { fundamentals: 1, project: 0, coding: 0 }, resumeId: 'R3', durationMin: 10, services: { chatFast: 'mock-fast', chatStrong: model } } }),
  })).json()
  const sessionId = started.sessionId
  console.log(`session    ${sessionId} · ${started.state?.questions?.length ?? 0} questions`)

  await fetch(`${api}/sessions/${sessionId}/answers`, {
    method: 'POST',
    headers: MH,
    body: JSON.stringify({ text: '结论：fork + COW，重写缓冲区合并；失败路径重试→死信→对账→人工兜底，并量化时延。' }),
  })
  const ended = await (await fetch(`${api}/sessions/${sessionId}/end`, { method: 'POST', headers: MH, body: '{}' })).json()
  const calls = await (await fetch(`${api}/lineage/calls?sessionId=${sessionId}`, { headers: MH })).json()
  const engines = [...new Set((calls.calls ?? []).map((c) => `${c.agent}:${c.engine}/${c.model}`))]
  const routed = engines.filter((e) => e.includes(providerId))

  console.log(`report     ${ended.report?.score ?? '-'} 分 · ${String(ended.report?.verdict ?? '')}`)
  console.log(`routed     ${routed.length} calls → ${providerId}`)
  for (const e of engines) console.log(`  ${e}`)

  await cleanup()
  const ok = probe.ok && routed.length >= 2 && ended.report
  console.log(ok ? 'RESULT     PASS' : 'RESULT     FAIL')
  process.exit(ok ? 0 : 1)
} catch (err) {
  console.error('E2E error:', err?.message ?? err)
  await cleanup()
  process.exit(1)
}
