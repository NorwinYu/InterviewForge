/**
 * Session event notification.
 *
 * The SSE endpoints used to poll the events table every 140 ms — 7 queries per second per
 * subscriber, and 140 ms of latency on every event. These tests pin the replacement: a write
 * wakes the waiter immediately, an idle wait still expires, and waiters do not leak.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ifg-events-'))
process.env.IFG_DATA_DIR = dir
process.env.IFG_MOCK = '1'
// 计划有截止时间；测试里的 stub gateway 有时不回应，留短一点免得整个文件被拖住。
process.env.IFG_PLAN_DEADLINE_MS = '800'
process.env.IFG_SEED_DEMO = '1'

const { Runtime } = await import('../runtime')
const { waitForSessionEvent, waiterCount } = await import('../events')

const rt = new Runtime()
test.after(() => {
  rt.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('an appended event wakes the waiter long before the timeout', async () => {
  const p = rt.get('lin')
  const session = p.store.createSession({
    title: '事件通知',
    type: 'fundamentals',
    config: {} as any,
    state: { phase: 'round', config: {}, questions: [], index: 0, followUps: 0, answers: [], scores: [], hints: [], codeRuns: [], counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 }, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as any,
  })
  const started = Date.now()
  const waiting = waitForSessionEvent(p.store.profileId, session, 5_000)
  // The write happens after the waiter is registered, as it would in a live stream.
  setTimeout(() => p.store.appendEvent({ sessionId: session, audience: 'candidate', type: 'QuestionAsked', data: { probe: true } }), 20)
  await waiting
  const elapsed = Date.now() - started
  assert.ok(elapsed < 500, `expected a notification, waited ${elapsed}ms (polling would be 140ms+)`)
  assert.equal(waiterCount(p.store.profileId, session), 0, 'the waiter is removed after resolving')
})

test('an idle wait expires and leaves nothing behind', async () => {
  const p = rt.get('lin')
  const session = p.store.createSession({
    title: '空闲等待',
    type: 'fundamentals',
    config: {} as any,
    state: { phase: 'round', config: {}, questions: [], index: 0, followUps: 0, answers: [], scores: [], hints: [], codeRuns: [], counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 }, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as any,
  })
  const started = Date.now()
  await waitForSessionEvent(p.store.profileId, session, 60)
  const elapsed = Date.now() - started
  assert.ok(elapsed >= 50, `the wait must not return early (${elapsed}ms)`)
  assert.equal(waiterCount(p.store.profileId, session), 0, 'an expired waiter must not leak')
})

test('events for another session do not wake this one', async () => {
  const p = rt.get('lin')
  const make = (title: string) =>
    p.store.createSession({
      title,
      type: 'fundamentals',
      config: {} as any,
      state: { phase: 'round', config: {}, questions: [], index: 0, followUps: 0, answers: [], scores: [], hints: [], codeRuns: [], counters: { steps: 0, toolCalls: 0, tokens: 0, costUsd: 0 }, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as any,
    })
  const mine = make('我的会话')
  const other = make('别人的会话')
  const started = Date.now()
  const waiting = waitForSessionEvent(p.store.profileId, mine, 150)
  p.store.appendEvent({ sessionId: other, audience: 'candidate', type: 'QuestionAsked', data: {} })
  await waiting
  assert.ok(Date.now() - started >= 100, 'an unrelated session must not wake this stream')
})
