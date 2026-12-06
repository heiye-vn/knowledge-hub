<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Knowledge Hub 企业级知识库与溯源 AI 问答工作台：多格式文档解析、审核流转、三级权限控制、双路混合检索、Neo4j 知识图谱与带原文引用的流式问答" />
</p>

<p align="center">
  <a href="#工作台界面">工作台界面</a> ·
  <a href="#系统架构">系统架构</a> ·
  <a href="#本地启动">本地启动</a> ·
  <a href="#工程实践">工程实践</a> ·
  <a href="#常用命令">常用命令</a>
</p>

**Knowledge Hub** 是一套面向企业私有部署的全栈 RAG 知识库与智能问答系统。它将 PDF、Office 文档、Markdown 与图片统一解析沉淀为结构化知识，在公开 / 团队 / 个人三级可见性与审核职责分离约束下，融合 Elasticsearch 混合检索与 Neo4j 知识图谱，输出带 `[n]` 切块级原文溯源的流式 AI 回答。

<p align="center">
  <img src="./assets/readme/showcase-wall.png" width="100%" alt="Knowledge Hub 真实工作台全景预览：包含带引用卡片的 AI 智能问答、Neo4j 知识图谱全景统计，以及多格式文档管理与异步导入面板" />
</p>

---

<a id="工作台界面"></a>

<p align="center">
  <img src="./assets/readme/section-01-showcase.svg" width="100%" alt="01 核心工作台与真实界面：从多格式文档入库、混合搜索、Neo4j 图谱到带原文引用溯源的流式 AI 问答" />
</p>

### 能力矩阵

| 模块 | 核心能力 |
| :--- | :--- |
| **文档摄取** | 支持 PDF、DOCX、PPTX、XLSX、TXT、Markdown 解析（可选 MinerU 增强版面解析）与图片 VLM 多模态识别；原文件支持阿里云 OSS 与本地 RustFS 双驱动 |
| **文档管理** | 在线编辑、分类与标签、版本历史与回滚、点赞 / 收藏 / 评论互动、免登录分享链接、作者归属转移；元数据与正文分表存储 |
| **审核与治理** | 草稿 → 待审核 → 已发布 → 已归档全生命周期流转；支持按团队/分类配置审核域（Review Scope）与职责分离（SoD，禁止自审） |
| **混合检索** | 块级索引 `kh_chunk` + 文档级索引 `kh_document`；权限前置过滤 + kNN 向量与 IK 中文 BM25 双路召回 + 应用层 RRF 融合 + Rerank 精排 |
| **Agentic 问答** | SSE 流式输出、自动意图路由、多轮查询改写、知识库 + 图谱 + `web_search` 按需调度、Mem0 长期记忆治理、行内 `[n]` 切块原文定位 |
| **知识图谱** | LLM 抽取 10 类知识实体与 12 类语义关系并写入 Neo4j；支持全景骨架、范围切片、单篇下钻、1–2 跳子图展开与原文片段溯源 |
| **权限与通知** | JWT 双令牌、RBAC 权限码树、多级团队组织架构、公开 / 团队 / 个人三级可见性；支持邮箱激活、密码重置、站内通知与公告广播 |
| **异步与可观测** | BullMQ 处理导入、索引重建与图谱构建；`kh_index_outbox` 自动补偿与可见性定时巡检；集成 Langfuse Tracing 与 RAG / Memory 评测脚本 |

### 功能界面实拍

以下界面均截取自运行中的当前前端工作台（`1680×960` 桌面视图），采用公开的「版本发布与研发规范」示例数据渲染，不含任何私有或内部文档。

#### AI 智能问答与原文溯源

自动识别问题意图并在当前用户权限范围内调度知识库与图谱检索，回答正文内联标注 `[1][2][3]` 引用角标，底部展示对应切块摘要并支持直达原文定位，同时保留「查原文」纯检索入口。

<p align="center">
  <img src="./assets/readme/screenshots/ai-chat.png" width="100%" alt="AI 智能问答页面：左侧显示历史会话列表，右侧展示带 [1][2][3] 内联引用角标的回答正文及 3 张原文切块引用卡片" />
</p>

#### 多格式文档管理与异步导入

支持拖拽上传多格式文件与在线新建文档，列表集中呈现文件类型、分类、作者、发布状态与三级可见范围，右侧实时追踪后台 BullMQ 解析进度与任务状态。

<p align="center">
  <img src="./assets/readme/screenshots/documents.png" width="100%" alt="文档管理页面：展示多格式文档列表、已发布/待审核/草稿状态与公开/团队可见性标签，右侧实时显示后台导入任务队列" />
</p>

#### Neo4j 知识图谱全景与统计

