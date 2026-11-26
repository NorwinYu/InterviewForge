import { useState } from 'react'
import {
  ArrowUpRight,
  Brain,
  ChevronRight,
  CornerDownLeft,
  GitBranch,
  Lightbulb,
  Send,
  Sparkles,
  Target,
  TrendingUp } from 'lucide-react'
import { navigate } from '../state'
import { Button, Chip, useToast } from '../components/ui'
import { assistantSuggestions } from '../data/mock'
import type { AssistantMessage } from '../data/types'
import { __t } from '../i18n'
import { api } from '../api/client'
import { Markdown } from '../components/markdown'

const cannedReplies: Omit<AssistantMessage, 'id'>[] = [
  {
    role: 'assistant',
    paragraphs: [
      '可以。建议把两周拆成「一致性表达」与「Coding 边界」两条线，前者占 60% 的时间；具体占比会随你最近的报告调整。',
    ],
    bullets: [
      '第 1 周：3 场分布式专项，只练失败路径与对账闭环；每场结束写 3 句反思。',
      '第 2 周：2 场综合模拟 + 1 次同题重答，对照上一份报告看要点命中的变化。',
      '每天 20 分钟复习队列，优先 CAP、幂等、Redis AOF 三个高权重考点。',
    ],
    cites: ['知识热点图', '复习队列'],
  },
  {
    role: 'assistant',
    paragraphs: [
      '你的项目题失分不是知识问题，而是表达顺序。面试官需要先听到「目标与约束」，再听到「方案与失败路径」，最后才是实现细节。',
    ],
    bullets: [
      '用一句话说清一致性目标：哪些数据必须强一致，哪些可以最终一致。',
      '给失败路径的三段式：重试 → 死信 → 对账，并说明每一步的时延目标。',
      '最后补一句「如果重来会怎么改」，展示复盘能力。',
    ],
    cites: ['s-15 · 第 3 题评分', '反思 · 2026-11-17'],
  },
  {
    role: 'assistant',
    paragraphs: [
      '我把最近的失分点按考点聚合了一下：分布式一致性出现 3 次，Coding 边界条件出现 2 次，其余都是单次波动。',
    ],
    bullets: [
      '分布式一致性：3 次都是「说得出方案，说不出失败闭环」。',
      'Coding：两次都是容量为 0 与 TTL 相同的边界，属于流程问题，可以用检查清单解决。',
      '建议下一场直接选择「分布式专项 · 练习模式」，我会把这两类题穿插进去。',
    ],
    cites: ['3 份报告', '知识点 · 分布式系统'],
  },
]

