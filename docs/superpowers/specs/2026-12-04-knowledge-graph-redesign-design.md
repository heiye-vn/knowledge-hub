# Knowledge Hub 知识图谱重设计规格与交接说明

- **日期**：2026-12-04
- **状态**：设计已确认（待新会话落地实施）
- **前置背景**：本会话已修复 `docker-compose.yml` 中 Neo4j 镜像版本降级死循环（固定为 `neo4j:2026.08.1`）、解耦 `DocumentService.buildIndexes` 中 RAG 失败阻断全文检索与 KG 入队的级联问题，并修复 `IndexOutboxWorker.syncVisibility` 在 Neo4j 不可用时误标 `succeeded` 的缺陷；现有两篇已发布文档（`383625895014830081` 与 `387213750354055169`）已完成三索引补建。

---

## 一、现状实测基线与核心痛点

通过实测当前运行环境（Neo4j 2026.08.1 + PostgreSQL）与前端源码发现以下四个根源问题：

1. **单篇文档实体爆炸成“毛球”**：
   - `02_考勤与休假管理制度`（3863 字）被抽出 9 块、151 个实体；`01-travel-expense-policy`（1453 字）被抽出 10 块、118 个实体。
   - 现有 `GraphBuildService.getOverview`（`apps/server/src/kg/graph-build.service.ts:917-1189`）默认把每篇文档的全部实体无上限全铺到画布，并以 `Document -[:提及]-> Entity` 为主骨架，导致单篇文档即呈现密集辐射状重叠，扩展到 20+ 篇文档时完全不可读。
2. **上游抽取噪音高且语义映射断裂**：
   - 实测两篇文档已抽出的 266 个实体中含大量碎片噪音：纯条款号（`第十六条`、`第十四条`）、章节标题（`第六章 附则`）、纯时长/日期字面量（`10个工作日`、`3个工作日`、`2026年11月16日`）、元文本词（`修订版本`、`结构化表格`、`问答测试`）。
   - 306 条关系中有 120 条（39%）落到兜底 `RELATED_TO`。
   - 前端 `ForceGraph.tsx`（`apps/web/src/components/ForceGraph.tsx:23-30`）配色表仅覆盖 `PERSON`、`ORG`（与后端 `ORGANIZATION` 拼写不匹配）、`CONCEPT`，导致 10 类实体几乎全部渲染为绿色，且关系与实体类型均未做中文标签映射。
3. **数据口径不清与孤儿数据残留**：
   - 现有 `./volumes/neo4j/data` 中残留 4 篇 PostgreSQL 已删除的历史测试文档（ID `361159567221985280` 与 3 篇 `E2E 体验文档`），导致前端“最新入图文档”点击后 404。
   - Neo4j 不可用时 `getOverview` 静默返回空骨架，前端将其与“无权限/无数据”混用同一空态提示；缺少范围覆盖率展示与管理员重建/清理入口。
4. **交互浅且窄桌面侧栏截断**：
   - 节点点击仅弹出静态抽屉展示名称和描述，无法动态展开 1~2 跳邻居、查看原文溯源片段（`DocumentChunk`）或联动全文搜索与 AI 问答。
   - 右侧概览栏在 1440 宽度下存在文字截断问题。

---

## 二、已确认的设计决策（7 项共识）

### 1. 顶层产品定位
- 定位为**渐进式探索型知识图谱**：首屏仅展示精简高价值“核心骨架”，点击实体或文档后再按需展开 1~2 跳关联子图并溯源原文片段。

### 2. 数据范围与权限切片
- 严格沿用现有 `accessFromUser(user, 'retrieve')` 零越权底线（管理员也不越权查看他人私有个人文档），避免私有内容经检索/图谱泄露。
- 顶部提供分段视图切换：`全部可见` / `公开知识库` / `团队空间` / `我的文档`，叠加分类筛选与单篇文档聚焦，界面明示当前数据口径与覆盖率（如 `当前范围已入图 X / 已发布 Y 篇`）。

