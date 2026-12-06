import { defineConfig } from 'vitepress'
import { withMermaid } from 'vitepress-plugin-mermaid'

// GitHub Pages project sites live under /<repo>/. Override with DOCS_BASE when the
// repository name differs, or set DOCS_BASE=/ for a user/custom-domain site.
const base = process.env.DOCS_BASE ?? '/InterviewForge/'

const zhNav = [
  { text: '指南', link: '/guide/introduction', activeMatch: '/guide/' },
  { text: '架构', link: '/architecture/overview', activeMatch: '/architecture/' },
  { text: '设计依据', link: '/research', activeMatch: '/research' },
  { text: '参考', link: '/reference/cli', activeMatch: '/reference/' },
]

const enNav = [
  { text: 'Guide', link: '/en/guide/introduction', activeMatch: '/en/guide/' },
  { text: 'Architecture', link: '/en/architecture/overview', activeMatch: '/en/architecture/' },
  { text: 'Design Rationale', link: '/en/research', activeMatch: '/en/research' },
  { text: 'Reference', link: '/en/reference/cli', activeMatch: '/en/reference/' },
]

const zhSidebar = [
  {
    text: '指南',
    items: [
      { text: '项目介绍', link: '/guide/introduction' },
      { text: '快速开始', link: '/guide/quickstart' },
      { text: '一场面试的端到端', link: '/guide/interview-flow' },
      { text: '知识库与简历', link: '/guide/knowledge-resume' },
      { text: '设置与管理', link: '/guide/settings-admin' },
    ],
  },
  {
    text: '整体架构',
    items: [
      { text: '分层与模块', link: '/architecture/overview' },
      { text: '端到端全流程', link: '/architecture/full-flow' },
      { text: '数据模型', link: '/architecture/data-model' },
      { text: '鉴权与安全', link: '/architecture/auth-security' },
      { text: '检索管线', link: '/architecture/retrieval' },
      { text: '嵌入与向量索引', link: '/architecture/embedding' },
      { text: '考点图谱', link: '/architecture/topics' },
      { text: 'Agent Kernel 与会话', link: '/architecture/agent-kernel' },
      { text: '评分与报告', link: '/architecture/scoring' },
      { text: '能力层 · 语音/识图/联网/MCP', link: '/architecture/capabilities' },
      { text: 'A2A 互操作', link: '/architecture/a2a' },
      { text: '供应商与路由', link: '/architecture/providers' },
      { text: '共享库与 ACL', link: '/architecture/shared-kb' },
      { text: '记忆与复习', link: '/architecture/memory' },
      { text: '溯源与存储隔离', link: '/architecture/provenance-storage' },
      { text: '代码沙箱', link: '/architecture/sandbox' },
      { text: '后台重建索引', link: '/architecture/reindex' },
    ],
  },
  {
    text: '设计依据',
    items: [{ text: '设计决策与基准', link: '/research' }],
  },
  {
    text: '参考',
    items: [
      { text: 'API 参考', link: '/reference/api' },
      { text: 'CLI', link: '/reference/cli' },
      { text: '测试与门禁', link: '/reference/testing' },
      { text: '运维与数据', link: '/reference/operations' },
    ],
  },
]

const enSidebar = [
  {
    text: 'Guide',
    items: [
      { text: 'Introduction', link: '/en/guide/introduction' },
      { text: 'Quick Start', link: '/en/guide/quickstart' },
      { text: 'An Interview, End to End', link: '/en/guide/interview-flow' },
      { text: 'Knowledge Base & Resume', link: '/en/guide/knowledge-resume' },
      { text: 'Settings & Admin', link: '/en/guide/settings-admin' },
    ],
  },
  {
    text: 'Architecture',
    items: [
      { text: 'Layers & Modules', link: '/en/architecture/overview' },
      { text: 'End-to-End Flow', link: '/en/architecture/full-flow' },
      { text: 'Data Model', link: '/en/architecture/data-model' },
      { text: 'Auth & Security', link: '/en/architecture/auth-security' },
      { text: 'Retrieval Pipeline', link: '/en/architecture/retrieval' },
      { text: 'Embedding & Vector Index', link: '/en/architecture/embedding' },
      { text: 'Topic Graph', link: '/en/architecture/topics' },
      { text: 'Agent Kernel & Sessions', link: '/en/architecture/agent-kernel' },
      { text: 'Scoring & Reports', link: '/en/architecture/scoring' },
      { text: 'Capabilities · Voice/Vision/Web/MCP', link: '/en/architecture/capabilities' },
      { text: 'A2A Interop', link: '/en/architecture/a2a' },
      { text: 'Providers & Routing', link: '/en/architecture/providers' },
      { text: 'Shared Library & ACL', link: '/en/architecture/shared-kb' },
      { text: 'Memory & Review', link: '/en/architecture/memory' },
      { text: 'Provenance & Storage', link: '/en/architecture/provenance-storage' },
      { text: 'Code Sandbox', link: '/en/architecture/sandbox' },
      { text: 'Background Reindex', link: '/en/architecture/reindex' },
    ],
  },
  {
    text: 'Design Rationale',
    items: [{ text: 'Decisions & Benchmarks', link: '/en/research' }],
  },
  {
    text: 'Reference',
    items: [
      { text: 'API Reference', link: '/en/reference/api' },
      { text: 'CLI', link: '/en/reference/cli' },
      { text: 'Testing & Gates', link: '/en/reference/testing' },
      { text: 'Operations & Data', link: '/en/reference/operations' },
    ],
  },
]