按「全部可见 / 公开知识库 / 团队空间 / 我的文档」动态切片展示文档与知识实体关联网络，支持力导向与环形布局切换，右侧汇总入图覆盖率、10 类实体占比与热门知识点排行。

<p align="center">
  <img src="./assets/readme/screenshots/knowledge-graph.png" width="100%" alt="知识图谱页面：左侧为文档导航，中央为带中文关系标注的力导向图谱画布，右侧展示节点规模、实体类型环形图与热门知识点 TOP 5" />
</p>

#### 全文搜索与中文高亮

基于 Elasticsearch IK 中文分词对已发布且有权限的文档执行相关性排序，在标题与正文片段中高亮匹配词，并直接呈现发布状态、可见范围与标签元数据。

<p align="center">
  <img src="./assets/readme/screenshots/search.png" width="100%" alt="全文搜索页面：搜索关键词「发布」后按相关性排序，高亮标题与正文匹配片段，并展示已发布状态、公开/团队可见性与标签" />
</p>

#### 审核工作台与职责分离（SoD）

审核员仅处理所辖团队或分类审核域内的待审任务；系统自动识别本人提交的文档并标记「不可自审」，对暂无匹配审核员的任务给出提示，保障知识上线前的合规把关。

<p align="center">
  <img src="./assets/readme/screenshots/reviews.png" width="100%" alt="审核工作台页面：展示待审核文档队列、所属团队与分类，其中本人提交文档标记不可自审，无匹配审核范围的任务显示提示标签" />
</p>

---

<a id="系统架构"></a>

<p align="center">
  <img src="./assets/readme/section-02-architecture.svg" width="100%" alt="02 系统架构与核心链路：元数据与正文分表单事务、应用层 RRF 双路融合与 Outbox 异步补偿" />
</p>

<p align="center">
  <img src="./assets/readme/architecture.svg" width="100%" alt="Knowledge Hub 系统架构图：展示 React 19 前端、NestJS 12 后端、四阶段知识闭环以及 PostgreSQL、Elasticsearch、Neo4j、Redis BullMQ、对象存储与 AI 模型基础设施" />
</p>

### 四阶段核心链路

1. **文档摄取解析**：上传原文件至 OSS / RustFS → BullMQ 队列触发解析（PDF / Office / Markdown / VLM 图片识别）→ PostgreSQL 单事务写入 `kh_document` 元数据与 `kh_document_content` 正文。
2. **审核发布建索**：草稿经审核发布后生成文本切块与 Embedding，写入 `kh_chunk` 与 `kh_document` 双索引，同时入队 Neo4j 知识图谱抽取任务；写入异常自动落入 `kh_index_outbox` 由后台补偿。
3. **权限混合召回**：以统一可见性规则前置过滤 → Elasticsearch kNN 向量与 IK BM25 双路召回 → 应用层 RRF 融合与 Rerank 精排 → 回查 PostgreSQL 剔除已删除或已下架文档。
4. **Agentic 溯源问答**：意图识别与多轮查询改写 → 按需调度知识库、知识图谱与联网检索 → 结合 Mem0 长期记忆流式输出 SSE 回答 → 前端渲染 `[n]` 引用角标与原文切块卡片。

### 技术栈

| 层次 | 关键技术 |
| :--- | :--- |
| **前端** | React 19、Ant Design 6、React Router 7、Vite 8、AI SDK (`@ai-sdk/react`)、ECharts 6 |
| **后端** | NestJS 12、TypeScript（原生 ESM）、TypeORM、Vitest、Oxlint |
| **关系库** | PostgreSQL 16（`kh_document` 元数据与 `kh_document_content` 正文 1:1 分表） |
| **检索** | Elasticsearch 8.17、IK 中文分词、`dense_vector` kNN、BM25、应用层 RRF、Rerank |
| **图谱** | Neo4j（`Document → Chunk → Entity → RELATED_TO`，10 类实体 / 12 类关系） |
| **异步与存储** | Redis 7 + BullMQ（导入 / 重建 / 建图队列）；阿里云 OSS / 本地 RustFS（S3 兼容） |
| **模型与可观测** | LangChain、OpenAI 兼容接口（Chat / Embedding / Rerank / VLM）、Mem0、Langfuse + OpenTelemetry |
| **本地编排** | Docker Compose（PostgreSQL、Elasticsearch、Kibana、Redis、RustFS、Neo4j、MailHog） |

---

<a id="本地启动"></a>

<p align="center">
  <img src="./assets/readme/section-03-quickstart.svg" width="100%" alt="03 本地启动与配置指南：Docker Compose 编排基础设施、TypeORM 迁移与前后端热更新启动" />
</p>

### 环境要求

