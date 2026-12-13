-- ============================================================================
-- Knowledge Hub 测试包 V2（四川安盾安全科技有限公司）本地初始化脚本
-- 说明：
--   1. 仅操作数据（纯 DML），不改表结构与业务代码，不触碰已冻结的 01-init.sql。
--   2. 单事务执行且支持幂等重跑（ON CONFLICT DO NOTHING / DO UPDATE）。
--   3. 会清理原有开发期默认分类（3条）、团队（2条）及旧演示账号（reviewer/user/软删测试号），
--      保留 admin 账号及其原有密码与 ROLE_ADMIN 角色。
--   4. 账号初始明文密码请查阅测试包《01_账号与权限初始化清单.xlsx》，本脚本仅存 bcrypt(cost=10) 哈希。
-- 执行方式：
--   docker exec -i knowledge_hub_postgres psql -U user -d knowledge_hub < scripts/seed-test-pack-v2.sql
-- ============================================================================

BEGIN;

-- 1. 清理原有开发期种子分类、团队与非 admin 演示账号
DELETE FROM kh_review_scope
 WHERE user_id IN (SELECT id FROM kh_user WHERE username IN ('reviewer', 'user', 'nosuchuser-xx'));

DELETE FROM kh_team_member
 WHERE team_id IN (8000000000000000001, 8000000000000000002)
    OR user_id IN (SELECT id FROM kh_user WHERE username IN ('reviewer', 'user', 'nosuchuser-xx'));

DELETE FROM kh_user_permission
 WHERE user_id IN (SELECT id FROM kh_user WHERE username IN ('reviewer', 'user', 'nosuchuser-xx'));

DELETE FROM kh_user_role
 WHERE user_id IN (SELECT id FROM kh_user WHERE username IN ('reviewer', 'user', 'nosuchuser-xx'));

DELETE FROM kh_user
 WHERE username IN ('reviewer', 'user', 'nosuchuser-xx');

DELETE FROM kh_team
 WHERE id IN (8000000000000000001, 8000000000000000002);

DELETE FROM kh_category
 WHERE id IN (7000000000000000001, 7000000000000000002, 7000000000000000003);

-- 2. 新增只读角色 ROLE_VIEWER（供普通只读成员 staff_yu 使用）并绑定只读权限
INSERT INTO kh_role (id, role_name, role_code, description, status) VALUES
  (2000000000000000004, '只读成员', 'ROLE_VIEWER', '仅支持文档浏览、检索与 AI 问答，无文档增删改权限', 1)
ON CONFLICT (role_code) DO UPDATE SET
  role_name = EXCLUDED.role_name,
  description = EXCLUDED.description,
  status = EXCLUDED.status;

