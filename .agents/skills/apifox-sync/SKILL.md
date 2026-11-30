---
name: apifox-sync
description: >-
  在新增、修改或删除 Knowledge Hub 后端 Controller 接口或 DTO 字段时加载，
  指导同步更新 docs/apifox/knowledge-hub.postman_collection.json。
---

# Apifox 接口集合同步规范

## 1. 存放位置与命名
- 所有提供给 Apifox 导入的接口测试集合统一放在 `docs/apifox/` 目录下，禁止散落在其他位置。
- 主集合文件：`docs/apifox/knowledge-hub.postman_collection.json`（新增独立集合时遵循 `<模块或域>.postman_collection.json`）。

## 2. 同步触发时机（强制）
新增、修改或删除任何 Controller 接口时，必须在**同一次改动**中同步更新 `docs/apifox/` 下对应集合，包括：
- 新增或变更的路径、HTTP 方法；
- DTO 字段增删改（是否必填、枚举取值、默认值）；
- 新增业务模块的 folder 分组。

不允许出现「代码已改但集合里接口过时或缺失」的情况。

## 3. 集合编写约定
- **格式**：Postman Collection **v2.1**（Apifox 原生支持导入，零依赖、零侵入——不要为此引入 `@nestjs/swagger`）。
- **集合变量**：必须使用集合变量，不得硬编码；至少包含 `baseUrl`（默认 `http://localhost:3000`）与关键路径参数（如 `docId`、`keyword`）。
- **请求说明**：每个请求必须填写 `description`，说明用途、预期返回与易踩的坑。
- **示例请求体**：Body 需预填可直接运行的示例值，并对可选参数使用 `disabled: true` 折叠，避免误传导致校验失败。
- **目录分组**：按业务域分 folder 组织（如「文档管理」「知识检索」），不要全部平铺。

## 4. 与实际实现保持一致
集合描述中涉及的运行时行为必须以 Controller 与 Service 当前源码为准，修改接口语义时同步核对对应请求说明与示例参数。
