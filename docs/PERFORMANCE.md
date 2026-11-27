# 性能基线

本文件记录**构建产物**（不是 dev server）在本机的加载数据，用来判断后续改动有没有把页面拖慢。

## 怎么复现

```bash
pnpm build
pnpm server                     # 8787 上提供 dist/
node scripts/perf-report.mjs    # 或 pnpm perf
```

脚本会为每条路由开一个干净的浏览器上下文（避免缓存影响），读取 `navigation` 与
`first-contentful-paint` 条目，并统计该页实际传输的字节数。数据落在本机，不是 CDN 环境。

## 基线（2026-11-25，v0.5.0）

> 下面的数字是**那一次**测量的快照，不是当前构建的承诺。改动前后要比较时，重跑
> `pnpm perf` 取新的一组，而不是拿这张旧表当基线。最近一次核对（0.6.0）：`dist` 仍是
> 1.2 MB、42 个 JS chunk、入口 501 KB，与下表同量级。

| 路由 | DCL (ms) | TTFB (ms) | FCP (ms) | 传输量 |
| --- | --- | --- | --- | --- |
| dashboard | 306 | 11 | 204 | 211 KB |
| new | 117 | 5 | 120 | 248 KB |
| knowledge | 97 | 4 | 120 | 248 KB |
| heatmap | 133 | 4 | 120 | 212 KB |
| lineage | 234 | 21 | 164 | 344 KB |
| profile | 229 | 9 | 128 | 233 KB |
| review | 238 | 22 | 184 | 211 KB |
| settings | 118 | 5 | 124 | 248 KB |
| assistant | 147 | 8 | 124 | 209 KB |

构建产物：`dist` 1.2 MB，42–44 个 JS chunk（入口约 500 KB），CSS 120 KB（gzip 后约 170 KB）。

## 这一版做了什么

- **服务端 gzip**：接口 JSON 之前是明文传输，`/lineage/graph` 单次 **2.1 MB**。启用压缩后
  同一响应 **224 KB**（约 9.5 倍），所有路由的传输量从 731–3091 KB 降到 209–344 KB。
- **图谱接口限量**：`/lineage/graph` 默认最多返回 800 个节点（`?limit=` 可调，上限 5000），
  并返回 `total` 与 `truncated`，页面据此提示「显示 N / M 个节点」，而不是静默截断。

## 怎么读这些数字

- **DCL 300ms 上下**属于本机正常波动（同一路由两次测量可能差 200ms），不要用单次结果下结论。
- 关注的是**趋势**：如果某次改动后某条路由传输量翻倍或 FCP 翻倍，才是需要查的信号。
- 还没有做的是真实网络下的测量（3G/4G 模拟）与内存占用；如果后续要做，在 `scripts/perf-report.mjs`
  里加 `client.send('Network.emulateNetworkConditions', …)` 即可。
