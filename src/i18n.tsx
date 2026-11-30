/* ============================================================
   InterviewForge — UI i18n (zh-CN source, en-US target)
   The source language is Chinese; `__t` is injected at build
   time around JSX text and a whitelist of display attributes.
   ============================================================ */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { enExtra } from './i18n.en'

export type Lang = 'zh' | 'en'

const STORAGE_KEY = 'ifg-lang'

let activeLang: Lang = (() => {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'zh'
  } catch {
    return 'zh'
  }
})()

export function getLang() {
  return activeLang
}



/**
 * Translate a source string. Keys are the exact Chinese UI strings used in
 * the source; unknown strings fall back to the source language.
 */
export function __t(zh: string): string {
  if (activeLang === 'zh' || !zh) return zh
  return enUS[zh] ?? zh
}

export const enUS: Record<string, string> = {
  ...enExtra,
  // shell / navigation
  "工作台": 'Workspace',
  "训练": 'Training',
  "系统": 'System',
  "总览": 'Overview',
  "新建面试": 'New interview',
  "回顾中心": 'Reviews',
  "知识热点图": 'Knowledge map',
  "知识库": 'Knowledge base',
  "简历": 'Résumé',
  "能力画像": 'Learner profile',
  "助手": 'Assistant',
  "溯源调试台": 'Lineage console',
  "服务与密钥": 'Providers & keys',
  "设置": 'Settings',
  "管理后台": 'Admin',
  "面试间": 'Interview room',
  "本地模型下载": 'Model downloads',
  "本地运行": 'Local only',
  "搜索页面、题目、引用…": 'Search pages, questions…',
  "下载中心": 'Downloads',
  "打开设置中的本地模型": 'Open local models in Settings',
  "切换深浅色主题": 'Toggle theme',
  "切换 Profile": 'Switch profile',
  "新建一场面试": 'Start a new interview',
  "快捷操作": 'Quick actions',
  "前往": 'Go to',
  "选择工作空间": 'Choose workspace',
  "谁在使用这台机器？": 'Who is using this machine?',
  "个人数据已按 Profile 物理隔离。": 'Personal data is physically isolated per profile.',
  "输入 PIN（4–8 位）": 'Enter your PIN (4–8 digits)',
  "进入": 'Enter',
  "进入 Profile": 'Enter profile',
  "创建新的 Profile": 'Create a profile',
  "演示环境：PIN 可留空，直接进入。真实实现中，PIN 会派生密钥用于加密私有 API Key。": 'Demo: the PIN can be left empty. In production it derives the key that encrypts private API keys.',
  "本机状态": 'This machine',
  "宿主进程": 'Agent host',
  "业务库 / 溯源库": 'App DB / lineage DB',
  "本地向量模型": 'Local embedding model',
  "已就绪": 'ready',
  "继续": 'Continue',
  "取消": 'Cancel',
  "关闭": 'Close',
  "保存": 'Save',
  "保存修改": 'Save changes',
  "删除": 'Delete',
  "编辑": 'Edit',
  "返回": 'Back',
  "全部": 'All',
  "搜索": 'Search',
  "确认": 'Confirm',
  "完成": 'Done',
  "未配置": 'Not configured',
  "本地免费": 'Local · free',
  "云端计费": 'Cloud · billed',
  "本地免费费用": 'Local · free',
  "未下载": 'Not downloaded',
  "已安装": 'Installed',
  "下载中": 'Downloading',
  "已暂停": 'Paused',
  "下载": 'Download',
  "暂停": 'Pause',
  "继续下载": 'Resume',
  "取消下载": 'Cancel download',
  "自检": 'Check',
  "全部自检": 'Check all',
  "添加服务": 'Add provider',
  "运行自检": 'Run diagnostics',
  "能力路由": 'Capability routing',
  "恢复默认": 'Restore defaults',
  "按场覆盖": 'Override per session',
  "外发记录": 'Egress log',
  "协议适配": 'Protocol adapters',
  "鉴权与配额": 'Auth & quota',
  "模型列表": 'Models',
  "强档模型延迟": 'Strong-model latency',
  "全局默认": 'Global default',
  "保存中": 'Saving',
  // common
  "分": 'pts',
  "题": 'questions',
  "分钟": 'min',
  "小时": 'h',
  "天": 'days',
  "场": 'sessions',
  "个": '',
  "次": 'times',
  "已开启": 'On',
  "已关闭": 'Off',
  "开启": 'On',
  "关闭状态": 'Off',
  "未开启": 'Off',
  "未考察": 'Untested',
  "已验证": 'Verified',
  "部分支持": 'Partially supports',
  "不支持": 'Does not support',
  "未验证": 'Unverified',
  "引用无效": 'Invalid citation',
  "知识库优先": 'KB first',
  "知识库加联网": 'KB + web',
  "严格知识库": 'Strict KB',
  "纯模型知识": 'Model knowledge only',
  "模拟模式": 'Simulation',
  "练习模式": 'Practice',
  "后台作业": 'Background job',
  "来源": 'Source',
  "依据": 'Basis',
  "证据": 'Evidence',
  "置信度": 'Confidence',
  "难度": 'Difficulty',
  "时长": 'Duration',
  "用时": 'Elapsed',
  "得分": 'Score',
  "总分": 'Total',
  "答案": 'Answer',
  "参考答案": 'Reference answer',
  "改进建议": 'Suggestions',
  "要点命中": 'Key points',
  "你的作答": 'Your answer',
  "本场": 'This session',
  "上一场": 'Previous',
  "本场新点亮": 'New this session',
  "尚未考察": 'Not yet tested',
  "资料外": 'Outside KB',
  "资料内": 'In KB',
  "掌握度": 'Mastery',
  "覆盖率": 'Coverage',
  "平均掌握度": 'Average mastery',
  "知识面广度": 'Breadth',
  "考察次数": 'Times tested',
  "重要度": 'Importance',
  "最近考察": 'Last tested',
  "掌握": 'Mastery',
  "低": 'Low',
  "高": 'High',
  "图例": 'Legend',
  "场次回放": 'Session replay',
  "逐场趋势": 'Session trend',
  "回到当前": 'Back to latest',
  "查看本场报告": 'Open session report',
  "针对此考点出题": 'Practice this point',
  "查看原文出处": 'Open source',
  "知识库有资料": 'In knowledge base',
  "资料来源": 'Sources',
  "历次考察": 'Test history',
  "检索调试": 'Retrieval debug',
  "导入资料": 'Import sources',
  "同步全部": 'Sync all',
  "添加来源": 'Add source',
  "来源文件": 'Source files',
  "知识片段": 'Chunks',
  "向量化": 'Embedded',
  "检索质量": 'Retrieval quality',
  "全部来源": 'All sources',
  "考点树": 'Knowledge-point tree',
  "存储与索引": 'Storage & index',
  "原始文件": 'Source files',
  "向量索引": 'Vector index',
  "全文索引": 'Full-text index',
  "私有": 'Private',
  "共享": 'Shared',
  "已同步": 'Synced',
  "索引中": 'Indexing',
  "待向量化": 'Pending embedding',
  "解析失败": 'Parse failed',
  "更新时间": 'Updated',
  "大小": 'Size',
  "片段": 'Chunks',
  "状态": 'Status',
  "集合": 'Collection',
  "回跳原文": 'Jump to source',
  "查看引用使用": 'Citation usage',
  "检索得分": 'Retrieval scores',
  "被引用情况": 'Citation activity',
  "被面试官引用": 'Cited by interviewer',
  "被参考答案引用": 'Cited by reference',
  "相关考点": 'Related knowledge points',
  "导入进度": 'Import progress',
  "拖拽文件到这里，或点击选择": 'Drop files here, or click to choose',
  "目标集合": 'Target collection',
  "开始导入": 'Start import',
  "已索引": 'Indexed',
  "全部考点": 'All points',
  "后端八股": 'Backend fundamentals',
  "分布式与中间件": 'Distributed systems',
  "目标岗位": 'Target role',
  "矩形树图": 'Treemap',
  "旭日图": 'Sunburst',
  "范围": 'Scope',
  "视图": 'View',
  "当前": 'Current',
  "基线": 'Baseline',
  "前三场": 'Previous 3',
  "能力维度": 'Dimensions',
  "会话信息": 'Session info',
  "模式": 'Mode',
  "出题依据": 'Question source',
  "引用校验": 'Citation check',
  "事件数": 'Events',
  "导出": 'Export',
  "导出报告": 'Export report',
  "重新评分": 'Re-score',
  "同题重答": 'Retry same questions',
  "追问教练": 'Ask the coach',
  "锁定本场数据": 'Lock session data',
  "已锁定": 'Locked',
  "时间线回放": 'Timeline replay',
  "调试与调用链": 'Trace & calls',
  "知识溯源": 'Provenance',
  "总评": 'Summary',
  "逐题回顾": 'Questions',
  "三条亮点": 'Three strengths',
  "三条改进": 'Three improvements',
  "下一步练习建议": 'Suggested next steps',
  "分题型表现": 'Performance by type',
  "本场数据": 'Session data',
  "调用次数": 'Calls',
  "输入输出": 'Input / output',
  "费用": 'Cost',
  "录音": 'Recording',
  "八股文": 'Fundamentals',
  "项目": 'Project',
  "Coding": 'Coding',
  "综合面试": 'Mixed interview',
  "项目深挖": 'Project deep dive',
  "面试官": 'Interviewer',
  "面试进行中": 'Interview in progress',
  "已暂停计时停止": 'Paused · timer stopped',
  "本题": 'Question',
  "本题用时": 'Time on question',
  "提示": 'Hints',
  "追问层": 'Follow-up depth',
  "本题考察点": 'Key points tested',
  "追问路径": 'Follow-up path',
  "提示阶梯": 'Hint ladder',
  "代码": 'Code',
  "调试": 'Debug',
  "编码题": 'Coding task',
  "运行": 'Run',
  "运行中": 'Running',
  "运行结果": 'Test results',
  "实时事件流": 'Live events',
  "本场费用": 'Session cost',
  "上下文占用": 'Context usage',
  "提交": 'Submit',
  "跳过": 'Skip',
  "要提示": 'Hint',
  "连续模式": 'Continuous',
  "查看报告": 'View report',
  "重新转写": 'Re-transcribe',
  "出题依据标签": 'Basis',
  "项目面试": 'Project interview',
  "备题": 'Prep',
  "八股": 'Fundamentals',
  "评分": 'Scoring',
  "结束面试": 'End interview',
  "离开面试间？": 'Leave the interview?',
  "继续面试": 'Keep interviewing',
  "离开并保留进度": 'Leave and keep progress',
  "当前进度": 'Progress',
  "已用时间": 'Elapsed',
  "检查点": 'Checkpoint',
  "结束本场面试？": 'End this interview?',
  "正在生成报告": 'Generating report',
  "继续作答": 'Keep answering',
  "结束并评分": 'End and score',
  "汇总作答原文与代码运行结果": 'Collect answers and code runs',
  "逐题逐要点评分并校验证据": 'Score each point and verify evidence',
  "生成总评亮点与改进建议": 'Write summary, strengths and improvements',
  "了解本场配置": 'Session setup',
  "配置本场面试": 'Configure interview',
  "方向与配比": 'Focus & mix',
  "范围与依据": 'Scope & basis',
  "本场服务": 'Services',
  "确认开始": 'Review & start',
  "今天练什么？": 'What are we practicing?',
  "出题范围与依据": 'Scope and grounding',
  "本场使用哪些服务": 'Services for this session',
  "确认并开始": 'Review and start',
  "面试类型": 'Interview type',
  "题目配比": 'Question mix',
  "选择一种": 'Choose one',
  "共": 'Total',
  "题量": 'Questions',
  "时长上限": 'Time limit',
  "面试模式": 'Interview mode',
  "模拟模式描述": 'No feedback until the end. Closest to the real thing.',
  "练习模式描述": 'Hints and evidence available; see key points right after each answer.',
  "知识库集合": 'Knowledge collections',
  "已选": 'Selected',
  "关联简历": 'Résumé',
  "面试语言": 'Interview language',
  "联网时机": 'Web access timing',
  "关闭联网": 'Off',
  "仅备题阶段": 'Prep only',
  "面试中实时": 'Live during interview',
  "模型与能力": 'Models & capabilities',
  "对话快档": 'Chat · fast',
  "对话强档": 'Chat · strong',
  "语音识别": 'Speech recognition',
  "联网搜索": 'Web search',
  "开关": 'Toggles',
  "保存本场录音": 'Save session recording',
  "调试模式": 'Debug mode',
  "引用校验蕴含": 'Entailment check',
  "技术术语纠错": 'Term correction',
  "资料范围": 'Sources',
  "本场服务摘要": 'Services',
  "过程与保留": 'Process & retention',
  "外发数据": 'Egress',
  "开始面试": 'Start interview',
  "配置摘要": 'Setup summary',
  "立即进入可随时暂停": 'Starts immediately · can pause anytime',
  "费用预估第二阶段": 'Cost estimate · phase 2',
  "本场配置": 'Session setup',
  "导出本场报告": 'Export session report',
  "开始重评分": 'Start re-scoring',
  "取消操作": 'Cancel',
  "下载报告": 'Download report',
  "确认删除": 'Delete',
  "今日待练": 'Due today',
  "最近面试": 'Recent interviews',
  "知识面走势": 'Knowledge trend',
  "能力雷达": 'Skill radar',
  "本机状态标题": 'Machine status',
  "本月用量": 'Monthly usage',
  "磁盘占用": 'Disk usage',
  "本地模型": 'Local models',
  "外发记录标题": 'Egress',
  "连续练习": 'Streak',
  "本周完成": 'This week',
  "平均掌握度标题": 'Avg. mastery',
  "查看知识热点图": 'Open knowledge map',
  "开始今日模拟": 'Start today’s mock',
  "先看上一场报告": 'Open last report',
  "本场配置标题": 'Session setup',
  "连续": 'Streak',
  "今日": 'Today',
  "明日": 'Tomorrow',
  "天后": 'days later',
  "今天": 'Today',
  "明天": 'Tomorrow',
  "刚刚": 'Just now',
  "小时前": 'hours ago',
  "天前": 'days ago',
  "第": 'No.',
  "场之后": 'session',
  "覆盖考点": 'Covered points',
  "尚未考察灰色": 'Not yet tested',
  "管理审计": 'Admin audit',
  "管理员": 'Admin',
  "成员": 'Member',
  "角色": 'Role',
  "最后使用": 'Last used',
  "磁盘": 'Disk',
  "系统设置": 'System settings',
  "共享供应商授权": 'Shared provider grants',
  "退出": 'Sign out',
  "使用权限": 'Use',
  "编辑权限": 'Edit',
  "管理权限": 'Manage',
  "保存这个 Profile": 'Save profile',
  "语音与录音": 'Voice & recording',
  "保留策略": 'Retention',
  "数据与备份": 'Data & backup',
  "通用与界面": 'General',
  "扩展": 'Extensions',
  "本地模型设置": 'Local models',
  "调试默认值": 'Debug default',
  "默认模式": 'Default mode',
  "界面语言": 'Interface language',
  "中文": '中文',
  "英文": 'English',
  "浅色": 'Light',
  "深色": 'Dark',
  "立即清理": 'Clean up now',
  "导出备份": 'Export backup',
  "恢复备份": 'Restore backup',
  "删除此 Profile": 'Delete this profile',
  "一次": '1',
  "全部清理": 'Clean all',
  "模型来源": 'Download source',
  "官方源": 'Official',
  "国内镜像": 'Mirror',
  "下载源": 'Source',
  "磁盘余量": 'Free disk',
  "下载全部": 'Download all',
  "已经是最新": 'Up to date',
  "本地优先": 'Local first',
  "全局设置": 'Global settings',
  "按场覆盖说明": 'Overrides apply to one session only',
  "内置": 'Built-in',
  "启用": 'Enabled',
  "停用": 'Disabled',
  "添加": 'Add',
}

