# AGENTS.md - Knowledge Hub 开发准则

本文件仅保留无法从代码直接推断的项目硬约束与按需 Skill 索引。

## 一、命令执行边界

- 统一在仓库根目录执行根 `package.json` 暴露的 `pnpm` 脚本（不要进入 `apps/*` 单独执行未约定脚本）。

## 二、存储与迁移铁律

- **元数据与正文分表**：文档元数据存 `kh_document`，正文存 `kh_document_content`（1:1，`document_id` 兼主外键，`ON DELETE CASCADE`）。**严禁往 `kh_document` 加正文列**；实体侧不建 ORM `@OneToOne`，按 ID 直查。
- **原子性与生命周期**：同库多表写入一律用 `em.transaction()`。`em.update()` 不触发实体生命周期，**不会自动更新 `@UpdateDateColumn`**，必须手动传 `updatedAt`。
- **数据库迁移**：表结构变更必须新增 TypeORM migration（`apps/server/src/database/migrations/`）并执行 `pnpm migration:run` 验证；`init-scripts/postgresql/01-init.sql` 为本地空卷引导快照，**已冻结，禁止再改**。
- **实体登记**：运行时与迁移 CLI 共用 `apps/server/src/database/typeorm.options.ts` / `entities.ts`，新增实体必须登记进 `ENTITIES`。
- **索引补偿**：ES / Neo4j 索引写入或可见性同步失败不得只记日志，必须调用 `IndexOutboxService.record({ documentId, target, operation, error })` 落库由 Worker 重试。

## 三、后端编码铁律

- **雪花 ID 与大整数**：核心业务实体主键由 `nextSnowflakeId()` 生成；TypeScript、DTO 与接口入出参中 ID 一律使用 `string`，TypeORM 实体主键列必须配置 `transformer: bigintTransformer`。
- **校验与部分更新**：每个 Controller 接口入参必须定义 `class-validator` DTO，部分更新遵循 `PartialType` / `OmitType`。
- **统一响应**：全局已配置 `TransformInterceptor` 与 `AllExceptionsFilter`，Controller **严禁手动封装 `{ code: 200, data: ... }`**，直接返回业务数据。
- **原生 ESM 约束**：`apps/server` 为原生 ESM（`"type": "module"`），本地模块导入必须带 `.js` 扩展名；引入 CommonJS 依赖时注意 `.default` interop。

## 四、工程与协作底线

- **Git 提交**：采用中文 Conventional Commits（`<type>(<scope>): <中文描述>`），写清改动原因与技术内容。
- **分支策略**：跨阶段大特性按需开 `feat-*` 分支；常规迭代可直接在当前分支推进。
- **先衡量再动手**：引入新组件或改变接口语义前先用真实数据实测；后端 NestJS 实现与 DTO 为前后端契约单一真理源（SSOT）。

## 五、按需加载的项目 Skill

- 新增/修改/删除 Controller 接口或 DTO → 同步更新 `docs/apifox/`（见 `.agents/skills/apifox-sync/SKILL.md`）。
- 新模块落地、架构变更或排查隐蔽故障后沉淀经验 → 按需写入 `docs/dev-notes/`（见 `.agents/skills/dev-notes/SKILL.md`）。
- 修改 `apps/web/` 界面或执行视觉验收 → 按纯桌面端三档分辨率（`2560×1440`、`1920×1080`、`1440×900`）渲染截图验收，无需适配移动端（见 `.agents/skills/web-ui-verification/SKILL.md`）。