### 3. 首屏核心骨架与节点预算
- **默认以核心实体关系网为主骨架**：按跨文档频次、关系度数、提及次数综合排序，默认展示当前范围内权重最高的 **30~50 个核心实体**及其高权重 `RELATED_TO` 语义关系边。
- **文档图层与钻取**：文档默认收在左侧可折叠导航栏，画布提供「显示/隐藏文档节点」开关；点击任意文档进入该文档的精简核心子图（支持面包屑一键返回全景骨架）；点击实体支持动态展开 1~2 跳邻居。

### 4. 上游抽取规则收紧与存量数据治理（源头 + 展示双治理）
- 优化 `apps/server/src/kg/constants/kg-schema.ts` 与 `apps/server/src/kg/extraction.service.ts`：
  - 收紧抽取 Prompt 与后处理过滤规则：剔除纯条款编号（`第X条`/`第X章`）、纯时长/日期字面量、文档元信息词（`修订版本`/`结构化表格`等）和过泛词；避免重复把文档标题本身抽成 `DOCUMENT` 实体。
  - 下调默认单块实体上限（例如 `KG_MAX_ENTITIES` 从 30 下调至更合理的精炼规模，需结合真实文档实测校准），引导 LLM 优先输出具体语义关系（`HAS_PART`、`REQUIRES`、`RESPONSIBLE_FOR`、`BELONGS_TO` 等）而非泛化 `RELATED_TO`。
- 清理当前 Neo4j 中的 4 篇孤儿历史文档（ID `361159567221985280`、`374169829067722752`、`374170261882146816`、`374175421626847232`），并用新规则重抽现有 2 篇已发布文档验证降噪效果。
- 前后端统一 10 类实体中英文映射与配色方案、12 类语义关系中文标签。

### 5. 节点交互、原文溯源与业务联动闭环
- **点击实体**：在右侧双态面板切换为详情检查器，展示实体类型、描述、别名、按语义关系分组的关联关系列表（点击邻居可定位或展开），以及经当前用户 `retrieve` 权限过滤后的来源文档与命中原文片段（`DocumentChunk`）。
  - 提供一键操作：「展开 1 跳邻居」「仅聚焦子图」「跳转原文档」「带关键词跳转全文搜索」「带主题跳转 AI 问答」。
- **点击文档（画布或左栏）**：进入单篇精简核心子图，顶部显示面包屑（`全景核心图谱 / <文档标题>`）支持一键返回；右侧展示文档摘要、入图统计与「查看原文档详情」入口。

### 6. 可观测性与管理员治理入口
- 前端明确区分 **Neo4j 不可用降级横幅**（非正常空态）与 **正常无数据/无权限空态**。
- 顶栏展示当前范围的入图覆盖率（例如 `已入图 X / 权限内已发布 Y 篇`）。
- 管理员（`ROLE_ADMIN`）在页头额外可见轻量运维操作：「全量重建图谱」「清理孤儿节点」，并复用 `GET /tasks/:taskId` 展示异步任务进度。

### 7. 渲染引擎与纯桌面三栏工作台布局
- **渲染引擎**：沿用现有 `echarts 6.1.0`（不引入重量级新图谱库），保留 `ForceGraph.tsx` 的 `compact` 模式兼容聊天页。
- **纯桌面三栏双态布局**：
  - **左栏（可折叠）**：文档/范围导航列表（按当前视图与搜索词过滤），点击即下钻单篇子图。
  - **中栏（主画布）**：10 类实体配色、中文关系边标签、图层开关（显示/隐藏文档节点）、力导向/环形布局切换、缩放/重置/导出 PNG 控制、面包屑导航。
  - **右栏（固定宽双态面板）**：未选中节点时展示图谱规模概览、10 类实体分布与热门知识点 TOP 5（点击可直接聚焦画布节点）；选中节点时切换为实体/文档溯源检查器（取代原窄抽屉）。

---

## 三、涉及模块与精确文件路径