export default withMermaid(defineConfig({
  base,
  title: 'InterviewForge',
  description: 'Local-first, fully traceable AI interview studio — architecture and implementation documentation.',
  lang: 'zh-CN',
  lastUpdated: true,
  // GitHub Pages has no rewrite support, so keep .html URLs (cleanUrls would 404 there).
  cleanUrls: false,
  srcExclude: ['**/README.md'],
  mermaid: {
    theme: 'default',
    securityLevel: 'loose',
    htmlLabels: false,
    fontFamily: '"Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif',
    fontSize: '13px',
    // Only mode-safe accents here: fills / text / cluster backgrounds must come from
    // the active theme (default in light, dark in dark mode) or dark mode renders
    // dark-on-dark nodes inside white cluster boxes.
    themeVariables: {
      primaryColor: '#eef0ff',
      primaryTextColor: '#1e2338',
      primaryBorderColor: '#6366f1',
      secondaryColor: '#f5f3ff',
      secondaryBorderColor: '#a78bfa',
      tertiaryColor: '#f8fafc',
      tertiaryBorderColor: '#cbd5e1',
      lineColor: '#8b93a7',
      textColor: '#1e2338',
      fontSize: '13px',
      // Edge-label chips read as annotations, not nodes.
      edgeLabelBackground: '#ffffff',
      clusterBkg: '#f7f8fd',
      clusterBorder: '#e2e6f5',
      nodeBorder: '#6366f1',
    },
    // useMaxWidth:false renders diagrams at natural size; the .mermaid-diagram card
    // scrolls horizontally instead of downscaling wide graphs into unreadable text.
    flowchart: { curve: 'basis', padding: 10, nodeSpacing: 34, rankSpacing: 42, useMaxWidth: false, htmlLabels: false },
    sequence: {
      // Sequence diagrams are naturally wide; scrolling them hides half the story, so they
      // scale to the column while flowcharts keep natural size (they scroll instead).
      useMaxWidth: true,
      mirrorActors: false,
      actorMargin: 46,
      boxMargin: 10,
      noteMargin: 9,
      messageMargin: 34,
      actorFontSize: 13,
      messageFontSize: 12.5,
      noteFontSize: 12,
      showSequenceNumbers: false,
    },
    // Same no-downscale rule for the other diagram types the docs use.
    state: { useMaxWidth: false, nodeSpacing: 40, rankSpacing: 44 },
    er: { useMaxWidth: false, minEntityWidth: 100, entityPadding: 12 },
    class: { useMaxWidth: false },
  },
  mermaidPlugin: { class: 'mermaid-diagram' },
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/logo.svg' }],
    ['meta', { name: 'theme-color', content: '#0f172a' }],
    ['meta', { property: 'og:title', content: 'InterviewForge Docs' }],
    ['meta', { property: 'og:description', content: 'Local-first, fully traceable AI interview studio.' }],
    ['meta', { property: 'og:type', content: 'website' }],
  ],
  themeConfig: {
    logo: '/logo.svg',
    siteTitle: 'InterviewForge',
    search: { provider: 'local' },
    outline: { level: [2, 3], label: '本页目录' },
    docFooter: { prev: '上一页', next: '下一页' },
    returnToTopLabel: '回到顶部',
    sidebarMenuLabel: '菜单',
    darkModeSwitchLabel: '主题',
    lightModeSwitchTitle: '切换到浅色',
    darkModeSwitchTitle: '切换到深色',
    footer: {
      message: '本地优先 · 推理按需出网 · 全程可溯源',
      copyright: 'InterviewForge — Architecture & Implementation Docs',
    },
  },
  locales: {
    root: {
      label: '简体中文',
      lang: 'zh-CN',
      title: 'InterviewForge',
      description: '本地优先、全程可溯源的 AI 面试工作室 —— 架构与实现细节文档。',
      themeConfig: {
        nav: zhNav,
        sidebar: zhSidebar,
        outline: { level: [2, 3], label: '本页目录' },
        docFooter: { prev: '上一页', next: '下一页' },
        returnToTopLabel: '回到顶部',
        sidebarMenuLabel: '菜单',
        darkModeSwitchLabel: '主题',
        lightModeSwitchTitle: '切换到浅色',
        darkModeSwitchTitle: '切换到深色',
      },
    },
    en: {
      label: 'English',
      lang: 'en-US',
      title: 'InterviewForge',
      description: 'Local-first, fully traceable AI interview studio — architecture and implementation documentation.',
      themeConfig: {
        nav: enNav,
        sidebar: enSidebar,
        outline: { level: [2, 3], label: 'On this page' },
        docFooter: { prev: 'Previous', next: 'Next' },
        returnToTopLabel: 'Back to top',
        sidebarMenuLabel: 'Menu',
        darkModeSwitchLabel: 'Theme',
        lightModeSwitchTitle: 'Switch to light',
        darkModeSwitchTitle: 'Switch to dark',
        footer: {
          message: 'Local-first · inference egresses on demand · fully traceable',
          copyright: 'InterviewForge — Architecture & Implementation Docs',
        },
      },
    },
  },
}))