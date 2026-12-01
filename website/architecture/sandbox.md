# 代码沙箱

运行候选人代码是系统里**唯一让不可信输入变成进程**的地方。两条铁律：

1. 它不能继承宿主的密钥；
2. 它不能申请无限的时间。

## 执行流程

```mermaid
flowchart TB
  IN["候选人代码<br/>不可信输入"] --> ENV["环境清洗<br/>最小变量 · HOME=临时目录"]
  ENV --> SB["seatbelt 定向 profile<br/>realpath 展开 · 内联 -p<br/>deny network* / dataDir"]
  SB --> SP["spawn detached<br/>自立进程组"]
  SP --> RUN{"运行<br/>≤ MAX_RUN_MS 10s"}
  RUN -->|超时| KILL["kill(-pid, SIGKILL)<br/>连孙子进程一起杀"]
  RUN -->|完成| OUT["Buffer.concat → subarray<br/>输出 ≤ 16MB · UTF-8 不切断"]
  KILL --> OUT
  OUT --> RES["运行结果<br/>供 Judge 评分"]
```

## 为什么「清环境 + 改 HOME」不算隔离

把 `HOME` 指向临时目录、清掉环境变量，**不是隔离**：程序仍能读绝对路径（Profile 数据库里有面试历史、token、个人笔记），仍能开 socket。所以需要 OS 级隔离。

## macOS seatbelt：定向 profile

macOS 上内核沙箱（`sandbox-exec`）可用且廉价。**定向** profile 比一刀切安全得多——解释器照常工作，只禁掉数据目录与网络：

```lisp
(version 1)
(allow default)
(deny network*)
(deny file-read*  (subpath "<dataDir>"))
(deny file-write* (subpath "<dataDir>"))
```

几个关键细节：

- **真实路径**：macOS 临时目录在符号链接下（`/var → /private/var`）。seatbelt 匹配真实路径，只禁写入形式等于什么都没保护——所以 `protectedPaths()` 会 `realpathSync` 展开。
- **内联 `-p` 而非共享 profile 文件**：tmp 里全局可读的文件可能在写入与执行之间被调换（TOCTOU），静默降级沙箱。所以 profile 文本直接内联进参数。
- **开关**：`IFG_SANDBOX=off` 关闭（调试用）；`IFG_SANDBOX=require` 让机制缺失变成硬错误，而不是静默降级。

### 平台矩阵

**只有这一层是平台相关的**——代码里唯一的 `process.platform` 分支。其余隔离（进程组、清洁环境、临时 HOME、隐藏测试不出现在候选目录）在所有平台上都成立：

| 层 | macOS | Linux | Windows |
| --- | --- | --- | --- |
| 独立进程组 + 超时/输出上限 | ✅ | ✅ | ✅ |
| 环境变量清空 · `HOME` 指向临时目录 | ✅ | ✅ | ✅ |
| 隐藏测试不进候选工作目录 | ✅ | ✅ | ✅ |
| **内核级：禁网 + 禁读数据目录** | ✅ seatbelt | ❌ | ❌ |

在没有 seatbelt 的平台上，`sandboxIsolation()` 会明确返回 `{enabled:false, reason:'no seatbelt on this platform (Linux: run under bwrap)'}`，
界面与 `doctor` 都能看到这个状态——**降级是可见的**，不会假装隔离成功。要让缺失变成硬错误，设 `IFG_SANDBOX=require`。

## 子进程环境

只继承启动解释器所需的最小变量，其余全部丢弃——否则程序会继承 `DEEPSEEK_API_KEY` 等宿主启动时带着的所有密钥：

```text
保留：PATH · LANG · LC_ALL · TZ · TMPDIR
HOME = 临时目录（~/.aws、~/.ssh 不可达）
TMPDIR = 临时目录
NODE_OPTIONS = --max-old-space-size=512
PYTHONIOENCODING = utf-8 · PYTHONDONTWRITEBYTECODE = 1
```

## 时间与输出上限（硬编码）

| 限制 | 值 |
| --- | --- |
| 单次运行上限 `MAX_RUN_MS` | 10 s（请求再大也压到这里；默认 3 s，最小 500 ms） |
| 输出上限 `MAX_OUTPUT_BYTES` | 16 MB |
| 编译预算 | 可超过运行预算（g++/javac 模板重的代码），但候选程序本身仍受 `MAX_RUN_MS` 约束 |

## 进程组：超时连孙子进程一起杀

`detached: true` 让子进程自立进程组。超时时 `process.kill(-pid, 'SIGKILL')` 针对整个组——`spawnSync` 单独用会留下孙子进程继续跑。

## 异步变体：不堵事件循环

`runSandboxedAsync` 用 `spawn` 而非 `spawnSync`：异步执行保持同一套沙箱、超时杀整个进程组、**从不阻塞事件循环**——一个慢程序不会冻住其它请求。

输出截断先 `Buffer.concat` 再一次性 `subarray`，保证多字节 UTF-8 不被切断、输出严格不超过上限。

## 四语言与 Pyodide

- 语言：`python` / `javascript` / `cpp` / `java`；其中 **cpp 与 java 只支持 stdin 模式**（ACM 风格，读 stdin / print 输出）。
- 题型模式：`function`（LeetCode 函数，args 传参）、`class`（如 LRU 缓存，ops 操作序列）、`stdin`。
- **Pyodide**（浏览器 Python）跑在**隔离子进程**里（`pyodide-worker.mjs`，512 MB），js bridge 碰不到宿主——不是在主进程里 eval。

## 配额与池

`/code/quota` 与 `/code/pool` 暴露运行配额与可用运行时池；出题时 Question Smith 只能从本机可用运行时里选语言，不会出一道本机跑不了的题。