INSERT INTO kh_role_permission (id, role_id, permission_id)
SELECT v.id, r.id, p.id
FROM (VALUES
  (4100000000000000101::bigint, 'dashboard'),
  (4100000000000000102::bigint, 'document:list'),
  (4100000000000000103::bigint, 'search'),
  (4100000000000000104::bigint, 'profile')
) AS v(id, pcode)
JOIN kh_role r ON r.role_code = 'ROLE_VIEWER'
JOIN kh_permission p ON p.permission_code = v.pcode AND p.deleted = false
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- 3. 写入 10 个测试业务账号（保留现有 admin 账号与原密码不变）
INSERT INTO kh_user (id, username, password, email, real_name, email_verified, status, deleted) VALUES
  (1000000000000000102, 'biz_wei',   '$2b$10$XkaZ7DfN8a7Upzd6AtjaP.2B0SyEdy3aY6mA.mCxxoM1OZfka0hhK',   'weiwei@andun-sec.test',       '魏伟',   1, 1, false),
  (1000000000000000103, 'biz_lin',   '$2b$10$hHYHWRUATb0XrxCz6FQV3uhvSEWKbgHEv7byRhLDh4XV11IoAwqDW',   'linmeilin@andun-sec.test',    '林美琳', 1, 1, false),
  (1000000000000000104, 'biz_zhou',  '$2b$10$MyHnReZF/dENOB/YAxSmYeBaFxE8y5NLB6JZ5PS3yoXMVe63ECizm',  'zhoujia@andun-sec.test',      '周佳',   1, 1, false),
  (1000000000000000105, 'tech_tang', '$2b$10$G7Gu6wmAsVpzZYzN0eeHxeE9sXVbsRnmTLvsIHTxoH08Pf4XMYh96', 'tangchunhong@andun-sec.test', '唐春红', 1, 1, false),
  (1000000000000000106, 'tech_li',   '$2b$10$bJcGay/HeoshKjtgAsLDPOngWdx9zT7MZh9tYFklEk19o2piJMDDu',   'liqiang@andun-sec.test',      '李强',   1, 1, false),
  (1000000000000000107, 'tech_chen', '$2b$10$/z/94grTUzVeOgOgtqH7Ju4ndIn0Lc4w.db6dEtUuB82BPVg99VcK', 'chengong@andun-sec.test',     '陈工',   1, 1, false),
  (1000000000000000108, 'fin_liu',   '$2b$10$UH5RlMquQlRsqe662XwTmeSAuakpiJ1qKJFJVnWbjxjnEkMqcrAb6',   'liumin@andun-sec.test',       '刘敏',   1, 1, false),
  (1000000000000000109, 'fin_wang',  '$2b$10$qBzcf3ELg7CfLoDyjSLRxOdeKGEq58g1D2HlELMA1BMEMkyrtLqlC',  'wangfang@andun-sec.test',     '王芳',   1, 1, false),
  (1000000000000000110, 'ops_zhao',  '$2b$10$wOPzYcvDurAe2KifKWDc0.6ebMKun3QAR4HivqMmbXNhEtX6vs.dq',  'zhaojing@andun-sec.test',     '赵静',   1, 1, false),
  (1000000000000000111, 'staff_yu',  '$2b$10$iKt62F3zw287eaSpkvz9aObf6Crs2s0yOH0/ku24HxtkvZOffLDGO',  'yuhai@andun-sec.test',        '余海',   1, 1, false)
ON CONFLICT (id) DO UPDATE SET
  email = EXCLUDED.email,
  real_name = EXCLUDED.real_name,
  email_verified = 1,
  status = 1,
  deleted = false,
  updated_at = NOW();

-- 4. 分配用户角色
--    部门负责人（biz_wei / tech_tang / fin_liu / ops_zhao）：ROLE_USER + ROLE_REVIEWER
--    部门编辑者（biz_lin / biz_zhou / tech_li / tech_chen / fin_wang）：ROLE_USER
--    普通只读成员（staff_yu）：ROLE_VIEWER
INSERT INTO kh_user_role (id, user_id, role_id)
SELECT v.id, v.user_id, r.id
FROM (VALUES
  (3000000000000000101::bigint, 1000000000000000102::bigint, 'ROLE_USER'),
  (3000000000000000102::bigint, 1000000000000000102::bigint, 'ROLE_REVIEWER'),
  (3000000000000000103::bigint, 1000000000000000103::bigint, 'ROLE_USER'),
  (3000000000000000104::bigint, 1000000000000000104::bigint, 'ROLE_USER'),
  (3000000000000000105::bigint, 1000000000000000105::bigint, 'ROLE_USER'),
  (3000000000000000106::bigint, 1000000000000000105::bigint, 'ROLE_REVIEWER'),
  (3000000000000000107::bigint, 1000000000000000106::bigint, 'ROLE_USER'),
  (3000000000000000108::bigint, 1000000000000000107::bigint, 'ROLE_USER'),
  (3000000000000000109::bigint, 1000000000000000108::bigint, 'ROLE_USER'),
  (3000000000000000110::bigint, 1000000000000000108::bigint, 'ROLE_REVIEWER'),
  (3000000000000000111::bigint, 1000000000000000109::bigint, 'ROLE_USER'),
  (3000000000000000112::bigint, 1000000000000000110::bigint, 'ROLE_USER'),
  (3000000000000000113::bigint, 1000000000000000110::bigint, 'ROLE_REVIEWER'),
  (3000000000000000114::bigint, 1000000000000000111::bigint, 'ROLE_VIEWER')
) AS v(id, user_id, rcode)
JOIN kh_role r ON r.role_code = v.rcode
ON CONFLICT (user_id, role_id) DO NOTHING;

