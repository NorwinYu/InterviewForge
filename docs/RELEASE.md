# 发版清单

一次发版只改**一个**版本号来源：`package.json#version`。`/health`、`host.json`、界面页脚都从它读取
（`server/config.ts` 的 `VERSION`），没有第二处需要同步。

## 1. 代码就绪

```bash
git status                  # 工作区干净
pnpm verify                 # 14 道门禁：fs:health · privacy · lint · typecheck · a11y · docs:check · docs:claims · docs:review · mermaid · i18n · coverage · test:web · eval · build
pnpm smoke                  # 一键冒烟：起临时 Host + 真浏览器打开界面
```

`pnpm verify` 全绿是发版的硬条件；任何一项红都不能发。

## 2. 版本与变更记录

1. 改 `package.json` 的 `version`（`0.5.0` → `0.6.0`）。
2. 把 `CHANGELOG.md` 的 `## [Unreleased]` 改成 `## [新版本] - YYYY-MM-DD`，并在顶部留一个新的空
   `## [Unreleased]`。
3. Highlights 段落写**用户能感知的**变化，不要把每一条内部修复都塞进去；细节留在下面的分类里。

## 3. 一键检查文档没走形

```bash
pnpm docs:claims            # 文档声明的页面/智能体/工具/测试数/路由数/模块行数必须等于源码
pnpm docs:check             # 文档里提到的每个 /api/v1/* 必须真实存在
```

## 4. 截图（界面有变化时）

```bash
pnpm server                 # 8787
pnpm dev                    # 端口见 Vite 输出（偏好 5178）
node scripts/shots-readme.mjs
```

只重拍有变化的页面；脚本会自己清理它创建的临时会话。

## 5. 打标签并发布

```bash
git add -A
git commit -m "release: v0.6.0"
git tag -a v0.6.0 -m "InterviewForge 0.6.0"
git push origin main --tags
```

发布说明直接取 `CHANGELOG.md` 里对应的那一节。

## 发布后

- 确认 CI 在 tag 上也是绿的。
- 在干净目录里试一次新用户路径：`git clone` → `pnpm install --frozen-lockfile` → `pnpm ifg demo`
  → `pnpm verify`，确保没有隐式依赖本机状态（例如我本地缓存的 ONNX 模型）。

## 已知的发布边界

- **数据目录不随包走**：`~/.interviewforge` 是运行时数据，升级不会动它。
- **备份包不含 `keys/` 与 API Key**（见 `docs/OPERATIONS.md`），换机器后需要重新填 Key。
- **`pnpm-lock.yaml` 必须一并提交**：`--frozen-lockfile` 是 CI 的安装方式。
