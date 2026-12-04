# Knowledge Hub 权限职责分离（SoD）与管理员边界重设计规格

- **日期**：2026-12-04
- **状态**：设计已确认（待新会话落地实施）
- **关联背景**：在完成「知识图谱重设计」联调时发现：当前 `ROLE_ADMIN` 在「全部文档」页默认走 `accessFromUser(user, 'manage')`（`unrestricted=true`，直接看到他人个人私有文档且可打开正文与审批），而在「全文搜索 / AI 问答 / 知识图谱」走 `accessFromUser(user, 'retrieve')`（`unrestricted=false`，看不到他人个人文档），造成同一账号在相邻菜单看到不同文档集合的割裂体验，同时 `ROLE_ADMIN` 默认兼任文档审核员也违背企业级职责分离原则。

---

## 一、现状代码基线与核心矛盾

1. **文档列表与详情默认给管理员全库读/写豁免**：
   - `apps/server/src/document/document-access.ts:31-67` 中 `accessFromUser(user, 'manage')` 对 `ROLE_ADMIN` 直接返回 `unrestricted: true`；`canWriteDocument`（`:103-109`）对 `ROLE_ADMIN` 恒返回 `true`。
   - `apps/server/src/document/document.service.ts:487-492`（`applyVisibility`）与 `:655-686`（`findById`）默认走 `manage`，导致「全部文档」列表页无开关直接混入他人「个人」文档，而页面顶部提示仍写「列表只展示你能看的文档：公开、所在团队，以及自己写的」。
2. **检索 / AI 问答 / 知识图谱采用零越权口径**：
   - `apps/server/src/search/search.controller.ts`、`apps/server/src/rag/search.controller.ts`、`apps/server/src/ai/`、`apps/server/src/kg/kg.controller.ts` 全部调用 `accessFromUser(user, 'retrieve')`，对所有角色（含 `ROLE_ADMIN`）强制 `unrestricted: false`。
3. **系统管理员默认拥有全量文档审核权**：
   - `apps/server/src/document/document.controller.ts:57-92` 的 4 个审核接口（`reviews/tasks`、`pending-count`、`approve`、`reject`）均配置 `@Roles(RoleCode.REVIEWER, RoleCode.ADMIN)`；`apps/server/src/document/document-review.service.ts:29-38` 对 `ROLE_ADMIN` 放行全量待审任务，未与各部门专职审核员（`ROLE_REVIEWER` + `review-scope`）解耦。

---

## 二、已确认的设计决策（5 项共识）

### 1. 顶层模型：运维与日常解耦（职责分离 SoD）
- `ROLE_ADMIN` 定位为**系统与平台治理管理员**（用户/角色/权限/团队/分类/审核范围配置、索引与知识图谱运维、离职交接与合规下架），不再默认充当业务文档编辑者或业务审核员。
- 日常工作台消费知识时，管理员与其他员工遵循完全一致的业务可见性口径。

### 2. 「全部文档」列表页拆分日常视角与「全库管理视角」
- **默认日常视角**：`GET /documents` 与 `GET /documents/page` 默认按当前用户业务可见范围过滤（自己创建的全部状态 ∪ 公开已发布 ∪ 同团队已发布；`ROLE_REVIEWER` 另含其负责团队/分类的待审与已发布文档），使「全部文档」与「全文搜索 / AI 问答 / 知识图谱」口径一致。
- **显式全库管理视角**：后端分页/列表查询新增 `adminView?: boolean`（默认 `false`，仅 `ROLE_ADMIN` 生效，非管理员传入忽略或 403）；前端「全部文档」页顶栏仅为管理员提供「全库管理视角」开关。
  - 开启后展示全库文档**元数据**列表，并在页面顶部显示明显的「管理员全库治理视图」横幅，对非本人业务可见的他人私有文档行标注「仅元数据治理」标签。

