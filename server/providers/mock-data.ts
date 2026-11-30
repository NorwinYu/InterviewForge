import type {} from '../kernel/types'

export const QUESTION_BANK: Record<string, any> = {
  '数据迁移': {
    type: 'project',
    topic: '项目 · 在线数据迁移',
    knowledgePointIds: ['项目经历 · 数据迁移'],
    difficulty: 4,
    stem: '你提到在线数据迁移用了双写和灰度切流。如果某条记录旧库写入成功、新库写入失败，你会如何保证两边最终一致？不要只讲「补偿」，我想听到具体的失败路径和收敛方式。',
    keyPoints: [
      { point: '双写顺序与本地消息表保证可补偿', weight: 0.3 },
      { point: '失败路径：重试、降级与死信', weight: 0.3 },
      { point: '对账机制与人工兜底形成闭环', weight: 0.25 },
      { point: '一致性等级与业务代价的取舍', weight: 0.15 },
    ],
    referenceAnswer:
      '本地消息表记录双写任务，失败可重放；重试耗尽进入死信并告警；定时对账扫描漂移并触发修复，人工兜底处理无法自动修复的记录；一致性等级应与业务绑定。',
    commonMistakes: ['只讲实现，不讲失败路径', '没有对账机制', '把最终一致说成「几分钟可以接受」但缺少业务依据'],
    coding: undefined,
  },
  'Redis AOF': {
    type: 'fundamentals',
    topic: 'Redis · AOF 重写',
    knowledgePointIds: ['Redis · AOF 重写'],
    difficulty: 3,
    stem: 'Redis 的 AOF 重写如何避免阻塞主线程？大内存实例需要注意什么？',
    keyPoints: [
      { point: 'fork 子进程，写时复制避免全量拷贝', weight: 0.25 },
      { point: '重写期间增量写入重写缓冲区，完成后合并', weight: 0.3 },
      { point: 'Redis 7 多段 AOF 与 manifest', weight: 0.2 },
      { point: '大内存 fork 的停顿与缓冲区溢出风险', weight: 0.25 },
    ],
    referenceAnswer:
      'fork 子进程持有快照，写时复制；主线程继续处理写命令并写入重写缓冲区；子进程完成后合并并原子替换。大内存实例的页表复制会产生停顿，重写缓冲区超限会退化为同步写。',
    commonMistakes: ['只说 fork 不说缓冲区', '忽略大内存 fork 代价'],
  },
  'MySQL MVCC': {
    type: 'fundamentals',
    topic: 'MySQL · MVCC',
    knowledgePointIds: ['MySQL · MVCC', 'MySQL · 事务隔离'],
    difficulty: 3,
    stem: 'InnoDB 的 MVCC 是怎么实现的？它为什么能避免幻读？',
    keyPoints: [
      { point: '隐藏列与 undo 版本链', weight: 0.3 },
      { point: 'Read View 的可见性判断', weight: 0.3 },
      { point: 'RC 与 RR 生成时机的差异', weight: 0.2 },
      { point: '快照读与当前读、next-key lock', weight: 0.2 },
    ],
    referenceAnswer:
      '每行保存 DB_TRX_ID 与 DB_ROLL_PTR，通过 undo 形成版本链；Read View 决定可见性；RR 在事务开始生成 Read View，快照读避免幻读，当前读依赖 next-key lock。',
    commonMistakes: ['把快照读与当前读混为一谈', '忽略长事务对 purge 的影响'],
  },
  '线程池': {
    type: 'fundamentals',
    topic: 'Java · 线程池',
    knowledgePointIds: ['并发编程 · 线程池'],
    difficulty: 2,
    stem: '线程池的队列满了之后会发生什么？如果给订单服务配置线程池，参数会怎么定？',
    keyPoints: [
      { point: '扩容顺序：核心线程、队列、最大线程、拒绝策略', weight: 0.35 },
      { point: '按业务估算参数并用压测校准', weight: 0.25 },
      { point: '拒绝后的降级或补偿路径', weight: 0.2 },
      { point: '线程池隔离与监控指标', weight: 0.2 },
    ],
    referenceAnswer:
      '先扩最大线程，再由拒绝策略处理；用有界队列和背压，按峰值 TPS 与单请求耗时估算并压测校准；拒绝后要有降级或补偿；监控活跃线程、队列长度和拒绝次数。',
    commonMistakes: ['使用无界队列', '没有监控拒绝次数'],
  },
  'CAP': {
    type: 'fundamentals',
    topic: '分布式系统 · CAP 与权衡',
    knowledgePointIds: ['分布式系统 · CAP 与权衡'],
    difficulty: 4,
    stem: '在一个跨机房订单系统里，你会怎么在一致性与可用性之间做取舍？请结合具体读写路径说明。',
    keyPoints: [
      { point: 'CAP 不是三选二，而是分区时的取舍', weight: 0.25 },
      { point: '读写路径与一致性等级绑定业务', weight: 0.3 },
      { point: '故障场景下的降级与补偿', weight: 0.25 },
      { point: '用指标验证取舍是否成立', weight: 0.2 },
    ],
    referenceAnswer:
      '明确跨机房分区时的优先级；订单写路径选择强一致或仲裁写，读路径按业务分级；故障时降级并补偿；用延迟、错误率与对账差异验证。',
    commonMistakes: ['泛泛而谈 CAP', '没有落到读写路径'],
  },
  '两数之和': {
    type: 'coding',
    topic: 'Coding · 两数之和',
    knowledgePointIds: ['算法 · 哈希表'],
    difficulty: 3,
    stem: '给定整数数组 nums 与目标值 target，返回和为 target 的两个数的下标（从 0 开始，按下标升序）。假设恰有一个解，且同一元素不能重复使用。要求平均时间复杂度 O(n)，并说明边界与空数组处理。',
    keyPoints: [
      { point: '哈希表一次遍历实现 O(n)', weight: 0.4 },
      { point: '先查后写避免自匹配', weight: 0.3 },
      { point: '空数组 / 无解 / 重复值的边界', weight: 0.2 },
      { point: '复杂度与返回下标升序', weight: 0.1 },
    ],
    referenceAnswer:
      '遍历 nums，对每个值查 target - nums[i] 是否已在哈希表；命中即返回 [hash[补数], i]，否则把当前值与下标存入。时间 O(n)、空间 O(n)。',
    commonMistakes: ['先存后用导致自匹配', '返回下标顺序错误', '未处理空数组'],
    coding: {
      language: 'python',
      mode: 'function',
      signature: 'def two_sum(nums: list[int], target: int) -> list[int]',
      starter: 'def two_sum(nums: list[int], target: int) -> list[int]:\n    # 在此实现\n    return []\n',
      starters: {
        python: 'def two_sum(nums: list[int], target: int) -> list[int]:\n    # 在此实现\n    return []\n',
        javascript: 'function two_sum(nums, target) {\n  // 在此实现\n  return []\n}\n',
        cpp: '#include <vector>\n#include <unordered_map>\nusing namespace std;\n\nvector<int> two_sum(vector<int>& nums, int target) {\n    // 在此实现\n    return {};\n}\n',
        java: 'import java.util.*;\n\nclass Solution {\n    public int[] two_sum(int[] nums, int target) {\n        // 在此实现\n        return new int[]{};\n    }\n}\n',
      },
      tests: [
        { id: 'case-01', args: [[2, 7, 11, 15], 9], expected: [0, 1] },
        { id: 'case-02', args: [[3, 2, 4], 6], expected: [1, 2] },
        { id: 'case-03', args: [[3, 3], 6], expected: [0, 1] },
        { id: 'case-04', args: [[1, 2], 10], expected: [], hidden: true },
        { id: 'case-05', args: [[-3, 4, 3, 90], 0], expected: [0, 2], hidden: true, check: 'two_sum' },
        { id: 'perf-01', perf: { kind: 'two_sum', n: 200000, seed: 5 }, hidden: true },
      ],
    },
  },
  'LRU 缓存': {
    type: 'coding',
    topic: 'Coding · LRU 缓存（类题型）',
    knowledgePointIds: ['算法 · LRU'],
    difficulty: 4,
    stem: '实现一个 LRU 缓存：构造时给定容量 capacity；get(key) 返回对应值，不存在返回 -1；put(key, value) 写入，容量满时淘汰最久未使用的键。要求 get 与 put 平均 O(1)。请同时说明你处理的边界条件。',
    keyPoints: [
      { point: '哈希表 + 双向链表（或 OrderedDict）实现 O(1)', weight: 0.4 },
      { point: 'get 命中后刷新为最近使用', weight: 0.3 },
      { point: 'put 满容量时淘汰最久未使用', weight: 0.2 },
      { point: '容量为 1、重复写入、淘汰后 get 的边界', weight: 0.1 },
    ],
    referenceAnswer:
      '用字典存 key→节点、双向链表维护访问顺序；get 命中后把节点移到表头；put 时若已存在则更新并移到表头，否则插入表头并在超容量时删表尾。均摊 O(1)。',
    commonMistakes: ['忘记刷新命中项的顺序', '淘汰错方向（删表头）', '容量为 1 时自删', 'put 已存在 key 时重复插入'],
    coding: {
      language: 'python',
      mode: 'class',
      signature: 'class LRUCache: def __init__(self, capacity: int); def get(self, key: int) -> int; def put(self, key: int, value: int) -> None',
      starter: 'class LRUCache:\n    def __init__(self, capacity: int):\n        self.capacity = capacity\n        # 在此实现数据结构\n\n    def get(self, key: int) -> int:\n        return -1\n\n    def put(self, key: int, value: int) -> None:\n        pass\n',
      starters: {
        python: 'class LRUCache:\n    def __init__(self, capacity: int):\n        self.capacity = capacity\n\n    def get(self, key: int) -> int:\n        return -1\n\n    def put(self, key: int, value: int) -> None:\n        pass\n',
        javascript: 'class LRUCache {\n  constructor(capacity) {\n    this.capacity = capacity\n  }\n  get(key) {\n    return -1\n  }\n  put(key, value) {\n  }\n}\n',
        cpp: '#include <unordered_map>\n#include <list>\nusing namespace std;\n\nclass LRUCache {\npublic:\n    LRUCache(int capacity) {\n    }\n\n    int get(int key) {\n        return -1;\n    }\n\n    void put(int key, int value) {\n    }\n};\n',
        java: 'import java.util.*;\n\nclass LRUCache {\n    public LRUCache(int capacity) {\n    }\n\n    public int get(int key) {\n        return -1;\n    }\n\n    public void put(int key, int value) {\n    }\n}\n',
      },
      tests: [
        {
          id: 'case-01',
          ops: ['LRUCache', 'put', 'put', 'get', 'put', 'get', 'put', 'get', 'get', 'get'],
          arguments: [[2], [1, 1], [2, 2], [1], [3, 3], [2], [4, 4], [1], [3], [4]],
          expected: [null, null, null, 1, null, -1, null, -1, 3, 4],
        },
        {
          id: 'case-02',
          ops: ['LRUCache', 'put', 'get', 'put', 'get'],
          arguments: [[1], [1, 10], [1], [2, 20], [1]],
          expected: [null, null, 10, null, -1],
          hidden: true,
        },
        { id: 'perf-01', perf: { kind: 'lru_ops', n: 20000, seed: 7 }, hidden: true },
      ],
    },
  },
  '排序输出': {
    type: 'coding',
    topic: 'Coding · 排序输出（ACM）',
    knowledgePointIds: ['算法 · 排序'],
    difficulty: 2,
    stem: '从标准输入读入：第一行 n，第二行 n 个整数（|a_i| ≤ 1e6）。按升序输出这 n 个整数，空格分隔，末尾换行。n 可达 100000，请在 O(n log n) 内完成。',
    keyPoints: [
      { point: '使用 O(n log n) 排序，而非每次插入/扫描的 O(n²)', weight: 0.5 },
      { point: '读入全部数据再排序的写法', weight: 0.25 },
      { point: '输出格式（空格分隔、末尾换行）', weight: 0.15 },
      { point: '重复值与负数处理', weight: 0.1 },
    ],
    referenceAnswer: '读入 n 与数组，使用内置排序（Python sorted、C++ std::sort、Java Arrays.sort），O(n log n) 输出。',
    commonMistakes: ['冒泡/插入排序导致超时', '输出缺少末尾换行', '负数与重复值处理错误'],
    coding: {
      language: 'python',
      mode: 'stdin',
      starter: 'import sys\n\ndef main():\n    data = sys.stdin.buffer.read().split()\n    n = int(data[0])\n    # 在此实现\n\nif __name__ == "__main__":\n    main()\n',
      starters: {
        python: 'import sys\n\ndef main():\n    data = sys.stdin.buffer.read().split()\n    n = int(data[0])\n    # 在此实现\n\nif __name__ == "__main__":\n    main()\n',
        javascript: 'const data = require("fs").readFileSync(0, "utf8").trim().split(/\\s+/)\nconst n = Number(data[0])\n// 在此实现\n',
        cpp: '#include <iostream>\n#include <vector>\n#include <algorithm>\nusing namespace std;\n\nint main() {\n    int n;\n    if (!(cin >> n)) return 0;\n    vector<long long> a(n);\n    for (auto &x : a) cin >> x;\n    // 在此实现\n    return 0;\n}\n',
        java: 'import java.io.*;\nimport java.util.*;\n\npublic class Main {\n    public static void main(String[] args) throws Exception {\n        Scanner sc = new Scanner(System.in);\n        int n = sc.nextInt();\n        long[] a = new long[n];\n        for (int i = 0; i < n; i++) a[i] = sc.nextLong();\n        // 在此实现\n    }\n}\n',
      },
      tests: [
        { id: 'case-01', input: '5\n3 1 2 5 4\n', expected: '1 2 3 4 5\n' },
        { id: 'case-02', input: '4\n-1 0 -5 2\n', expected: '-5 -1 0 2\n' },
        { id: 'case-03', input: '1\n7\n', expected: '7\n', hidden: true },
        { id: 'perf-01', perf: { kind: 'sorted_array', n: 100000, seed: 11 }, hidden: true },
      ],
    },
  },
  '区间求和': {
    type: 'coding',
    topic: 'Coding · 区间求和（ACM）',
    knowledgePointIds: ['算法 · 前缀和'],
    difficulty: 3,
    stem: '从标准输入读入：第一行 n 与 q，第二行 n 个整数，随后 q 行每行 l r（1-based 闭区间）。对每个查询输出区间和，每行一个。1 ≤ n,q ≤ 2e5，|a_i| ≤ 1e9，请用 64 位整数并说明前缀和与边界处理。',
    keyPoints: [
      { point: '前缀和把每次查询降到 O(1)', weight: 0.4 },
      { point: 'prefix[0]=0 与 1-based 下标换算', weight: 0.3 },
      { point: '64 位整数避免溢出', weight: 0.2 },
      { point: '复杂度 O(n+q) 与读入方式', weight: 0.1 },
    ],
    referenceAnswer:
      '前缀和 prefix[0]=0，prefix[i]=prefix[i-1]+a[i-1]；查询 [l,r] 答案为 prefix[r]-prefix[l-1]。总复杂度 O(n+q)。',
    commonMistakes: ['下标差一', '用 32 位整数溢出', '逐个查询导致超时'],
    coding: {
      language: 'python',
      mode: 'stdin',
      starter: 'import sys\n\ndef main():\n    data = sys.stdin.read().split()\n    # 在此实现\n\nif __name__ == "__main__":\n    main()\n',
      starters: {
        python: 'import sys\n\ndef main():\n    data = sys.stdin.read().split()\n    # 在此实现\n\nif __name__ == "__main__":\n    main()\n',
        javascript: 'const lines = require("fs").readFileSync(0, "utf8").trim().split(/\\s+/)\n// 在此实现\n',
        cpp: '#include <iostream>\n#include <vector>\nusing namespace std;\n\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    // 在此实现\n    return 0;\n}\n',
        java: 'import java.io.*;\nimport java.util.*;\n\npublic class Main {\n    public static void main(String[] args) throws Exception {\n        Scanner sc = new Scanner(System.in);\n        // 在此实现\n    }\n}\n',
      },
      tests: [
        { id: 'case-01', input: '5 2\n1 2 3 4 5\n1 3\n2 5\n', expected: '6\n14\n' },
        { id: 'case-02', input: '3 1\n-1 2 3\n1 3\n', expected: '4\n' },
        { id: 'case-03', input: '1 1\n7\n1 1\n', expected: '7\n', hidden: true },
        { id: 'perf-01', perf: { kind: 'range_sum', n: 200000, q: 200000, seed: 42 }, hidden: true },
      ],
    },
  },
}