-- 5. 写入 6 个业务与协同团队（含 TEAM_FIN_BIZ 承接「仅财务部与商务部可见」双部门文档）
INSERT INTO kh_team (id, team_name, team_code, description, leader_id, parent_id, sort, status, deleted) VALUES
  (8000000000000000101, '系统管理组', 'TEAM_ADMIN',   '全站配置、分类维护、全局审计与索引重建',                                           1000000000000000001, 0, 1, 1, false),
  (8000000000000000102, '商务部',     'TEAM_BIZ',     '客户合同、补充协议、标准报价单与折扣规范、商务台账、对外资质案例集',                 1000000000000000102, 0, 2, 1, false),
  (8000000000000000103, '技术生产部', 'TEAM_TECH',    '法规标准库、危化品库、检验检测项库、混存规程、报告摘要与三审SOP、巡查复查、课件与流程图', 1000000000000000105, 0, 3, 1, false),
  (8000000000000000104, '财务部',     'TEAM_FIN',     '差旅报销、备用金制度、项目成本预算与费用报销核销台账（含仅财务部可见机密文档）',      1000000000000000108, 0, 4, 1, false),
  (8000000000000000105, '运营部',     'TEAM_OPS',     '员工手册、请假加班、信息安全、入职指引与知识库手册、车辆与PPE装备制度、入职培训PPT',  1000000000000000110, 0, 5, 1, false),
  (8000000000000000106, '财商协同组', 'TEAM_FIN_BIZ', '财务部与商务部联合授权空间（对公付款开票规范、商务业绩提成与项目奖金核算办法）',      1000000000000000108, 0, 6, 1, false)
ON CONFLICT (id) DO UPDATE SET
  team_name = EXCLUDED.team_name,
  team_code = EXCLUDED.team_code,
  description = EXCLUDED.description,
  leader_id = EXCLUDED.leader_id,
  sort = EXCLUDED.sort,
  status = 1,
  deleted = false,
  updated_at = NOW();

-- 6. 写入团队成员关系
INSERT INTO kh_team_member (id, team_id, user_id, member_role) VALUES
  -- 系统管理组
  (9000000000000000101, 8000000000000000101, 1000000000000000001, 'leader'),
  -- 商务部
  (9000000000000000102, 8000000000000000102, 1000000000000000102, 'leader'),
  (9000000000000000103, 8000000000000000102, 1000000000000000103, 'member'),
  (9000000000000000104, 8000000000000000102, 1000000000000000104, 'member'),
  -- 技术生产部
  (9000000000000000105, 8000000000000000103, 1000000000000000105, 'leader'),
  (9000000000000000106, 8000000000000000103, 1000000000000000106, 'member'),
  (9000000000000000107, 8000000000000000103, 1000000000000000107, 'member'),
  (9000000000000000108, 8000000000000000103, 1000000000000000111, 'member'),
  -- 财务部
  (9000000000000000109, 8000000000000000104, 1000000000000000108, 'leader'),
  (9000000000000000110, 8000000000000000104, 1000000000000000109, 'member'),
  -- 运营部
  (9000000000000000111, 8000000000000000105, 1000000000000000110, 'leader'),
  -- 财商协同组（财务 2 人 + 商务 3 人）
  (9000000000000000112, 8000000000000000106, 1000000000000000108, 'leader'),
  (9000000000000000113, 8000000000000000106, 1000000000000000109, 'member'),
  (9000000000000000114, 8000000000000000106, 1000000000000000102, 'member'),
  (9000000000000000115, 8000000000000000106, 1000000000000000103, 'member'),
  (9000000000000000116, 8000000000000000106, 1000000000000000104, 'member')
ON CONFLICT (team_id, user_id) DO UPDATE SET
  member_role = EXCLUDED.member_role;

