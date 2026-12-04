/**
 * 通用知识图谱抽取 Schema（实体 / 关系类型枚举 + LLM 结构化输出约束）
 *
 * 【设计说明】
 * - 实体 / 关系类型校验用 `string` 放宽而非严格 `enum`：模型在实际抽取中可能返回合理的细分语义类型（如 APPLIES_TO），
 *   若使用强校验抛错会丢掉整块有效抽取结果。
 */
import { z } from 'zod';

/** 核心 + 扩展实体类型 */
export const KG_ENTITY_TYPES = [
  'PERSON',
  'ORGANIZATION',
  'CONCEPT',
  'DOCUMENT',
  'PROCESS',
  'PRODUCT',
  'LOCATION',
  'TIME',
  'POLICY',
  'RESOURCE',
] as const;

export type KgEntityType = (typeof KG_ENTITY_TYPES)[number];

/**
 * 实体间语义关系。
 * ⚠️ Neo4j 里**边类型恒为 RELATED_TO**，语义保存在边的 `relation` 属性上，
 * 查询时需按属性过滤，不能直接按边类型做匹配。
 */
export const KG_RELATION_TYPES = [
  'HAS_PART',
  'BELONGS_TO',
  'RELATED_TO',
  'DEFINES',
  'REQUIRES',
  'USES',
  'RESPONSIBLE_FOR',
  'PARTICIPATES_IN',
  'LOCATED_IN',
  'OCCURS_AT',
  'CAUSES',
  'CONFLICTS_WITH',
] as const;

export type KgRelationType = (typeof KG_RELATION_TYPES)[number];

const ENTITY_TYPE_SET = new Set<string>(KG_ENTITY_TYPES);
const RELATION_TYPE_SET = new Set<string>(KG_RELATION_TYPES);

/** 10 类实体中文展示名（与前端保持统一） */
export const KG_ENTITY_TYPE_LABELS: Record<KgEntityType, string> = {
  PERSON: '人物/角色',
  ORGANIZATION: '组织/部门',
  CONCEPT: '核心概念',
  DOCUMENT: '引用文档',
  PROCESS: '业务流程',
  PRODUCT: '产品/系统',
  LOCATION: '地点',
  TIME: '时间节点',
  POLICY: '政策/制度',
  RESOURCE: '资源/工具',
};

/** 12 类语义关系中文展示名（与前端保持统一） */
export const KG_RELATION_TYPE_LABELS: Record<KgRelationType, string> = {
  HAS_PART: '包含',
  BELONGS_TO: '属于',
  RELATED_TO: '关联',
  DEFINES: '定义',
  REQUIRES: '依赖/要求',
  USES: '使用',
  RESPONSIBLE_FOR: '负责',
  PARTICIPATES_IN: '参与',
  LOCATED_IN: '位于',
  OCCURS_AT: '发生于',
  CAUSES: '导致',
  CONFLICTS_WITH: '冲突/例外',
};

/** 文档元信息词与过泛停用词（NFKC + 小写匹配） */
const NOISE_ENTITY_EXACT = new Set<string>([
  // 文档元信息与测试噪音词
  '修订版本',
  '版本',
  '版本号',
  '修订记录',
  '变更记录',
  '更新记录',
  '结构化表格',
  '问答测试',
  '测试用例',
  '测试文档',
  '附则',
  '总则',
  '分则',
  '目录',
  '前言',
  '引言',
  '附录',
  '附件',
  '备注',
  '说明',
  '示例',
  '样例',
  '正文',
  '表格',
  '列表',
  '标题',
  '章节',
  '条款',
  '文档标题',
  // 过泛无区分度名词
  '系统',
  '功能',
  '数据',
  '问题',
  '内容',
  '信息',
  '文档',
  '文件',
  '方法',
  '方式',
  '情况',
  '条件',
  '标准',
  '规定',
  '要求',
  '规则',
  '管理',
  '工作',
  '时间',
  '日期',
  '地点',
  '人员',
  '用户',
  '相关人员',
  '其他',
  '其它',
  '无',
  '暂无',
]);

const NUM_TOKEN = '[0-9一二三四五六七八九十百千万两〇零半\\.]+';

/** 纯条款/章节编号或章节标题（如「第十六条」「第 16 条」「第六章 附则」「第3节 审批」） */
const CLAUSE_HEADING_RE = new RegExp(
  `^第\\s*${NUM_TOKEN}\\s*[章节条款项节篇部](\\s+.*)?$`,
);

/** 纯版本号/版次元信息（如「第一版」「v1」「v1.0」「v1 正文」） */
const VERSION_META_RE = new RegExp(
  `^(?:第\\s*${NUM_TOKEN}\\s*版|v\\d+(?:\\.\\d+)*(?:\\s*(?:正文|版本|草稿))?)$`,
  'i',
);