export default function Assistant() {
  const toast = useToast()
  const [messages, setMessages] = useState<AssistantMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      paragraphs: ['这是面试之外的工作台：可以基于你的真实会话与知识库帮我出题、总结弱项或制定练习计划。'],
      bullets: ['总结最近 3 场的弱项', '根据我的简历出 5 道项目题', '制定一周复习计划'],
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5),
    },
  ])
  const [draft, setDraft] = useState('')
  const [typing, setTyping] = useState(false)
  const [turn, setTurn] = useState(0)

  const send = async (text?: string) => {
    const content = (text ?? draft).trim()
    if (!content || typing) return
    setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: 'user', paragraphs: [content] }])
    setDraft('')
    setTyping(true)
    try {
      const out = await api.assistantChat(content)
      const reply = out.reply ?? cannedReplies[turn % cannedReplies.length]
      setMessages((prev) => [...prev, { ...reply, role: 'assistant', id: `a-${Date.now()}` }])
    } catch {
      const reply = cannedReplies[turn % cannedReplies.length]
      setMessages((prev) => [...prev, { ...reply, role: 'assistant', id: `a-${Date.now()}` }])
    } finally {
      setTurn((t) => t + 1)
      setTyping(false)
    }
  }

  return (
    <div className="page page-wide">
      <div className="page-head">
        <div>
          <div className="eyebrow">{__t('DIRECTOR · 只读取你的个人数据')}</div>
          <h1 className="page-title">助手</h1>
          <p className="page-sub">出题之外的对话入口：总结弱项、制定计划、解释某道题的评分。回答会引用你的报告与热点图。</p>
        </div>
        <div className="page-actions">
          <Button variant="outline" icon={<GitBranch size={14} />} onClick={() => navigate('lineage')}>
            查看依据
          </Button>
          <Button variant="primary" icon={<Sparkles size={14} />} onClick={() => navigate('new')}>
            直接开练
          </Button>
        </div>
      </div>

      <div className="assistant-layout">
        <div className="chat-card">
          <div className="chat-head">
            <span className="avatar brass">IF</span>
            <div>
              <div className="t">教练 · Director</div>
              <div className="s">{__t('读取 15 场报告、复习队列与热点图 · 不会读取其他 Profile')}</div>
            </div>
            <Chip tone="ok" dot style={{ marginLeft: 'auto' }}>
              在线
            </Chip>
          </div>

          <div className="chat-stream">
            {messages.map((m) => (
              <div key={m.id} className={`chat-msg ${m.role}`}>
                <span className={`chat-avatar`}>{m.role === 'assistant' ? '教' : '你'}</span>
                <div>
                  <div className="chat-bubble">
                    {m.paragraphs.map((p, i) =>
                      m.role === 'user' ? <p key={i}>{p}</p> : <Markdown key={i} text={p} />,
                    )}
                    {m.bullets && (
                      <ul>
                        {m.bullets.map((b) => (
                          <li key={b}>{__t(b)}</li>
                        ))}
                      </ul>
                    )}
                    {m.cites && (
                      <div className="chat-cites">
                        {m.cites.map((c) => (
                          <Chip key={c} tone="info">
                            <GitBranch size={9} /> {__t(c)}
                          </Chip>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}
            {typing && (
              <div className="chat-msg assistant">
                <span className="chat-avatar">教</span>
                <div className="chat-bubble">
                  <span className="thinking">
                    <span className="thinking-dots">
                      <i />
                      <i />
                      <i />
                    </span>
                    正在读取报告与热点图…
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="chat-input-bar">
            <textarea
              rows={1}
              placeholder="问点什么，比如：帮我把下一步练习排成两周计划"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  send()
                }
              }}
            />
            <Button variant="primary" onClick={() => send()} disabled={!draft.trim() || typing} icon={<Send size={13} />}>
              发送
            </Button>
          </div>
          <div className="cmd-foot" style={{ borderTop: 'none', paddingTop: 0 }}>
            <span className="row">
              <CornerDownLeft size={10} /> {__t('Enter 发送')}
            </span>
            <span>{__t('Shift + Enter 换行')}</span>
            <span style={{ marginLeft: 'auto' }}>回答会标注依据</span>
          </div>
        </div>

        <aside className="col gap-4">
          <div className="card card-pad">
            <div className="panel-head">
              <h3>可以这样问</h3>
              <Lightbulb size={13} style={{ color: 'var(--brass)' }} />
            </div>
            {assistantSuggestions.map((s) => (
              <button className="suggest-card" key={s.title} onClick={() => send(s.title)}>
                <Sparkles />
                <div className="t">{__t(s.title)}</div>
                <div className="d">{__t(s.desc)}</div>
              </button>
            ))}
          </div>

          <div className="card card-pad">
            <div className="panel-head">
              <h3>教练能看到</h3>
              <Chip tone="ok">只读</Chip>
            </div>
            <div className="metric-row">
              <span className="k row gap-2">
                <TrendingUp size={12} /> 15 场报告
              </span>
              <span className="v">79.0 均分</span>
            </div>
            <div className="metric-row">
              <span className="k row gap-2">
                <Brain size={12} /> 核心记忆
              </span>
              <span className="v">4 块 · 286 tok</span>
            </div>
            <div className="metric-row">
              <span className="k row gap-2">
                <Target size={12} /> 复习队列
              </span>
              <span className="v">5 个考点</span>
            </div>
            <div className="metric-row">
              <span className="k row gap-2">
                <Sparkles size={12} /> 热点图
              </span>
              <span className="v">{__t('61 个考点')}</span>
            </div>
            <div className="callout" style={{ marginTop: 10, fontSize: 10 }}>
              教练不会看到其他 Profile 的数据，也不会直接修改记忆；所有写入都需要你的确认。
            </div>
          </div>

          <div className="card card-pad">
            <div className="panel-head">
              <h3>快捷入口</h3>
            </div>
            <button className="side-action" onClick={() => navigate('review/s-15')}>
              <ArrowUpRight size={13} /> 上一场报告
              <ChevronRight size={12} className="chev" />
            </button>
            <button className="side-action" onClick={() => navigate('heatmap')}>
              <ArrowUpRight size={13} /> 知识热点图
              <ChevronRight size={12} className="chev" />
            </button>
            <button
              className="side-action"
              onClick={() => {
                send('总结最近三场的共同失分点')
                toast({ title: '正在聚合证据', desc: '教练会按考点汇总最近三份报告的评分证据。' })
              }}
            >
              <ArrowUpRight size={13} /> 最近三场共同失分
              <ChevronRight size={12} className="chev" />
            </button>
          </div>
        </aside>
      </div>
    </div>
  )
}