export const QUESTION_BANK_EN: Record<string, any> = {
  '数据迁移': {
    type: 'project',
    topic: 'Project · Online data migration',
    knowledgePointIds: ['项目经历 · 数据迁移'],
    difficulty: 4,
    stem: 'You mentioned dual writes plus a gradual traffic switch for the online migration. If a record is written to the old store but fails on the new one, how do you make the two sides converge? Do not just say "compensate" — I want the concrete failure path.',
    keyPoints: [
      { point: 'Dual-write ordering plus a local message table makes it recoverable', weight: 0.3 },
      { point: 'Failure path: retry, degrade, dead letter', weight: 0.3 },
      { point: 'Reconciliation plus manual fallback closes the loop', weight: 0.25 },
      { point: 'Consistency level traded against business cost', weight: 0.15 },
    ],
    referenceAnswer:
      'Record the dual-write in a local message table so failures can be replayed; exhausted retries go to a dead letter with alerting; periodic reconciliation detects drift and triggers repair, with manual fallback for records that cannot be repaired automatically.',
    commonMistakes: ['Only describes the happy path', 'No reconciliation', 'Claims eventual consistency without a business bound'],
    coding: undefined,
  },
  'Redis AOF': {
    type: 'fundamentals',
    topic: 'Redis · AOF rewrite',
    knowledgePointIds: ['Redis · AOF 重写'],
    difficulty: 3,
    stem: 'How does Redis avoid blocking the main thread during AOF rewrite, and what should large-memory instances watch out for?',
    keyPoints: [
      { point: 'fork a child process; copy-on-write avoids a full copy', weight: 0.25 },
      { point: 'Incremental writes go to the rewrite buffer and are merged', weight: 0.3 },
      { point: 'Redis 7 multi-part AOF with a manifest', weight: 0.2 },
      { point: 'fork latency and buffer overflow risks on large instances', weight: 0.25 },
    ],
    referenceAnswer:
      'fork a child that holds the snapshot with copy-on-write; the main thread keeps serving writes into the rewrite buffer; the child merges and atomically replaces. Large instances pay page-table copy pauses, and an overflowing rewrite buffer degrades to synchronous writes.',
    commonMistakes: ['Mentions fork but not the buffer', 'Ignores the fork cost on large instances'],
  },
  'MySQL MVCC': {
    type: 'fundamentals',
    topic: 'MySQL · MVCC',
    knowledgePointIds: ['MySQL · MVCC', 'MySQL · 事务隔离'],
    difficulty: 3,
    stem: 'How does InnoDB MVCC implement repeatable read, and what does a long transaction cost you?',
    keyPoints: [
      { point: 'undo version chain plus Read View decides visibility', weight: 0.35 },
      { point: 'Long transactions block purge and bloat undo', weight: 0.3 },
      { point: 'Snapshot read vs current read', weight: 0.2 },
      { point: 'Gap locks under repeatable read', weight: 0.15 },
    ],
    referenceAnswer:
      'Undo version chains plus a Read View give each transaction a consistent snapshot; long transactions hold back purge, bloating undo and lengthening recovery.',
    commonMistakes: ['Confuses snapshot read with locking read', 'No mention of purge'],
  },
  '线程池': {
    type: 'fundamentals',
    topic: 'Concurrency · Thread pool',
    knowledgePointIds: ['并发 · 线程池'],
    difficulty: 3,
    stem: 'Walk me through how a thread pool decides to queue, grow, or reject a task — and how you would tune it for a latency-sensitive service.',
    keyPoints: [
      { point: 'Core threads, then queue, then max threads, then rejection', weight: 0.35 },
      { point: 'Bounded queue plus caller-runs avoids collapse', weight: 0.3 },
      { point: 'Sizing from CPU vs IO-bound work', weight: 0.2 },
      { point: 'Observability: queue depth, rejection rate, latency', weight: 0.15 },
    ],
    referenceAnswer:
      'Tasks fill core threads, then the queue, then grow to max threads, then hit the rejection policy. For latency-sensitive services use a small bounded queue and caller-runs, size by CPU/IO mix, and watch queue depth and rejection rate.',
    commonMistakes: ['Unbounded queue', 'Ignores rejection policy'],
  },
  'CAP': {
    type: 'fundamentals',
    topic: 'Distributed · CAP',
    knowledgePointIds: ['分布式 · CAP'],
    difficulty: 3,
    stem: 'Give me a concrete case where you picked consistency over availability — or the reverse — and how you bounded the damage.',
    keyPoints: [
      { point: 'Partition is unavoidable; choose C or A per operation', weight: 0.35 },
      { point: 'Business-level consistency levels', weight: 0.3 },
      { point: 'Compensation and reconciliation bound the damage', weight: 0.2 },
      { point: 'Latency budget of the chosen trade-off', weight: 0.15 },
    ],
    referenceAnswer:
      'Partitions are a fact, so the choice is per operation: payments favour consistency, feeds favour availability. Bound the damage with idempotency, compensation and reconciliation, and state the latency cost.',
    commonMistakes: ['Treats CAP as a global system label', 'No concrete trade-off'],
  },
}