- **Node.js**：推荐 `24.15.0` 或更新的 `24.x` 版本
- **pnpm**：`10.7.0`（与根目录 `package.json` 的 `packageManager` 字段一致）
- **Docker Desktop**：用于运行本地依赖容器

### 快速启动

```bash
# 1. 安装依赖
pnpm install

# 2. 准备后端环境变量（应用读取 apps/server/.env，而非根目录 .env）
cp apps/server/.env.example apps/server/.env

# 3. 启动本地基础设施（PG / ES / Redis / RustFS / Neo4j / MailHog 等）
pnpm docker:up

# 4. 执行全部待运行数据库迁移（首次启动与拉取新迁移后均需执行）
pnpm migration:run

# 5. 启动后端服务（watch 模式）
pnpm dev:server

# 6. 另开终端启动前端工作台
pnpm dev:web
```

> 资源受限时，可仅启动核心运行依赖，跳过 pgAdmin 与 Kibana：
>
> ```bash
> docker compose up -d postgres es redis rustfs neo4j mailhog
> ```

### 本地访问地址

| 服务 | 地址 | 默认凭据 / 说明 |
| :--- | :--- | :--- |
| 前端工作台 | http://localhost:5173 | Web 管理与问答界面 |
| 后端 API | http://localhost:3000 | REST + SSE 接口 |
| 存活 / 就绪探针 | http://localhost:3000/health · `/health/ready` | 就绪探针真实探测 PG / Redis / ES / Neo4j |
| pgAdmin | http://localhost:7588 | `admin@admin.com` / `admin` |
| Kibana | http://localhost:7561 | Elasticsearch 索引管理 |
| Neo4j Browser | http://localhost:7574 | `neo4j` / `12345678` |
| RustFS Console | http://localhost:7501 | `rustfsadmin` / `rustfsadmin` |
| MailHog | http://localhost:7585 | 本地测试邮件收件箱 |

<details>
<summary><strong>展开查看详细配置与运行边界说明</strong></summary>

- **环境变量位置**：应用配置统一位于 [`apps/server/.env`](apps/server/.env.example)；根目录 `.env` 仅用于 `docker-compose.yml` 挂载卷路径配置，应用进程不会读取。
- **无 Key 降级启动**：未配置 `EMBEDDING_API_KEY` / `LLM_API_KEY` 时应用仍可正常启动，文档 CRUD 与管理功能可用，RAG 召回与 AI 问答自动降级。
- **审核与注册默认项**：本地开发默认 `DOCUMENT_REQUIRE_APPROVAL=true`（发布需审核）且 `REQUIRE_EMAIL_VERIFICATION=false`（注册即启用），可按需在 `apps/server/.env` 调整。
- **迁移与快照分离**：表结构变更统一通过 `apps/server/src/database/migrations/` 下的 TypeORM 迁移管理；`init-scripts/postgresql/01-init.sql` 仅作为空数据卷的冻结引导快照，不再追加表或列。`pnpm migration:run` 在空库与存量库上均幂等；如需启动时自动补齐迁移，可配置 `DB_MIGRATIONS_RUN=true`（生产环境仍建议部署前显式执行）。
- **探针、补偿与巡检**：`/health/ready` 单次探测超时由 `HEALTH_CHECK_TIMEOUT_MS` 控制（默认 `1500ms`）；ES / Neo4j 写入失败落入 `kh_index_outbox`，按 `INDEX_OUTBOX_SCAN_INTERVAL_MS`（默认 `60s`）指数退避重试，达到 `INDEX_OUTBOX_MAX_ATTEMPTS` 后标记 `dead`；可见性巡检默认每 `30` 分钟（`VISIBILITY_PATROL_INTERVAL_MS`）全量校正已发布文档的 ES 与 KG 可见性，可通过 `VISIBILITY_PATROL_ENABLED=false` 关闭定时调度并保留管理员手动触发。

</details>

---

<a id="工程实践"></a>

<p align="center">
  <img src="./assets/readme/section-04-engineering.svg" width="100%" alt="04 工程实践、目录与常用命令：跨存储权限收敛、职责分离审核、测试与评测脚本" />
</p>

### 关键工程实践

