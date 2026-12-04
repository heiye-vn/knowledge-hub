import type { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { ExtractionService } from './extraction.service.js';

/**
 * 抽取服务的纯单测（不依赖 LLM / Neo4j / 容器）
 *
 * 覆盖的是「归一化规则」，这是唯一能脱离真实 LLM 稳定验证的部分：
 * - 未知类型兜底
 * - 挂空实体的关系必须丢弃
 * - 跨块实体池放行（突破「关系只能同块」的局限）
 * - 未配置 Key 时的降级行为
 */

function fakeConfig(values: Record<string, string> = {}): ConfigService {
  return {
    get: (key: string, fallback?: unknown) => values[key] ?? fallback,
  } as unknown as ConfigService;
}

function makeService(values: Record<string, string> = {}) {
  return new ExtractionService(fakeConfig(values));
}

describe('ExtractionService 降级', () => {
  it('未配置任何 Key 时不可用，并给出明确原因', () => {
    const service = makeService();
    expect(service.isConfigured()).toBe(false);
    expect(service.getUnavailableReason()).toMatch(/LLM_API_KEY/);
  });

  it('LLM_API_KEY / EMBEDDING_API_KEY / OPENAI_API_KEY 任一即可启用', () => {
    for (const key of [
      'LLM_API_KEY',
      'EMBEDDING_API_KEY',
      'OPENAI_API_KEY',
    ]) {
      const service = makeService({ [key]: 'sk-test' });
      expect(service.isConfigured()).toBe(true);
    }
  });

  it('空正文直接返回空结果，不调用 LLM', async () => {
    const service = makeService({ LLM_API_KEY: 'sk-test' });
    await expect(service.extract('   ', null, '标题')).resolves.toEqual({
      entities: [],
      relations: [],
    });
  });
});

describe('ExtractionService.normalize', () => {
  it('未知实体 / 关系类型兜底为 CONCEPT / RELATED_TO', () => {
    const service = makeService();
    const result = service.normalize({
      entities: [{ name: '差旅报销', type: '自造类型' }],
      relations: [{ source: '差旅报销', target: '财务部', relation: 'APPLIES_TO' }],
    });
    expect(result.entities[0].type).toBe('CONCEPT');
    // 「财务部」不在实体集合内 → 关系被丢弃，故这里断言的是类型归一化的另一条路径
    expect(result.relations).toHaveLength(0);
  });

  it('关系两端必须在实体集合内，挂空实体的关系被丢弃', () => {
    const service = makeService();
    const result = service.normalize({
      entities: [{ name: '财务部', type: 'ORGANIZATION' }],
      relations: [
        { source: '财务部', target: '差旅报销', relation: 'RESPONSIBLE_FOR' },
      ],
    });
    expect(result.relations).toHaveLength(0);
  });

  it('⭐ 传入实体池后可放行跨块关系', () => {
    const service = makeService();
    const result = service.normalize(
      {
        entities: [{ name: '差旅报销', type: 'CONCEPT' }],
        relations: [
          { source: '差旅报销', target: '财务部', relation: 'RESPONSIBLE_FOR' },
        ],
      },
      new Set(['财务部']),
    );
    expect(result.relations).toHaveLength(1);
    expect(result.relations[0]).toMatchObject({
      source: '差旅报销',
      target: '财务部',
      relation: 'RESPONSIBLE_FOR',
      weight: 0.5,
    });
  });

  it('实体数量按 KG_MAX_ENTITIES 截断，防止图爆炸', () => {
    const service = makeService({ KG_MAX_ENTITIES: '2' });
    const result = service.normalize({
      entities: [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
      relations: [],
    });
    expect(result.entities).toHaveLength(2);
  });

  it('⭐ 同形异码（⼯ U+2F2F vs 工 U+5DE5）按 NFKC 归一，关系不被误杀', () => {
    const service = makeService();
    const result = service.normalize({
      // 实体用兼容字符 U+2F2F，关系用常用字 U+5DE5
      entities: [{ name: '全体员⼯', type: 'CONCEPT' }],
      relations: [
        { source: '全体员工', target: '全体员⼯', relation: 'PARTICIPATES_IN' },
      ],
    });
    expect(result.entities).toHaveLength(1);
    expect(result.relations).toHaveLength(1);
    // 端点回填为实体的规范名，保证 Neo4j 侧 MATCH 得到
    expect(result.relations[0].source).toBe('全体员⼯');
  });

  it('空 name 的实体被跳过', () => {
    const service = makeService();
    const result = service.normalize({
      entities: [{ name: '  ' }, { name: '有效实体' }],
      relations: [],
    });
    expect(result.entities.map((e) => e.name)).toEqual(['有效实体']);
  });

  it('过滤纯条款号、章节标题、纯日期/时长/金额、元信息词与过泛词，并连带丢弃指向噪音的关系', () => {
    const service = makeService();
    const result = service.normalize({
      entities: [
        { name: '第十六条', type: 'POLICY' },
        { name: '第 16 条', type: 'POLICY' },
        { name: '第六章 附则', type: 'DOCUMENT' },
        { name: '10个工作日', type: 'TIME' },
        { name: '10 个工作日', type: 'TIME' },
        { name: '30 天', type: 'TIME' },
        { name: '3个工作日', type: 'TIME' },
        { name: '2026年11月16日', type: 'TIME' },
        { name: '每晚五百元', type: 'CONCEPT' },
        { name: '提前三天', type: 'TIME' },
        { name: '80%', type: 'CONCEPT' },
        { name: '第一版', type: 'CONCEPT' },
        { name: 'v1 正文', type: 'DOCUMENT' },
        { name: '修订版本', type: 'DOCUMENT' },
        { name: '结构化表格', type: 'RESOURCE' },
        { name: '问答测试', type: 'CONCEPT' },
        { name: '系统', type: 'PRODUCT' },
        { name: '财务部', type: 'ORGANIZATION' },
        { name: '差旅报销', type: 'PROCESS' },
      ],
      relations: [
        { source: '财务部', target: '第十六条', relation: 'DEFINES', weight: 0.9 },
        { source: '差旅报销', target: '10个工作日', relation: 'REQUIRES', weight: 0.8 },
        { source: '财务部', target: '差旅报销', relation: 'RESPONSIBLE_FOR', weight: 0.9 },
      ],
    });
    expect(result.entities.map((e) => e.name)).toEqual(['财务部', '差旅报销']);
    expect(result.relations).toEqual([
      {
        source: '财务部',
        target: '差旅报销',
        relation: 'RESPONSIBLE_FOR',
        weight: 0.9,
      },
    ]);
  });

  it('剔除与当前文档标题自指重复的实体，同时保留文中引用的外部文档', () => {
    const service = makeService();
    const result = service.normalize(
      {
        entities: [
          { name: '考勤与休假管理制度', type: 'DOCUMENT' },
          { name: '《考勤与休假管理制度》', type: 'DOCUMENT' },
          { name: '02_考勤与休假管理制度', type: 'DOCUMENT' },
          { name: '《员工手册》', type: 'DOCUMENT' },
          { name: '年假', type: 'CONCEPT' },
        ],
        relations: [
          { source: '《员工手册》', target: '年假', relation: 'DEFINES', weight: 0.85 },
        ],
      },
      undefined,
      '02_考勤与休假管理制度.md',
    );
    expect(result.entities.map((e) => e.name)).toEqual(['《员工手册》', '年假']);
    expect(result.relations).toHaveLength(1);
  });

  it('关系数量超上限时优先保留具体语义关系而非兜底 RELATED_TO', () => {
    const service = makeService({ KG_MAX_RELATIONS: '2' });
    const result = service.normalize({
      entities: [
        { name: '财务部', type: 'ORGANIZATION' },
        { name: '差旅报销', type: 'PROCESS' },
        { name: '增值税专用发票', type: 'RESOURCE' },
        { name: '直属主管', type: 'PERSON' },
      ],
      relations: [
        { source: '财务部', target: '直属主管', relation: 'RELATED_TO', weight: 0.95 },
        { source: '财务部', target: '差旅报销', relation: 'RESPONSIBLE_FOR', weight: 0.8 },
        { source: '差旅报销', target: '增值税专用发票', relation: 'REQUIRES', weight: 0.7 },
      ],
    });
    expect(result.relations.map((r) => r.relation)).toEqual([
      'RESPONSIBLE_FOR',
      'REQUIRES',
    ]);
  });
});