-- 7. 写入 5 个一级分类 + 11 个二级分类
INSERT INTO kh_category (id, name, parent_id, sort, description, deleted) VALUES
  -- 一级分类
  (7000000000000000101, '商务与合同资料', 0, 1, '商务部维护：客户技术服务合同、标准报价单、台账及对外资质案例集', false),
  (7000000000000000102, '法规与技术标准', 0, 2, '技术生产部维护：安全生产法规标准、危化品混存规范及检验检测项库', false),
  (7000000000000000103, '生产与安全管控', 0, 3, '技术生产部维护：报告编制三审规范、范本、隐患巡查复查与培训课件', false),
  (7000000000000000104, '财务与报销制度', 0, 4, '财务部维护：差旅报销与备用金制度、开票规范、提成办法及成本台账', false),
  (7000000000000000105, '企业制度与行政', 0, 5, '运营部维护：员工手册、请假考勤、入职指引、信息安全与外勤装备规范', false),
  -- 二级分类：商务与合同资料
  (7000000000000000201, '客户技术服务合同',   7000000000000000101, 1, '存放正式合同、虚拟合同及补充协议（L2）', false),
  (7000000000000000202, '商务报价与台账资料', 7000000000000000101, 2, '存放标准报价单（L2）、合同台账（L2）与公开资质案例PPT（L1）', false),
  -- 二级分类：法规与技术标准
  (7000000000000000203, '安全生产法律法规',   7000000000000000102, 1, '区分【现行】与【废止】状态归档（45/60/445号令等）', false),
  (7000000000000000204, '危化品库与混存规范', 7000000000000000102, 2, 'GB18218台账、MSDS、混存禁忌与速查海报', false),
  (7000000000000000205, '检验检测项库',       7000000000000000102, 3, 'GBZ 2.1 职业接触限值、国标采样方法与检测参考单价', false),
  -- 二级分类：生产与安全管控
  (7000000000000000206, '报告编制审核与范本', 7000000000000000103, 1, '三审作业指导书、三审流程图、评价报告摘要范本', false),
  (7000000000000000207, '安全巡查复查与培训', 7000000000000000103, 2, '隐患巡查复查台账、安全管家月度闭环报告、演练培训课件', false),
  -- 二级分类：财务与报销制度
  (7000000000000000208, '报销与备用金制度',   7000000000000000104, 1, '2026现行版与2025废止版报销制度、员工借款冲账制度', false),
  (7000000000000000209, '开票提成与成本台账', 7000000000000000104, 2, '开票规范、商务/生产提成办法（财商可见）与项目毛利台账（仅财务）', false),
  -- 二级分类：企业制度与行政
  (7000000000000000210, '员工手册与入职考勤', 7000000000000000105, 1, '员工手册、请假加班、入职指引与知识库手册、入职宣导PPT', false),
  (7000000000000000211, '办公安全与外勤装备', 7000000000000000105, 2, '信息安全密级制度、外勤车辆与PPE/检测仪器领用制度', false)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  parent_id = EXCLUDED.parent_id,
  sort = EXCLUDED.sort,
  description = EXCLUDED.description,
  deleted = false,
  updated_at = NOW();

-- 8. 写入 4 位部门负责人的审核范围（scope_type=1 团队维度，遵守 SoD 职责分离）
INSERT INTO kh_review_scope (id, user_id, scope_type, scope_id, include_children, create_by) VALUES
  (6000000000000000101, 1000000000000000102, 1, 8000000000000000102, true, 1000000000000000001), -- biz_wei → 商务部
  (6000000000000000102, 1000000000000000102, 1, 8000000000000000106, true, 1000000000000000001), -- biz_wei → 财商协同组
  (6000000000000000103, 1000000000000000105, 1, 8000000000000000103, true, 1000000000000000001), -- tech_tang → 技术生产部
  (6000000000000000104, 1000000000000000108, 1, 8000000000000000104, true, 1000000000000000001), -- fin_liu → 财务部
  (6000000000000000105, 1000000000000000108, 1, 8000000000000000106, true, 1000000000000000001), -- fin_liu → 财商协同组
  (6000000000000000106, 1000000000000000110, 1, 8000000000000000105, true, 1000000000000000001)  -- ops_zhao → 运营部
ON CONFLICT (user_id, scope_type, scope_id) DO UPDATE SET
  include_children = EXCLUDED.include_children;

COMMIT;
