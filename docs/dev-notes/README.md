# 开发笔记（dev-notes）

> **这份文档解决什么问题**
>
> 记录每个功能模块在**编码过程中实际遇到的疑难问题、关键决策、易错点与改进点**。
> 它回答的是「**这行代码为什么长这样**」，而不是「这行代码做了什么」——
> 后者看代码本身和 [Apifox 接口集合](../apifox/) 就够了。
>
> **与 `docs/superpowers/specs/` 的区别**：spec 记录**计划中的设计**，
> 本目录记录**落地时的真实情况**（包括计划落空、被现实推翻的部分）。
> 两者不一致时，**以本目录为准**。

---

## 记录方式（增量追加）

**只为值得沉淀的内容写笔记**，不是每次修改都记录。判定标准见 `.agents/skills/dev-notes/SKILL.md`：

```
新功能模块 / 架构变更 / 有取舍的技术决策 / 隐蔽的坑  → 新增 <模块>.md
已有模块的增量经验                                  → 追加到该模块文件
纯 UI 样式、文案、按规范走的常规改动                → 不记录，commit message 说清
```

理由：只有**正在写这段代码时**才清楚真正的坑在哪、为什么这么选。
事后回看代码补写的"注意事项"，往往变成泛泛而谈的正确废话。

---

## 已有记录

