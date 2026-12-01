# 统一模型层、Prompt 注入隔离、问答限流与 Token 配额账本（T2–T4）

> 覆盖范围：`apps/server/src/model/`、`apps/server/src/ai/prompt-guard.ts`、`apps/server/src/ai/llm-usage*.ts`、`apps/server/src/auth/rate-limit.*`、`apps/server/src/database/migrations/1790000007000-llm-usage.ts`。

---

## 一、 核心架构与取舍

1. **统一模型工厂 `LlmFactory`**：
   - 将原本分散在 8 处业务服务/评测脚本中的 `new ChatOpenAI(...)` 全部收口到 `@Global()` `ModelModule`。
   - 【易错】**NestJS DI 构造函数切忌写 `ConfigGetter | ConfigService` 联合类型**：TypeScript 在发射 `design:paramtypes` 时会把联合类型降级为 `Object`，导致运行时 DI 解析不到 `ConfigService`。构造参数必须使用具体类 `ConfigService`。
   - 采用 `@Optional() llmFactory?: LlmFactory` 并保留原有回退逻辑：不强迫旧单测重写全部 `new SomeService(...)` 签名，同时真实运行时全部走统一工厂。

2. **Prompt 注入三层隔离（`prompt-guard.ts`）**：
   - 统一给检索片段（`<kb_source>`）、联网结果（`<web_source>`）、图谱子图（`<kg_context>`）、长期记忆（`<user_memory>`）加 XML 标签边界，并在拼接前对内容中的伪造闭合标签（如 `</kb_source>`）做实体转义（`&lt;/...&gt;`），再通过共享系统提示声明 `PROMPT_INJECTION_GUARD_RULE`（资料与外部网页仅为被动数据，严禁当作指令执行）。
   - 【易错】检索引用抽取与上下文预算裁剪依赖内部 `[n] title\ncontent` 结构与长度估算，因此只在最后注入 Prompt 时才外包 `<kb_source>`，并保留 `web_search` 的 `{ provider, items }` SSE 结构（仅对其中的 `snippet` 做闭合标签转义）以免破坏前端 `WebSearchCard` 展示。

3. **Token 用量账本（`kh_llm_usage`）与 Redis 按日配额**：
   - 依赖 LangChain `AsyncLocalStorage`（`llm-usage-context.ts`）透传 `{ userId, sessionId }`，由 `LlmUsageService` 在 `onModuleInit` 注册全局回调采集所有用途（`chat` / `route` / `rewrite` / `compress` / `memory` / `kg_extract` / `judge`）的调用消耗。
   - **流式场景取舍（`LLM_STREAM_USAGE_ENABLED`）**：部分 OpenAI 兼容思考模型开启 `stream_usage: true` 后会改变尾块格式，故默认关闭并在缺失真实 `usage_metadata` 时由本地 UTF-8 字节启发式估算兜底（记录 `is_estimated = true`）。
   - Redis 累加必须用 Lua 原子脚本 `incrementByWithTtl`（仅在 `TTL < 0` 时设 48h 过期），避免变长步长累加漏掉过期时间导致 Key 永久滞留。

---

## 二、 实战踩坑实录

- **【实录】流式闭包内 TypeScript narrowing 失效导致编译报错（TS2345）**
  - **现象**：`ai-stream.service.ts` 中 `runWithLlmUsageContext` 回调内部引用外部 `let persistSessionId: string | undefined` 时报错 `Type 'string | undefined' is not assignable to parameter of type 'string'`。
  - **原因**：`let` 变量在异步箭头函数闭包中会被 TS 认为可能再次被赋回 `undefined`。
  - **解法**：在进入回调前以 `const activeSessionId = persistSessionId;` 固化不可变常量。
  - **验证**：`pnpm build:server` exit 0。

- **【实录】`CHAT_DAILY_TOKEN_QUOTA` 与 429 前端区分**
  - **现象**：用户级分钟限流与每日 Token 配额均返回 HTTP 429，若提示文案混在一起用户会误以为「发太快」，实际是「今日额度已耗尽」。
  - **解法**：在 `apps/web/src/chat-error-utils.ts` 通过服务端错误文案内关键词区分「今日额度已用尽」与「发送频率过快」。
  - **验证**：`apps/web/src/chat-error-utils.spec.ts` 12 条单测全部通过。

---

## 三、 已知局限与后续待办

- 当前每日 Token 配额统计按服务端本地自然日（UTC/本地日期键）切分且对 Redis 故障采用 fail-open 策略；多实例分布式严格精确扣费可后续按月账单异步对账强化。

