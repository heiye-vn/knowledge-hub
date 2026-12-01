# 审核范围（Review Scope）与禁止自审治理（T5）

> 覆盖范围：`apps/server/src/review-scope/`、`apps/server/src/document/document-review.service.ts`、`apps/server/src/document/document.service.ts`、`apps/server/src/user/user.controller.ts`、`apps/web/src/pages/admin/{UsersPage,ReviewsPage}.tsx`。

---

## 一、 设计决策与模块边界

1. **独立轻量模块 `ReviewScopeModule`（破除循环依赖）**：
   - 用户管理需要提供 `GET/PUT /users/:id/review-scopes`，文档审核与权限预加载又需要展开审核员的团队/分类范围；若让 `UserModule` 直接依赖 `DocumentModule` 会形成双向循环依赖。
   - **解法**：抽离仅依赖 `EntityManager` 的独立模块 `ReviewScopeModule`，同时被 `UserModule` 和 `DocumentModule` 导入，保持单向清晰拓扑。

2. **按团队 ∪ 按分类匹配，支持子树展开（`include_children`）**：
   - `kh_review_scope` 采用 `(user_id, scope_type, scope_id)` 唯一键，团队（`1`）或分类（`2`）命中其一即可审核；未配置任何规则的 `ROLE_REVIEWER` 队列与待审角标为 `0`，彻底消除无范围限制导致的越权待办暴露。
   - `include_children = true` 时在内存里一次查全量未删 `kh_team` / `kh_category` 构建 `parentId -> children` 索引并 BFS 展开（带 `visited` 集合防环），避免嵌套 SQL CTE 或 N+1 查询。

3. **全角色硬禁止自审 + 无人匹配兜底机制**：
   - 包括 `ROLE_ADMIN` 在内的所有用户，只要 `doc.authorId === actor.userId`，`approveReview` / `rejectReview` 一律返回 403「不允许审核自己提交的文档」。
   - 管理员待审队列通过 `findMatchedReviewerIdsForDocs` 批量计算可用审核员，无人命中时标出 `unassigned: true` 警示标签；作者提审时 best-effort 通知匹配审核员，无匹配时自动兜底通知管理员。

---

## 二、 易错点记录

- **【易错】`UserController` 路由顺序**：`GET/PUT :id/review-scopes` 必须声明在 `@Get(':id')` 之前，否则 NestJS 会把整段路由当成 `:id` 吞掉。
- **【易错】AntD `TreeSelect` 的 `treeCheckStrictly` 值结构**：开启父子节点独立勾选后，`value` 元素为 `{ value: string; label?: ReactNode }` 对象而非纯 `string`，提交后端前必须先用 `normalizeTreeSelectIds` 解包，否则校验会报 `scopeId 必须为数字 ID`。
- **【实录】`RoleCode` 在 TS 中既是对象值也是类型陷阱**：`RoleCode` 声明为 `as const` 对象，函数签名若直接写 `(roleCode: RoleCode)` 会触发 `TS2749`，必须使用导出的 `RoleCodeValue` 类型。已通过 `pnpm typecheck:server` 验证修复。

---

## 三、 已知局限与后续待办

- 目前「包含子团队/子分类」在前端抽屉中按维度（团队/分类各一个开关）统一切换，后端数据表已支持单节点粒度 `include_children`，后续若需按单节点独立勾选子树可在抽屉中细化。
- 若多审核员同时对同一文档审批，仍依赖数据库 `kh_document_review` 状态检查（已结案任务二次调用返回 400）。