### 3. 全库管理视角下的严苛内容隔离（仅治理元数据与生命周期）
- 管理员开启「全库管理视角」后，对他人的「个人」私有文档（非本人创建、非公开、非所在团队）：
  - **允许**：查看列表元数据（标题、作者、分类、团队、状态、可见性、更新时间）；执行生命周期与合规治理操作（**下架回草稿 / 归档 / 删除 / 离职资产转移归属**），并记录审计日志。
  - **禁止**：打开文档详情正文（`GET /documents/:id` 含正文）、查看分块（`chunks`）、查看历史版本内容（`versions`）、下载/预览源文件（`file`）、以及编辑正文内容（`PATCH /documents/:id`）。
- 这样彻底消除了「管理员能读他人私有正文，却在搜索/问答/图谱里搜不到」的逻辑矛盾。

### 4. 文档审核严格职责分离（剥离 `ROLE_ADMIN` 默认审核权）
- 审核工作台与 4 个审核接口（`GET /documents/reviews/tasks`、`GET /documents/reviews/tasks/pending-count`、`POST /documents/reviews/tasks/:taskId/approve`、`POST /documents/reviews/tasks/:taskId/reject`）收紧为**仅认 `ROLE_REVIEWER`**（配合现有 `review-scope` 的团队/分类责任范围，且继续排除自建文档）。
- `ROLE_ADMIN` 本身不自带审核权限，前端侧边栏「审核工作台」入口仅对拥有 `ROLE_REVIEWER` 的账号展示。
- 遇到部门无审核员或审核员临时缺席时，由管理员在「用户管理」中为对应部门负责人分配 `ROLE_REVIEWER` 角色与负责团队/分类范围（若某人确需兼任系统管理与某部门审核，则显式叠加 `ROLE_REVIEWER` + 对应范围）。

### 5. 数据概览与检索/问答/图谱口径
- **全文搜索 / AI 问答 / 知识图谱**：永久保持 `accessFromUser(user, 'retrieve')` 零越权底线，不提供管理员越权开关。
- **数据概览（Dashboard）**：管理员保留全库运营指标统计（文档总数、分类占比、访问趋势等宏观运维数据），但界面必须明确标注「全库运营统计」口径，避免与个人工作台文档数混淆。

---

## 三、目标权限矩阵

| 场景 / 能力 | 普通成员（`ROLE_USER`） | 部门审核员（`ROLE_REVIEWER`） | 系统管理员（`ROLE_ADMIN`） |
| --- | --- | --- | --- |
| 全部文档（默认日常视角） | 自己写的 ∪ 公开已发布 ∪ 同团队已发布 | 同左 + 负责团队/分类的待审与已发布 | 同普通成员（与检索/图谱一致） |
| 全部文档（`adminView=true`） | 不可用 | 不可用 | 全库文档元数据 + 下架/归档/删除/转移归属；**禁读正文/版本/源文件、禁改正文** |
| 全文搜索 / AI 问答 / 知识图谱 | 自己已发布 ∪ 公开已发布 ∪ 同团队已发布 | 同左 | 同左（永久零越权） |
| 审核工作台与审单接口 | 无权 | 仅审负责团队/分类（排除自建） | 无默认权（需显式叠加 `ROLE_REVIEWER` + 范围） |
| 数据概览（Dashboard） | 本人可见范围统计 | 本人可见范围统计 | 全库运营统计（界面明示「全库统计」） |
| 系统管理与索引/图谱运维 | 无权 | 无权 | 用户/角色/权限/团队/分类/审核范围、索引重建、孤儿清理 |

---

## 四、涉及模块与精确文件路径

### 后端（`apps/server/`）
- 权限模型与判定：
  - `apps/server/src/document/document-access.ts`（区分 `canReadDocumentContent`、`canManageDocumentLifecycle`、`canEditDocumentContent`，移除 `ROLE_ADMIN` 对他人私有正文的读写豁免，保留生命周期治理判定）
  - `apps/server/src/document/document-access.spec.ts`
