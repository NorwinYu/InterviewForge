# 快速开始

把 InterviewForge 在本地真正跑起来。全程数据落在本机，不需要任何云服务。

## 前置条件

- **Node.js ≥ 20**
- **pnpm**（版本由 `package.json#packageManager` 锁定，CI 与本地一致）
- 原生构建工具链：`better-sqlite3` 与 `onnxruntime` 需要编译（macOS 自带；Linux 需 `build-essential` + `python3`）

## 安装

```bash
pnpm install        # postinstall 会执行 setup-sqlite，准备原生依赖
```

## 启动

两个进程：服务端（Hono，`127.0.0.1:8787`）与前端（Vite，`:5178`）。

```bash
pnpm server         # 启动 Agent Host，托管 API；生产模式下也托管 dist/
pnpm dev            # 另开一个终端，启动前端 dev server
```

或一条命令同时拉起两者：

```bash
pnpm dev:all
```

打开 `http://127.0.0.1:5178` 即可。服务端只绑定回环地址，不对外暴露。

## 第一次使用

1. **创建 Profile**：设置 PIN。每个 Profile 有独立的 `profiles/<id>/{app,lineage}.db`，数据互相隔离。
2. **下载本地嵌入模型**（可选但推荐）：在「模型」页从推荐清单下载，支持 HF → 镜像、断点续传；装完自动注册到向量目录。没有本地模型时检索走 FTS5 词面腿，仍可用。
3. **配置供应商 Key**：在「供应商」页填入 LLM / 语音 / OCR 所需的 Key（AES-256-GCM 加密落盘）。
   - **注意**：配了 Key 但能力路由仍指向 mock 时，界面会明确提示——把路由切到真实供应商才会真正调用。
4. **导入知识库 / 简历**：URL、文件或收件箱导入；PDF 简历无 Markdown 标题时会用模型结构化（合并而非覆盖原文）。
5. **开始一场面试**：首题先出、其余后台补齐；作答后逐题评分，结束生成可溯源报告。

装好之后的完整使用路径——配置难度与面试官风格、代码题运行代码、语音作答、读懂报告——见 [一场面试的端到端](/guide/interview-flow)。

## 验证安装

```bash
pnpm ifg doctor --strict    # 体检：依赖、数据目录、原生模块
pnpm run verify             # 14 道门禁全量跑一遍（见「测试与门禁」）
```

## 常用脚本

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` / `pnpm server` | 前端 / 服务端 |
| `pnpm build` | 类型检查 + 前端构建到 `dist/` |
| `pnpm test` | 后端 + 前端测试 |
| `pnpm run eval` | 30 条轨迹不变量评测 |
| `pnpm perf` | 构建产物加载基线（见「运维」） |
| `pnpm ifg …` | CLI：`doctor` / `sessions` / `kb` / `verify` / `export` / `import` 等 |

数据目录默认在 `~/.interviewforge`。备份、迁移与保留策略见 [运维与数据布局](/reference/operations)。