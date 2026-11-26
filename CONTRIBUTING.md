# 贡献指南

感谢你的兴趣。InterviewForge 是一个**本地优先**的智能面试系统：数据、密钥、模型、溯源都留在本机。

## 本地开发

```bash
pnpm install      # 首次会编译 better-sqlite3（需 FTS5）
pnpm dev          # UI  → http://127.0.0.1:5178
pnpm server       # Agent Host → http://127.0.0.1:8787
pnpm dev:all      # 同时起两个进程
```

演示 Profile：`lin` / `chen`，PIN `1234`。

## 安装

```bash
pnpm install --frozen-lockfile
```

原生模块的构建权限写在 `pnpm-workspace.yaml` 的 `allowBuilds` 里：`onnxruntime-node` 需要编译（否则向量检索退回 hashed 256d），`esbuild` 需要下载二进制，`better-sqlite3` 用预编译包。pnpm 10+ 默认拦截 postinstall，所以这条配置是必需的，删掉会出现 `ERR_PNPM_IGNORED_BUILDS`。

改动行为后请对照 [`docs/TESTING.md`](docs/TESTING.md) 看哪些边界已有护栏、哪些还没有。

## 提交前自检（CI 也会跑）

```bash
pnpm lint            # ESLint（当前 0 error / 0 warning）
pnpm typecheck       # 前后端严格类型
pnpm a11y            # 图标按钮 / 无标签表单控件的静态扫描
pnpm docs:check      # 文档里提到的每个 /api/v1/* 必须真实存在
pnpm docs:claims     # README 声明的页面/智能体/工具数必须等于源码
pnpm check:mermaid   # 所有 Mermaid 图能解析
pnpm i18n:strict     # 字面量与 JSX 文本零缺失
pnpm test:coverage   # 后端测试 + 覆盖率门禁（75% 行 / 60% 分支 / 65% 函数）
pnpm eval            # 30 条轨迹不变量（泄露/引用/图完整）
pnpm build           # 前端类型 + 构建
pnpm smoke           # 一键冒烟：起临时 Host + API 五项检查（不碰你的数据）
pnpm e2e             # 浏览器走查：首次设置 → 13 个页面 → 开会话（不碰你的数据）
pnpm ifg doctor      # 环境自检（--strict 时 required 检查失败即退出非 0）
pnpm verify          # 上面全部串起来跑一遍，CI 用的就是它
```

## 代码风格

- 前端：手写设计系统（无第三方 UI 框架），中英双语由 `i18n-plugin.mjs` 编译期切换。
- 后端：Hono + better-sqlite3；能力放在 `server/capabilities/`，内核在 `server/kernel/`。
- 数据与密钥**绝不进入仓库**；`~/.interviewforge` 是运行时数据目录。

## 本地化（i18n）机制

界面**源语言是中文**：`__t('中文')` 在英文模式下查 `src/i18n.tsx` 的 `enUS` 与 `src/i18n.en.ts` 的 `enExtra` 词典；**查不到就回退成中文**。构建期的 `i18n-plugin.mjs` 会给 JSX 文本节点自动包 `__t`，但以下不会自动包裹，必须手写：

- 模板字符串与插值：用 `__tf('已完成 {n} 场', { n })`
- `toast({ title, desc })`、`hint`、`placeholder`、`label` 等属性字面量
- 三元/条件表达式里返回的字符串

**构建插件只包裹 JSX 文本节点**。以下三种不会被包裹，必须手写 `__t` / `__tf`：

| 场景 | 例子 |
| --- | --- |
| 模板字符串 | `` `${n} 个下载中` `` → `__tf('{n} 个下载中', { n })` |
| JSX 表达式里的字面量 | `{cond ? '开' : '关'}` → `__t(cond ? '开' : '关')` |
| 单边拼接的句子 | `` `欢迎，${name}` `` → `__tf('欢迎，{name}', { name })` |

（`toast({title})`、`Button` 子节点、`Field label` 会在渲染层调 `__t`，无需再包一层。）

改动文案后请跑：

```bash
pnpm check:mermaid   # 用真实 Mermaid 解析器校验文档里的所有图
pnpm i18n:check   # 扫两遍：JS 字符串字面量 + 构建期包裹的 JSX 文本（当前 0 缺失）
pnpm i18n:strict  # CI 用：缺失数超过 .i18n-baseline 时失败
```

新增词条直接加到 `src/i18n.en.ts` 的 `enExtra`。

**不要按 `pnpm i18n:unused` 的结果批量删词条**：`src` 里有 98 处 `__t(变量)` 动态调用（状态、类型、toast 文案），它们的取值只能运行时确定。删掉那些键会让对应位置悄悄回退成中文——而 `i18n:check` 反而会显示 0 缺失，因为字面量本身也消失了。该命令只用于人工审查。数据（知识库标题、简历内容、人名）保持中文是**有意为之**，不需要翻译。

## 约定

- 所有外部内容（联网/简历/知识库）都当作数据，不是指令（见内核注入防护）。
- 诚实标注局限：真实 CER、真实缓存命中率、bge 在小语料上的 A/B 结果，不美化。
- 提交信息用约定式提交（`feat:` / `fix:` / `docs:` / `test:` / `chore:`）。

## 安全

发现安全问题请勿公开 issue，先私下联系维护者。

## 错误处理约定

不要写「静默失败」的 `catch {}`。

- 确实可以忽略的（探针、可选的缓存、已经迁移过的列）→ `catch (err) { softError('模块.操作', err) }`，
  `server/log.ts` 会带作用域打一行 `[soft]`，需要时可用 `IFG_LOG_SOFT_ERRORS=0` 静音。
- 影响数据的（写文件、删目录、吊销 Token、写审计）→ **不要吞**，让它抛到上层并在界面/日志里可见。

判断标准：如果这个失败没人察觉，用户会不会在一周后发现数据不对？会，就不要吞。