/** 纯序号或纯数字/百分比（如「1.2.3」「（一）」「80%」） */
const PURE_NUMBER_OR_INDEX_RE =
  /^(?:[（(]?[0-9一二三四五六七八九十]+[）)、.]|\d+(?:[.,-]\d+)*%?)$/;

/** 纯日期字面量（如「2026年11月16日」「2026-11-16」「11月16日」「2026年」） */
const PURE_DATE_RE =
  /^(?:\d{4}\s*[-/.年]\s*\d{1,2}(?:\s*[-/.月]\s*\d{1,2}\s*日?)?|\d{4}\s*年|\d{1,2}\s*月\s*\d{1,2}\s*日?)$/;

/** 纯时长/金额/频次/数量字面量（如「10 个工作日」「30 天」「提前三天」「每晚五百元」「500 元/晚」「30 分钟」） */
const PURE_QUANTITY_OR_DURATION_RE = new RegExp(
  `^(?:提前|超过|超过或等于|不少于|不超过|满|至少|最多|以内|每晚|每天|每月|每年|每次|每人|单次|累计|连续)?\\s*${NUM_TOKEN}\\s*(?:个\\s*)?(?:工作日|自然日|天|日|周|星期|月|个月|季度|年|小时|时|分钟|分|秒|元|万元|千元|块|次|人|份|张|项|条|页|公里|米|%|倍)(?:\\s*(?:以内|以上|以下|之前|之后|内|起|\\/晚|\\/天|\\/月|\\/年|\\/人|\\/次))?$`,
);

/** 纯标点或空白 */
const PURE_PUNCTUATION_RE = /^[\s\p{P}\p{S}]+$/u;

