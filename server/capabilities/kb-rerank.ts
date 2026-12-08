/**
 * 检索重排：把「融合出来的 top-N」交给一个便宜的模型，按相关度重新挑前几个。
 *
 * 为什么需要它：改写类查询（问题与文档没有字面重叠）在纯词法上召回 11%，融合后 33%，
 * 逐条实测把候选交给模型重排能到 44%——这是唯一在本地向量模型之外还稳定的增益。
 *
 * 代价是每次检索多一次模型调用，所以默认关闭，只在 `IFG_KB_RERANK=1` 时启用；
 * 调用点（kb.search 工具）会把实际发生的调用记进 usage，成本不会凭空消失。
 */
import type { KbHit } from './kb'

/** 从模型输出里取编号：允许 "7,2,15"、"7 2 15"、带解释的行。 */
export function parseRerankOrder(text: string, candidateCount: number): number[] {
  const nums = String(text ?? '').match(/\d+/g) ?? []
  const picked: number[] = []
  for (const raw of nums) {
    const i = Number(raw) - 1
    if (i >= 0 && i < candidateCount && !picked.includes(i)) picked.push(i)
  }
  return picked
}

/** 按模型给的顺序重排；未入选的候选排在后面，保持原有相对顺序，不丢结果。 */
export function applyRerank(hits: KbHit[], order: number[]): KbHit[] {
  const picked = order.map((i) => hits[i]).filter(Boolean)
  const rest = hits.filter((_, i) => !order.includes(i))
  return [...picked, ...rest]
}

export function rerankPrompt(query: string, hits: KbHit[], keep: number) {
  const list = hits
    .map((h, i) => `${i + 1}. [${h.id}] ${h.heading || '(无标题)'} :: ${String(h.text).replace(/\s+/g, ' ').slice(0, 130)}`)
    .join('\n')
  return [
    {
      role: 'system' as const,
      content: `你是检索重排器。给定问题与候选片段，选出与问题最相关的 ${keep} 个片段编号，按相关度从高到低，只输出编号用逗号分隔，不要解释。`,
    },
    { role: 'user' as const, content: `问题：${query}\n\n候选：\n${list}\n\n只输出 ${keep} 个编号，例如：7,2,15` },
  ]
}