- 文档列表、详情、版本、源文件与离职移交：
  - `apps/server/src/document/dto/query-document.dto.ts`（新增 `adminView?: boolean`）
  - `apps/server/src/document/document.controller.ts`（审核接口收紧为 `@Roles(RoleCode.REVIEWER)`；按需新增管理员「转移文档归属」接口 `POST /documents/:id/transfer`）
  - `apps/server/src/document/document.service.ts`（`applyVisibility` 按 `adminView` 分流；详情/分块/下载/正文编辑对他人私有文档拒绝 `ROLE_ADMIN` 越权；保留 `unpublish`/`archive`/`remove`/`transfer` 生命周期治理与审计）
  - `apps/server/src/document/document-version.service.ts`（禁止管理员越权读他人私有历史版本正文）
  - `apps/server/src/document/document-import.service.ts`、`document-share.service.ts`、`document-social.service.ts`（核对 `canReadDocument` 调用，杜绝旁路读取他人私有正文）
- 审核服务与单测：
  - `apps/server/src/document/document-review.service.ts`（移除 `ROLE_ADMIN` 默认 `unrestricted` 审单分支）
  - `apps/server/src/document/document.service.spec.ts`
- 接口集合同步：
  - `docs/apifox/knowledge-hub.postman_collection.json`（按 `.agents/skills/apifox-sync/SKILL.md` 同步 `adminView` 参数、审核接口角色说明及转移归属接口）

### 前端（`apps/web/`）
- 权限判断与导航：
  - `apps/web/src/utils.ts`（`isReviewer` 改为仅判断 `ROLE_REVIEWER`，不再把 `ROLE_ADMIN` 当作默认审核员）
  - `apps/web/src/layouts/` 或主菜单配置（核对「审核工作台」菜单显隐）
- 页面改造：
  - `apps/web/src/pages/DocumentsPage.tsx`（增加管理员专属「全库管理视角」开关、审计/治理横幅、他人私有文档行「仅元数据治理」标签与禁用正文入口、支持治理动作与归属转移）
  - `apps/web/src/pages/DashboardPage.tsx`（管理员视角卡片明示「全库运营统计」口径）
  - `apps/web/src/api/index.ts`、`apps/web/src/types.ts`

---

## 五、建议实施顺序与验收清单

1. **阶段 1：后端权限模型重构与单测**
   - 重构 `document-access.ts` 权限函数与单测，明确「读正文」「改正文」「生命周期治理」「审核」四类动作边界。
   - 更新 `DocumentController`、`DocumentService`、`DocumentVersionService`、`DocumentReviewService` 及关联服务，补齐 `adminView` 参数与离职交接转移归属能力，同步更新 `docs/apifox/knowledge-hub.postman_collection.json`。
   - 运行 `pnpm typecheck:server`、`pnpm test:server`、`pnpm build:server`。
2. **阶段 2：前端视角切换、审核菜单分离与口径标注**
   - 改造 `DocumentsPage.tsx`、`DashboardPage.tsx` 与 `isReviewer` 判定。
   - 运行 `pnpm typecheck:web`、`pnpm test:web`、`pnpm build:web`。
3. **阶段 3：多角色端到端与桌面三档分辨率验收**
   - 分别用 `admin`（纯系统管理员）、部门审核员（`ROLE_REVIEWER`）、普通成员（如李四）验证：
     - `admin` 默认在「全部文档」「全文搜索」「AI 问答」「知识图谱」看到的文档完全一致，看不到李四的个人文档，且侧栏不显示「审核工作台」；
     - `admin` 打开「全库管理视角」后能看到李四文档元数据并可执行归档/下架/转移归属，但直接访问其正文/版本/下载接口返回 `403`；
     - 为某用户分配 `ROLE_REVIEWER` + 负责团队/分类后，仅其负责范围内的待审文档进入审核工作台并可正常通过/驳回。
   - 按 `.agents/skills/web-ui-verification/SKILL.md` 完成 `2560×1440`、`1920×1080`、`1440×900` 截图验收，并按需更新 `docs/dev-notes/rbac.md`。