### 后端（`apps/server/`）
- 抽取 Schema 与服务：
  - `apps/server/src/kg/constants/kg-schema.ts`
  - `apps/server/src/kg/extraction.service.ts`
  - `apps/server/src/kg/extraction.service.spec.ts`
- 图谱查询、覆盖率与孤儿清理：
  - `apps/server/src/kg/graph-build.service.ts`
  - `apps/server/src/kg/kg.controller.ts`
  - `apps/server/src/kg/dto/graph-query.dto.ts`
  - `apps/server/src/kg/types/kg.types.ts`
  - `apps/server/src/kg/kg.module.ts`（如需注入 `EntityManager` 或只读文档统计以计算覆盖率与清理孤儿，注意遵循 `KgBuildWorker` 模式避免与 `DocumentModule` 形成循环依赖）
- 契约与文档同步：
  - `docs/apifox/knowledge-hub.postman_collection.json`（修改/新增 `KgController` 接口或 DTO 后按 `.agents/skills/apifox-sync/SKILL.md` 同步）

### 前端（`apps/web/`）
- 图谱页面与组件：
  - `apps/web/src/pages/GraphPage.tsx`
  - `apps/web/src/components/ForceGraph.tsx`
  - `apps/web/src/styles/`（或全局样式文件中 `.kh-graph-*` 样式规则，重构前先全局搜索 `.kh-graph-` 定位样式文件）
- API 与类型定义：
  - `apps/web/src/api/index.ts`
  - `apps/web/src/types.ts`
- 跨页联动目标页（核对 URL query 参数支持情况）：
  - `apps/web/src/pages/SearchPage.tsx`
  - `apps/web/src/pages/ChatPage.tsx`

---

## 四、建议实施顺序与验收门禁

1. **阶段 1：后端抽取治理 + 新查询/治理 API**
   - 收紧 `kg-schema.ts` Prompt 与后处理过滤逻辑，补齐单测。
   - 重构 `GET /kg/overview`（支持范围切片、Core Skeleton Top-K 排序、文档图层开关、单篇钻取、Neo4j 可用性标记 `neo4jAvailable`）。
   - 新增实体详情溯源接口（返回关系列表 + 权限过滤后的来源文档与 `DocumentChunk` 片段）、`GET /kg/coverage`、`POST /kg/sync-orphans`。
   - 同步更新 `docs/apifox/knowledge-hub.postman_collection.json`。
   - 运行 `pnpm test:server` 与 `pnpm typecheck:server`。
2. **阶段 2：存量数据清理与实测重抽**
   - 调用孤儿清理逻辑清除 4 篇历史测试节点，触发两篇已发布文档重抽，对比前后实体数、碎片比例与语义关系占比。
3. **阶段 3：前端三栏双态工作台与 ECharts 升级**
   - 抽离 10 类实体/12 类关系中英文与配色常量；升级 `ForceGraph.tsx`（兼容 `compact` 模式）；重构 `GraphPage.tsx` 三栏工作台与联动跳转。
   - 运行 `pnpm typecheck:web`、`pnpm test:web`、`pnpm build:web`。
4. **阶段 4：纯桌面端三档分辨率视觉截图验收**
   - 加载 `.agents/skills/web-ui-verification/SKILL.md`，在 `2560×1440`、`1920×1080`、`1440×900` 下核验三栏无挤压/无截断、节点不重叠、交互闭环完整。
5. **阶段 5：沉淀开发笔记（按需）**
   - 完成后按 `.agents/skills/dev-notes/SKILL.md` 更新 `docs/dev-notes/kg-graph.md` 或 `kg-overview-and-cors.md`。

---

## 五、当前工作区未提交改动提示

进入新会话时，当前工作区包含上一阶段环境排障顺带落地的未提交修改（如 `docker-compose.yml`、`document.service.ts`、`index-outbox.worker.ts` 及对应单测，以及此前工作区原有改动），实施前先用 `git status` 确认基线，不覆盖无关改动。