- **单 PostgreSQL 事务与冷热分表**：文档元数据（`kh_document`）与正文（`kh_document_content`）同库单事务写入，消除跨库双写补偿，同时避免列表查询拖出大字段。
- **跨存储权限单一事实源**：公开 / 团队 / 作者三级可见性规则集中收敛，统一作用于 PostgreSQL、两套 Elasticsearch 索引与 Neo4j 图谱，配合可见性巡检与存量回填防止越权泄露。
- **审核域与职责分离（SoD）**：审核权限按团队/分类作用域细分，强制禁止作者自审，同时限制管理角色越权代审，审核历史与正文共享同一可见性口径。
- **应用层 RRF 与回查兜底**：绕开 Elasticsearch 免费版原生 RRF 限制，在应用层融合 kNN 与 BM25 并保留原始分数便于调优；召回结果回查 PostgreSQL 存活状态，拦截已删除或已下架文档。
- **异步解耦与索引自愈**：文档解析、批量重建与图谱抽取走 BullMQ 并配置指数退避；ES / Neo4j 写入失败写入 `kh_index_outbox` 持续重试，非核心依赖不可用时不阻断服务启动。
- **测试、评测与笔记沉淀**：前后端均配备 Vitest 单元测试（默认单测不依赖外部基础设施），另提供 RAG 与 Mem0 长期记忆专项评测脚本；设计决策与排障记录持续沉淀于 [`docs/dev-notes/`](docs/dev-notes/README.md)。

### 目录结构

```text
knowledge-hub/
├── apps/
│   ├── server/src/
│   │   ├── ai/            # Agentic 问答、SSE 流式输出、查询改写、短期/长期记忆与评测
│   │   ├── audit/         # 操作审计日志
│   │   ├── auth/          # JWT 双令牌、激活、密码重置、限流与守卫
│   │   ├── database/      # 实体清单、共享配置、TypeORM 迁移与 CLI
│   │   ├── document/      # 文档 CRUD、多格式解析、版本历史、互动、分享与审核流转
│   │   ├── health/        # 存活 / 就绪探针与多依赖探测
│   │   ├── indexing/      # kh_index_outbox 补偿队列、重试 Worker 与可见性巡检
│   │   ├── kg/            # LLM 实体关系抽取、Neo4j 建图与子图溯源
│   │   ├── mq/            # BullMQ 队列定义与异步任务状态查询
│   │   ├── notification/  # 站内通知与管理员公告广播
│   │   ├── observability/ # Langfuse Tracing 与 OpenTelemetry 接入
│   │   ├── rag/           # 文档分块、Embedding、双路混合检索与 Rerank
│   │   ├── review-scope/  # 审核域（团队 / 分类）配置与匹配校验
│   │   ├── search/        # 文档级 Elasticsearch 全文检索与高亮
│   │   ├── storage/       # 阿里云 OSS / 本地 RustFS 双存储驱动
│   │   ├── team/          # 团队组织树与成员管理
│   │   └── user/          # 用户、RBAC 角色与权限码
│   └── web/src/
│       ├── pages/         # 概览、文档、版本、搜索、问答、图谱、记忆、分享与后台治理
│       ├── components/    # 品牌标识、引用卡片、原文溯源抽屉、力导向图谱与导入面板
│       └── api/           # 接口封装与 401 无感刷新
├── assets/readme/         # README 视觉资产与实拍界面截图
├── design/                # 品牌标识规范（Open Codex）与专属图标库（kh-icons）
├── docs/
│   ├── dev-notes/         # 模块实现笔记、架构权衡与踩坑记录
│   └── apifox/            # Postman Collection v2.1 接口集合
├── init-scripts/postgresql/01-init.sql
├── docker-compose.yml
└── package.json
```

<a id="常用命令"></a>

### 常用命令

所有脚本统一在仓库根目录通过 `pnpm` 执行：

| 命令 | 说明 |
| :--- | :--- |
| `pnpm dev:server` / `pnpm dev:web` | 启动后端（watch）/ 前端开发服务 |
| `pnpm build:server` / `pnpm build:web` | 构建后端 / 前端产物 |
| `pnpm test:server` / `pnpm test:web` | 运行后端 / 前端 Vitest 单元测试（不依赖外部服务） |
| `pnpm typecheck:server` / `pnpm typecheck:web` | 后端 / 前端 TypeScript 类型检查 |
| `pnpm --filter @knowledge-hub/server lint` | 后端 Oxlint 规范检查 |
| `pnpm --filter @knowledge-hub/server test:e2e` | 运行 E2E 与真实 LLM 集成测试（需基础设施，消耗 token） |
| `pnpm eval:rag` / `pnpm eval:memory` | 运行 RAG 召回与长期记忆评测实验 |
| `pnpm migration:run` | 执行全部待运行数据库迁移（幂等） |
| `pnpm migration:show` / `pnpm migration:revert` | 查看迁移状态 / 回滚最近一个迁移 |
| `pnpm docker:up` / `pnpm docker:down` / `pnpm docker:ps` / `pnpm docker:logs` | 管理本地 Docker Compose 基础设施 |

---

<p align="center">
  <a href="https://github.com/oil-oil/beautify-github-readme">
    <img src="./assets/readme/made-with-beautify.svg" width="300" alt="README made with beautify-github-readme" />
  </a>
</p>