/**
 * The English dictionary ships with the bundle. Loading it lazily was tried and reverted:
 * the switch has to re-render every page subtree that reads `__t` outside React state, and
 * relying on that contract left whole screens in Chinese. Route-level code splitting already
 * covers the first-paint cost.
 */
export function englishReady() {
  return true
}

interface LangCtxValue {
  lang: Lang
  setLang: (l: Lang) => void
  toggle: () => void
}

const LangCtx = createContext<LangCtxValue>({ lang: 'zh', setLang: () => {}, toggle: () => {} })

export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(activeLang)

  useEffect(() => {
    activeLang = lang
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'
    try {
      window.localStorage.setItem(STORAGE_KEY, lang)
    } catch {
      /* ignore */
    }
    document.title = lang === 'zh' ? 'InterviewForge · 智能面试系统' : 'InterviewForge · Local-first Interview Studio'
  }, [lang])

  const value = useMemo<LangCtxValue>(
    () => ({
      lang,
      setLang: (l) => {
        activeLang = l
        setLangState(l)
      },
      toggle: () => {
        const next: Lang = activeLang === 'zh' ? 'en' : 'zh'
        activeLang = next
        setLangState(next)
      },
    }),
    [lang],
  )

  return <LangCtx.Provider value={value}>{children}</LangCtx.Provider>
}

export function useLang() {
  return useContext(LangCtx)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Locale-aware formatting for the short date labels used in demo data. */
export function __date(label: string): string {
  if (getLang() === 'zh') return label
  let m = label.match(/^(\d{1,2})月(\d{1,2})日$/)
  if (m) return `${MONTHS[Number(m[1]) - 1]} ${Number(m[2])}`
  m = label.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (m) return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`
  return label
}

/** Small helper for dynamic copy with simple {placeholder} interpolation. */
export function __tf(template: string, params: Record<string, string | number>): string {
  const base = __t(template)
  return base.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? `{${k}}`))
}