| 文件 | 类型 | 完成时间 | 核心看点 |
| :--- | :--- | :--- | :--- |
| [rag-pipeline.md](./rag-pipeline.md) | 功能模块 · RAG 索引与检索管线 | 2026-09-19 | **kNN 必然返回 topK 条**；IK 装了≠生效；原生 RRF 需商业 license；换模型必须重索引 |
| [reference-project-alignment.md](./reference-project-alignment.md) | 方法论 · 与参考项目 `knowledge-hub-backend` 的对照策略 | 2026-09-19 | **三层判断法（模式照搬 / 实现可换 / 缺陷必改）**；服务刻意同名保可对照性；分叉必须登记防漂移；收尾三件套 `typecheck + test + lint` 缺一不可（build 不含 spec 查不出测试类型错） |
| [async-reindex-pipeline.md](./async-reindex-pipeline.md) | 功能模块 · 异步重建索引管线（阶段二） | 2026-09-19 | **`new Queue()` 连不上也返回实例**（接口会假装可用）；连接错误刷屏需节流；实测证明单次发布不慢，故采用方案 B |
| [search-index.md](./search-index.md) | 功能模块 · 文档级搜索索引（ES `kh_document`） | 2026-09-20 | **两条索引可用性要分开判定**；同步 vs 异步按「单篇耗时」分层而非二选一；ES 需显式指定 IK 分词器 |
| [kg-graph.md](./kg-graph.md) | 功能模块 · KG 知识图谱（LLM 抽取 + Neo4j） | 2026-09-20 | **实测揪出三个真 bug**：先截断后校验误杀关系、跨块关系补不回、同形异码（⼯ U+2F2F）；单块抽取实测 19~57s，KG 必须异步 |
| [storage-single-postgres.md](./storage-single-postgres.md) | 功能模块 · 存储切换（PG+Mongo → 单 PG） | 2026-09-20 | **em.update() 不更新 @UpdateDateColumn**；并行 Edit 同一文件会互相覆盖；为一个集合养一整套数据库得不偿失 |
| [document-review-status.md](./document-review-status.md) | 功能模块 · 文档审核与四状态流转 | 2026-09-24 | **索引唯一入口是 Published**；审核流水与状态同事务、索引放事务外（失败可用 reindex 兜底）；待审唯一性必须下沉到部分唯一索引 |
| [kh-icons.md](./kh-icons.md) | 功能模块 · kh-icons 图标体系接入 | 2026-11-12 | **≤16px 必须开 `compact`**（small 变体 + 描边 2.1，否则 0.93px 亚像素发灰）；AntD Menu iconSize=fontSize=14；过程条节点换图标按中心重算坐标；`extFromName` 未知回退 md 导致图片被标成 MD |
| [dashboard-metrics.md](./dashboard-metrics.md) | 功能模块 · 首页仪表盘与可观测性（浏览埋点 + 审计日志） | 2026-11-12 | **ECharts 容器不能随 loading 卸载**（React removeChild 崩溃白屏）；统计接口必须复用 `applyVisibility`，否则数量侧信道泄露私有文档；文档总数 = 分类合计同源；软删文档计数坑 |
| [image-document-parser.md](./image-document-parser.md) | 功能模块 · 图片文档多模态解析（VLM Qwen3.8-Flash） | 2026-09-24 | **VLM vs PaddleOCR**；Base64 避开内网访问壁垒；`VLM_API_KEY` 严格隔离；单测 Mock 保证 **0 Token 消耗** |
| [document-import-mineru.md](./document-import-mineru.md) | 功能模块 · 文档导入（MinerU 扫描件 + 持久化异步任务） | 2026-10-28 | **云端 MinerU 是 HTTP 服务**；扫描件显式 OCR；POST 无幂等键不可盲目重提；资源加密 + 鉴权读取；上下文保留完整块 |
| [dual-storage-mode.md](./dual-storage-mode.md) | 功能模块 · 对象存储双模式（阿里云 OSS 与本地 RustFS） | 2026-09-24 | **零额外依赖（复用 S3 SDK）**；Virtual-Hosted 规范直链与 CDN；门面路由与历史代理兼容 |
| [authentication.md](./authentication.md) | 功能模块 · 用户鉴权（JWT 双令牌 + 全局守卫） | 2026-09-25 | **双令牌独立密钥**；登出吊销 Redis 黑名单（ioredis v6 无 waitUntilReady）；全局守卫「最小标注」原则；审核人从令牌取，不信前端 |
| [queue-task-status.md](./queue-task-status.md) | 功能模块 · 队列任务状态查询（`GET /tasks/:taskId`） | 2026-09-28 | **`removeOnComplete: true` 会让「查完成任务」永远 404**；Redis 断连时 getJob 无限挂起必须加超时；jobId 全局唯一 → 两队列各查一次先命中先用 |
| [user-module.md](./user-module.md) | 功能模块 · 用户模块完善（邮箱激活 / 重置密码 / 用户角色管理） | 2026-09-28 | **fail-open 与 fail-closed 按功能性质分流**（验证类 503 绝不放行）；激活 token 双键互指防旧链接复活；TTL 反推 60s 冷却省一个键；发信失败必须回滚 Redis 态 |
| [rbac.md](./rbac.md) | 功能模块 · RBAC 权限系统 + 团队组织架构（feat-v9） | 2026-09-30 | **权限码要生效就不能再叠 @Roles**（细粒度权限码防架空）；`@Public` + 类级角色声明会让公开接口 403；绑定必须事务化；权限 ID 校验的去重陷阱 |
| [rag-rerank-and-chat.md](./rag-rerank-and-chat.md) | 功能模块 · RAG 精排与 AI 对话引用溯源（feat-v11） | 2026-09-30 | **rerank 永远不能搞挂检索**（四层降级全返 null 回退 RRF）；精排放 PG 兜底后不浪费额度；sources 抽 `[n]` 只返被引用条目；vitest 不做类型检查，构造函数加参 spec 编译错照样绿 |
| [kg-overview-and-cors.md](./kg-overview-and-cors.md) | 功能模块 · 全景图谱与跨域配置（feat-v12） | 2026-10-04 | **CORS 白名单防御**；图谱路由收敛 `/kg`；Cypher tags 持久化与 Neo4j 时间格式统一；异常可观测不吞错 |
| [chat-sessions.md](./chat-sessions.md) | 功能模块 · AI 对话会话持久化（feat-v13） | 2026-10-07 | **落库尽力而为**（回答已生成就不因存储故障丢失）；越权与不存在统一 404；外键 CASCADE 就不用应用层重复防御；标题自动生成只覆盖默认名 |
| [ai-streaming.md](./ai-streaming.md) | 功能模块 · AI 流式对话（SSE + useChat，feat-v14） | 2026-10-09 | **toUIMessageStream 要关 sendStart/Finish** 防双发；DTO 必须放行 useChat 附加字段否则 400；百炼思考内容要流上原位改写；vite 代理必须 timeout:0 |
| [account-activation-governance.md](./account-activation-governance.md) | 功能模块 · 账号激活治理（重发激活邮件 / 未激活账号过期清理） | 2026-10-05 | **公开端点凭密码证明归属**防邮件轰炸；TTL 反推冷却、发信失败回滚 token；清理前核对所有 `email_verified=0` 写入点防误删；QueryBuilder update 需手动带 `updatedAt` |
| [document-visibility.md](./document-visibility.md) | 功能模块 · 文档检索可见性控制（feat-v15 / T6） | 2026-11-29 | **检索去豁免（`retrieve` vs `manage`）**；管理员特权查阅 5 入口写 `admin_view_private`；ES 过滤挂 filter 上下文；Cypher 沿 MENTIONS 穿透 |
| [llm-usage-quota.md](./llm-usage-quota.md) | 安全与成本 · 统一模型层、注入隔离与 Token 配额（T2–T4） | 2026-11-29 | **`ConfigService` DI 忌用联合类型**；XML 闭合标签转义；流式 usage 默认关并用本地估算兜底；Redis Lua `INCRBY+TTL` 配额与限流 |
| [review-scope.md](./review-scope.md) | 安全与流程 · 按团队/分类限定审核范围（T5） | 2026-11-29 | **独立 `ReviewScopeModule` 破环依赖**；全角色禁止自审；内存建树 BFS 展开子孙节点；无匹配审核人进管理员兜底队列 |
| [chat-memory.md](./chat-memory.md) | 功能模块 · 对话记忆与检索改写（feat-v16，feat-v22 加固） | 2026-11-09 | **覆盖写会丢并发轮次**→改 List 追加；条数管不住长回答，需 token 预算双闸；user 层永久累积必须设注入上限；Mem0 `delete` 不校验归属；`deleteAll` 无法只删 runId 为空 |
| [mem0-selfhost.md](./mem0-selfhost.md) | 基础设施 · Mem0 自托管契约验证（feat-v22） | 2026-11-09 | **`AND` 组合过滤是唯一静默出错项**（不支持会把长期画像当会话上下文）；10 条能力逐条给判据；切换前必跑 `test/manual/mem0-contract.md` |
| [agentic-rag.md](./agentic-rag.md) | 功能模块 · Agentic RAG（feat-v17） | 2026-10-24 | **路由 fail-closed、评估 fail-open**；不切题命中必须在数据层清空；检索上限用闭包计数；内部结构化输出必须隔离 callbacks；多段 `data-sources` 取最后一个非空 |
| [web-search-fallback.md](./web-search-fallback.md) | 功能模块 · 联网搜索多提供商降级 | 2026-10-24 | **按配置顺序逐个尝试**；只启用有 Key 的提供商；错误才降级、空结果不降级；双失败返回合并错误；前端展示实际 provider |
| [graph-rag.md](./graph-rag.md) | 功能模块 · Graph RAG（图谱进对话，feat-v18） | 2026-10-25 | **实体匹配禁 CONTAINS**（短词必命中长标题）；Neo4j session 非并发安全；`parallel_tool_calls` 要显式开；图谱空命中不等于库里没有；关系必须写 `sourceChunkIds` 严格溯源；mention 边超阈值降级；力导图 layoutAnimation 不能关 |
| [langfuse-agent-eval.md](./langfuse-agent-eval.md) | 功能模块 · LangFuse 观测与 Agent 评测（feat-v19） | 2026-10-26 | **自动 callback 无法脱敏**，默认关闭正文时不挂；全轮次 attempts 才能区分首轮与改写效果；工具指标要 success/useful 分开；评测不读记忆；权限结论不能用管理员 |
| [document-categories.md](./document-categories.md) | 功能模块 · 文档分类（feat-v21） | 2026-10-29 | 只加一个 `document:category` 权限码，树复用 `document:list`；环检测与删除守卫必须在服务端；分类名批量回填防 N+1 |
| [document-versions.md](./document-versions.md) | 功能模块 · 正文历史版本（feat-v21） | 2026-10-29 | 版本号沿用正文 `version`；首改补记旧稿；正文与快照同事务；列表不返正文；导入链路也要记 v1；审核中禁止回滚 |
| [document-engagement.md](./document-engagement.md) | 功能模块 · 点赞 / 收藏 / 评论（feat-v21） | 2026-10-29 | 计数与互动行同事务 + 行锁；`getManyAndCount` 配非实体 join alias 排序会炸，收藏列表改 raw 分页 + 回表；评论只做一层回复 |
| [document-sharing.md](./document-sharing.md) | 功能模块 · 文档分享链接（feat-v21） | 2026-10-29 | 创建必须校验写权限（严防未授权越权生成公开链接）；带密码预览不返回标题；私有图片改短期 HMAC 签名 URL；密码失败 Redis 限流 10 次/10 分钟，Redis 挂了 fail-closed |
| [notifications.md](./notifications.md) | 功能模块 · 站内通知（feat-v21） | 2026-10-29 | 通知尽力而为不回滚主流程；广播 500 条分批 + 接收人远程搜索；点赞未读通知去重；角标轮询 + 本地事件；顺手修 `/users/page` 的 list→items 契约 |
| [database-migrations.md](./database-migrations.md) | 基础设施 · TypeORM 迁移体系 | 2026-10-22 | **基线迁移要"探测已存在就只登记不执行"**；空卷快照冻结、结构演进只走 migrations；部分唯一索引承接 outbox 合并 |
| [index-outbox.md](./index-outbox.md) | 功能模块 · 索引失败补偿与可见性巡检 | 2026-10-22 | **补偿走 PG 轮询而不是队列**（队列挂了也要能补）；部分唯一索引 + ON CONFLICT 合并待办；巡检以写代检、失败入 outbox |
| [health-check.md](./health-check.md) | 功能模块 · 存活 / 就绪探针 | 2026-10-22 | **存活不查依赖、就绪才查**；必需/可选依赖分别对应 503 与 degraded；探测必须带超时；拦截器状态码要在 handler 之后读 |

---

## 新增一个模块记录时的约定

1. **文件名用功能模块名**（小写连字符），一个模块一个文件；不要把所有模块塞进一个文件，
   也不要把单个模块拆得过碎（按模块，不按子步骤）。
2. **标注来源**，便于后来者判断可信度：
   - **【实录】**：实际遇到并定位的问题，附真实报错信息与验证方法
   - **【易错】**：提炼出的风险点，尚未踩坑但值得预防
   - 不要把推测写成既成事实
3. **每条尽量写全**：现象 → 原因 → 解法 → **如何验证**。缺了「如何验证」价值大打折扣。
4. **涉及架构设计与重构演进**，写清技术决策理由与前后收益对比。
5. 文件开头写清**模块覆盖范围与对应代码路径**，结尾写**已知局限与后续待办**。