/** 归一化文档标题，用于识别自指重复实体 */
function normalizeTitleForCompare(raw: string): string {
  return raw
    .trim()
    .normalize('NFKC')
    .replace(/^[《「【\[\("']+|[》」】\]\)"']+$/g, '')
    .replace(/\.(md|markdown|txt|pdf|docx?|xlsx?|pptx?)$/i, '')
    .replace(/^\d+[\s._-]+/, '')
    .trim()
    .toLowerCase();
}

/**
 * 判断抽取出的实体名是否属于噪音碎片或文档标题自指。
 * 命中后在归一化阶段剔除，防止污染实体池与图谱主骨架。
 */
export function isNoiseEntityName(
  rawName: string,
  documentTitle?: string,
): boolean {
  const normalized = rawName.trim().normalize('NFKC');
  if (!normalized || PURE_PUNCTUATION_RE.test(normalized)) return true;

  const lower = normalized.toLowerCase();
  if (NOISE_ENTITY_EXACT.has(lower)) return true;
  if (CLAUSE_HEADING_RE.test(normalized)) return true;
  if (VERSION_META_RE.test(normalized)) return true;
  if (PURE_NUMBER_OR_INDEX_RE.test(normalized)) return true;
  if (PURE_DATE_RE.test(normalized)) return true;
  if (PURE_QUANTITY_OR_DURATION_RE.test(normalized)) return true;

  if (documentTitle) {
    const cleanTitle = normalizeTitleForCompare(documentTitle);
    const cleanEntity = normalizeTitleForCompare(normalized);
    if (cleanTitle && cleanEntity && cleanTitle === cleanEntity) {
      return true;
    }
  }

  return false;
}

/** 未知实体类型兜底为 CONCEPT */
export function normalizeEntityType(
  raw: string | undefined | null,
): KgEntityType {
  const upper = (raw ?? '').trim().toUpperCase();
  if (ENTITY_TYPE_SET.has(upper)) return upper as KgEntityType;
  return 'CONCEPT';
}

/** 未知关系类型兜底为 RELATED_TO */
export function normalizeRelationType(
  raw: string | undefined | null,
): KgRelationType {
  const upper = (raw ?? '').trim().toUpperCase();
  if (RELATION_TYPE_SET.has(upper)) return upper as KgRelationType;
  return 'RELATED_TO';
}

export const kgExtractedEntitySchema = z.object({
  name: z.string().describe('文中原文实体名'),
  type: z.string().describe('实体类型').optional(),
  description: z.string().describe('简短描述，可空').optional(),
  aliases: z.array(z.string()).describe('别名').optional(),
});

export const kgExtractedRelationSchema = z.object({
  source: z.string().describe('起点实体 name，必须是已抽取实体'),
  target: z.string().describe('终点实体 name，必须是已抽取实体'),
  relation: z.string().describe('关系类型，字段名必须是 relation').optional(),
  // 兼容：模型常误把关系类型写成 type，整块 enum 校验失败会丢整块结果
  type: z.string().describe('兼容：模型误把关系写成 type 时读取').optional(),
  weight: z.number().min(0).max(1).describe('置信度 0-1').optional(),
});

/** 单个 chunk 的 LLM 结构化输出 */
export const kgExtractionResultSchema = z
  .object({
    entities: z.array(kgExtractedEntitySchema).describe('实体列表'),
    relations: z.array(kgExtractedRelationSchema).describe('关系列表'),
  })
  .describe('从文档片段抽取的知识实体与关系');

export type KgExtractionLlmOutput = z.infer<typeof kgExtractionResultSchema>;

/** 构建 LLM system prompt */
export function buildExtractionSystemPrompt(
  maxEntities: number,
  maxRelations: number,
): string {
  return `你是企业知识图谱构建专家。请从文档片段中精准提炼高价值领域核心实体与明确语义关系，遵循“宁缺毋滥、结构精炼”原则。

## 抽取规则
1. 只抽取文中明确提到、具有跨段或跨文档检索价值的核心实体（组织/部门、角色/岗位、核心业务概念、关键流程、制度规范、产品/系统、重要工具资源），不要臆测
2. 严格禁止抽取以下噪音项：
   - 纯条款编号或章节标题（如「第十六条」「第六章 附则」「第一章 总则」「第2节」）
   - 纯日期、时长、金额、比例或数量字面量（如「10个工作日」「3个工作日」「2026年11月16日」「每晚500元」「提前3天」——这些规则数值请写入对应核心实体的 description，不要单独建实体）
   - 文档元信息词与测试词（如「修订版本」「结构化表格」「问答测试」「附则」「目录」「附录」「备注」）
   - 过于泛化无业务区分度的词（如「系统」「功能」「数据」「问题」「内容」「标准」「规定」「管理」「工作」「人员」）
   - 当前文档自身的标题（避免把本文标题重复抽成 DOCUMENT 实体；文中引用的其他外部规范如《员工手册》可抽为 DOCUMENT）
3. 实体名使用文中简洁规范原文；同义简称放入 aliases，规则要点浓缩进 description（不超过 60 字）
4. 关系必须有文中明确依据（同句或相邻句），且 source / target 必须**逐字**等于本次或前文已抽取实体的 name，不得同义改写、缩写或概括
5. 每个片段严格控制在最多 ${maxEntities} 个核心实体、${maxRelations} 条高质量关系（通常 4~8 个核心实体即可）
6. 优先输出具体语义关系（RESPONSIBLE_FOR / REQUIRES / HAS_PART / BELONGS_TO / DEFINES / USES / PARTICIPATES_IN / LOCATED_IN / OCCURS_AT / CAUSES / CONFLICTS_WITH），仅当确实无法归类时才使用兜底 RELATED_TO

## 实体类型
- PERSON: 人物、岗位角色（如 审批人、直属主管、HRBP）
- ORGANIZATION: 组织、部门（如 研发中心、财务部、人事行政部）
- CONCEPT: 核心术语、业务概念（如 试用期、年假、差旅报销）
- DOCUMENT: 被引用的外部文档或规范（如 《员工手册》《信息安全规范》）
- PROCESS: 业务流程、活动（如 入职流程、出差审批流程、报销流程）
- PRODUCT: 产品、信息系统（如 OA系统、知识库、CRM、Redis）
- LOCATION: 地点、区域（如 一线城市、北京总部）
- TIME: 具有业务含义的时间概念（如 法定节假日、季度绩效周期）
- POLICY: 政策、具体制度规则项（如 住宿费报销标准、加班调休政策）
- RESOURCE: 工具、设备、凭证资料（如 增值税专用发票、Docker、培训课件）

## 关系类型（优先具体语义，少用 RELATED_TO）
- HAS_PART: 包含、组成（如 考勤制度 包含 事假管理）
- BELONGS_TO: 归属（如 事假 属于 休假类型）
- DEFINES: 定义、界定（如 考勤规范 定义 迟到认定）
- REQUIRES: 依赖、前置条件、要求（如 差旅报销 依赖 增值税专用发票）
- USES: 使用（如 请假流程 使用 OA系统）
- RESPONSIBLE_FOR: 负责、审批、主责（如 财务部 负责 差旅报销）
- PARTICIPATES_IN: 参与（如 直属主管 参与 出差审批流程）
- LOCATED_IN: 位于、适用地域
- OCCURS_AT: 发生于（具有业务含义的时间节点）
- CAUSES: 导致、触发因果
- CONFLICTS_WITH: 冲突、互斥、例外
- RELATED_TO: 泛关联（仅作最后兜底）

只返回 JSON，不要 markdown 或其它说明。关系对象的字段名是 relation（不要写成 type）。示例：
{"entities":[{"name":"财务部","type":"ORGANIZATION","description":"负责差旅报销审核与标准制定","aliases":[]},{"name":"差旅报销","type":"PROCESS","description":"返程后5个工作日内提交单据审核","aliases":[]}],"relations":[{"source":"财务部","target":"差旅报销","relation":"RESPONSIBLE_FOR","weight":0.9}]}`;
}
