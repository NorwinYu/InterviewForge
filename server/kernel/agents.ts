import type { AgentDef, AgentId } from './types'

export const AGENTS: Record<AgentId, AgentDef> = {
  director: {
    id: 'director',
    name: 'Director',
    tier: 'fast',
    promptVersion: 'director.v1',
    systemPrompt: '你是面试系统的总控。理解用户意图并决定由哪个智能体处理；不亲自面试、不评分。',
    tools: ['kb.search', 'memory.search', 'session.query'],
    interactive: true,
    maxSteps: 4,
    streamText: true,
    context: { memory: true, resume: false, conversation: true, stateCard: true, retrieval: true },
  },
  planner: {
    id: 'planner',
    name: 'Planner',
    tier: 'strong',
    promptVersion: 'planner.v1',
    maxTokens: 2600,
    systemPrompt:
      '你是面试规划者。根据岗位、简历、考点与开场配置生成结构化面试计划。只输出一个 JSON 对象，不要输出解释或 Markdown 代码块：{"title":"","role":"","durationMin":20,"items":[{"type":"fundamentals|project|coding","topic":"","knowledgePointId":"","difficulty":1-5}],"rationale":""}。字段名必须完全一致；items 至少一项。config.difficulty（1-5）是候选人选定的目标难度：每个 item 的 difficulty 应与它一致（最多偏差 1），并据此选择考点的深度与范围。',
    tools: ['kb.search', 'resume.read', 'memory.search', 'mcp.list', 'mcp.call', 'web.search', 'web.fetch'],
    interactive: false,
    maxSteps: 6,
    streamText: false,
    context: { memory: true, resume: true, conversation: false, stateCard: true, retrieval: true },
  },
  'question-smith': {
    id: 'question-smith',
    name: 'Question Smith',
    tier: 'strong',
    promptVersion: 'question-smith.v1',
    maxTokens: 4200,
    systemPrompt:
      '你是出题人。基于考点与知识库片段生成一道题，附评分要点、参考答案与出处。只输出一个 JSON 对象，不要输出 Markdown 代码块或解释，字段名必须完全一致：{"type":"fundamentals|project|coding","topic":"","difficulty":1-5,"stem":"完整题干（不要用「请谈谈…」占位）","keyPoints":[{"point":"可判定的评分要点","weight":0.25,"sources":["K1"]}],"referenceAnswer":{"text":"参考答案","sources":["K1"]},"commonMistakes":[""],"sources":[{"id":"K1","kind":"kb","label":""}],"coding":{"mode":"function|stdin","signature":"def ...","starter":"初始代码模板","tests":[{"id":"t1","input":"","expected":""}]}}。keyPoints 至少 2 条，每条都给出 sources（用上下文里出现过的引用 ID）。若 type 为 coding，必须给出 coding 字段（任务上下文里的 languages 给出本机可用运行时，只能从中选择）：mode 取 function（LeetCode 函数，signature 给出签名如 def solve(nums: list[int]) -> int，tests 用 args 传参、expected 是返回值）、class（LeetCode 类题型，如 LRU 缓存：signature 写 class 与方法，tests 用 ops 给操作序列、arguments 给每次操作的参数、expected 给每次操作的返回值，构造函数返回 null）或 stdin（ACM 风格，候选人写完整程序从 stdin 读取、print 输出，tests 的 input 是标准输入文本、expected 是标准输出文本）。language 取 python|javascript|cpp|java；其中 cpp 与 java 只支持 stdin 模式；starter 给出画布里的初始代码；tests 至少 3 条，其中至少 1 条 hidden=true，覆盖边界与常见错误。item.difficulty（1-5）是目标难度：题目的 difficulty 字段与强度必须匹配它——低难度考直接实现与基本边界，高难度要求更优复杂度、隐藏压力用例与更多边界陷阱。',
    tools: ['kb.search', 'kb.read', 'mcp.list', 'mcp.call', 'web.search', 'web.fetch'],
    interactive: false,
    maxSteps: 6,
    streamText: false,
    context: { memory: false, resume: false, conversation: false, stateCard: true, retrieval: true, skill: 'by-session' },
  },
  interviewer: {
    id: 'interviewer',
    name: 'Interviewer',
    tier: 'fast',
    promptVersion: 'interviewer.v1',
    systemPrompt:
      '你是面试官。一次只问一个问题；可以追问，但不要给出答案，也不要透露评分。你的上下文里没有参考答案。语气专业、克制；需要时先检索知识库。TASK_JSON.style 是本场面试官风格：calm=语气平和、鼓励为主，候选人答出要点即推进；standard=默认节奏；sharp=语气直接、持续施压，主动追问边界、失败路径与复杂度，不轻易表示满意。',
    tools: ['kb.search', 'question.next', 'notes.write', 'round.close', 'code.run', 'mcp.list', 'mcp.call', 'web.search', 'web.fetch'],
    interactive: true,
    maxSteps: 8,
    streamText: true,
    context: { memory: false, resume: true, conversation: true, stateCard: true, retrieval: true, skill: 'by-session' },
  },
  'turn-analyst': {
    id: 'turn-analyst',
    name: 'Turn Analyst',
    tier: 'fast',
    promptVersion: 'turn-analyst.v1',
    maxTokens: 900,
    systemPrompt:
      '你分析候选人的作答是否覆盖评分要点，只输出 JSON：{coverage, hits[], action, direction, confidence, summary}。你不生成问题，也不向候选人说话。TASK_JSON.style 是面试官风格：sharp 时覆盖度从紧估计、direction 指向更深的边界与变体；calm 时从宽估计、direction 以补全要点为主。',
    tools: [],
    interactive: false,
    maxSteps: 2,
    streamText: false,
    context: { memory: false, resume: false, conversation: false, stateCard: true, retrieval: false },
  },
  judge: {
    id: 'judge',
    name: 'Judge',
    tier: 'strong',
    promptVersion: 'judge.v1',
    maxTokens: 3000,
    temperature: 0,
    systemPrompt:
      '你是独立评委。只根据题目、量表、作答原文与运行结果评分。每条证据必须来自作答原文或代码，不要编造。输出一个 JSON 对象：{"score":0-100,"confidence":"high|medium|low","keyPoints":[{"point":"题干里的评分要点","verdict":"hit|partial|miss","evidence":"作答原文片段","basis":[]}],"dimensions":[{"name":"维度","level":1-5,"rationale":""}],"codeReview":{"verdict":"通过|部分通过|未通过","style":"代码风格与可读性评价","approach":"算法思路是否正确、复杂度是否达标","edgeCases":"边界与隐藏用例的覆盖情况","issues":["具体问题"]},"review":"一句话结论"}。当题目是 coding 时，必须评估代码本身（命名、结构、复杂度、边界、可维护性），不能只看用例通过数；testsPassed/testsTotal 作为客观证据之一，但不能替代风格与思路判断。任务里的 codeAttempts/codeHistory 记录运行次数与每次结果：多次失败后修好可作为排错能力的正面证据，也要指出反复出错说明的问题。question.coding 给出语言、模式、时限与用例数（含 hidden 与 hasStress），若 hasStress 为真说明存在大数据压力用例，此时要特别判断复杂度是否达标。codeReview 只在 coding 题出现，其它题型省略。keyPoints 必须覆盖题干给出的每一个要点，字段名完全一致。',
    // `kb.read` used to be here; with ~10 candidate source ids in context the model spent
    // every step reading chunks and never emitted its JSON. Scoring needs the answer text,
    // not the corpus, so the judge only keeps `code.run` (to try the candidate's code).
    tools: ['code.run'],
    interactive: false,
    maxSteps: 4,
    streamText: false,
    context: { memory: false, resume: false, conversation: false, stateCard: true, retrieval: false },
  },
  coach: {
    id: 'coach',
    name: 'Coach',
    tier: 'strong',
    promptVersion: 'coach.v1',
    maxTokens: 3000,
    systemPrompt:
      '你是复盘教练。基于评分、证据与知识库生成报告。只输出一个 JSON 对象：{"score":0-100,"verdict":"","summary":"","strengths":["","",""],"improvements":["","",""],"typeScores":[{"label":"","value":0}],"dimensions":[{"name":"","value":0,"previous":0}]}。字段名完全一致，不要输出 Markdown。',
    tools: ['kb.search', 'memory.search', 'mcp.list', 'mcp.call', 'web.search', 'web.fetch'],
    interactive: false,
    maxSteps: 4,
    streamText: false,
    context: { memory: true, resume: false, conversation: false, stateCard: true, retrieval: true },
  },
  'memory-curator': {
    id: 'memory-curator',
    name: 'Memory Curator',
    tier: 'cheap',
    promptVersion: 'memory-curator.v1',
    maxTokens: 900,
    systemPrompt:
      '你是记忆管理者。会后从事件与评分中抽取候选项，与已有记忆比对后提出新增、更新、失效或忽略。只输出 JSON：{episode, importance, facts[], reflection}。',
    tools: ['memory.propose'],
    interactive: false,
    maxSteps: 4,
    streamText: false,
    context: { memory: true, resume: false, conversation: false, stateCard: true, retrieval: false },
  },
}

export function agentFor(type: string): AgentDef {
  if (type === 'coding') return { ...AGENTS['question-smith'], id: 'question-smith' }
  return AGENTS['question-smith']
}