const CODING_BANK = ['两数之和', '区间求和', 'LRU 缓存', '排序输出']

/** Pick a runnable built-in coding problem (function or stdin mode) by topic or index. */
export function pickCodingQuestion(topic?: string, index = 0, difficulty?: number) {
  const t = String(topic ?? '')
  if (t.includes('LRU') || t.includes('缓存') || t.includes('类')) return QUESTION_BANK['LRU 缓存']
  if (t.includes('排序') || t.includes('sort')) return QUESTION_BANK['排序输出']
  if (t.includes('区间') || t.includes('前缀') || t.includes('stdin') || t.includes('ACM')) return QUESTION_BANK['区间求和']
  if (t.includes('两数') || t.includes('哈希') || t.includes('target')) return QUESTION_BANK['两数之和']
  const want = Number(difficulty)
  if (Number.isFinite(want) && want > 0) {
    const near = CODING_BANK.filter((k) => Math.abs(Number((QUESTION_BANK[k] as any).difficulty ?? 3) - want) <= 1)
    const pool = near.length ? near : CODING_BANK
    return QUESTION_BANK[pool[index % pool.length]]
  }
  return QUESTION_BANK[CODING_BANK[index % CODING_BANK.length]]
}

export function pickQuestion(topic: string, locale = 'zh-CN') {
  if (locale === 'en-US') {
    const bank = QUESTION_BANK_EN
    if (bank[topic]) return { ...bank[topic], locale }
    const key = Object.keys(bank).find((k) => topic.includes(k) || k.includes(topic))
    return { ...(key ? bank[key] : bank['数据迁移']), locale }
  }
  if (QUESTION_BANK[topic]) return QUESTION_BANK[topic]
  const key = Object.keys(QUESTION_BANK).find((k) => topic.includes(k) || k.includes(topic))
  return key ? QUESTION_BANK[key] : QUESTION_BANK['数据迁移']
}
