import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { ChunkingService } from '../rag/chunking.service.js';
import type { DocumentChunk, PipelineDocument } from '../rag/types/rag.types.js';
import type { ExtractionOutcome, ExtractionService } from './extraction.service.js';
import { GraphBuildService } from './graph-build.service.js';

function fakeConfig(values: Record<string, string> = {}): ConfigService {
  return {
    get: (key: string, fallback?: unknown) => values[key] ?? fallback,
  } as unknown as ConfigService;
}

function makeDoc(overrides: Partial<PipelineDocument> = {}): PipelineDocument {
  return {
    id: '1001',
    title: '差旅报销管理办法',
    content:
      '财务部负责差旅报销管理，制定报销标准并审核单据。出差申请必须提前三天提交，由直属主管审批后方可出行。',
    summary: '差旅报销测试文档',
    categoryId: '10',
    authorId: 'u1',
    teamId: 't1',
    isPublic: true,
    status: 1,
    tags: '财务,报销',
    ...overrides,
  };
}

function makeChunk(index: number, content: string): DocumentChunk {
  return {
    chunkId: `chunk-${index}`,
    documentId: '1001',
    documentTitle: '差旅报销管理办法',
    content,
    heading: `第${index + 1}节`,
    chunkIndex: index,
    totalChunks: 1,
    categoryId: '10',
    authorId: 'u1',
    teamId: 't1',
    isPublic: true,
    docStatus: 1,
    publishTime: null,
  };
}

function makeService(options: {
  config?: Record<string, string>;
  chunks?: DocumentChunk[];
  outcomes?: ExtractionOutcome[];
  sessionRunImpl?: (cypher: string, params?: Record<string, unknown>) => unknown;
} = {}) {
  const cypherCalls: Array<{ cypher: string; params?: Record<string, unknown> }> = [];
  const session = {
    run: vi.fn(async (cypher: string, params?: Record<string, unknown>) => {
      cypherCalls.push({ cypher, params });
      if (options.sessionRunImpl) {
        return options.sessionRunImpl(cypher, params);
      }
      return { records: [] };
    }),
    close: vi.fn(async () => undefined),
  };
  const driver = {
    session: vi.fn(() => session),
    close: vi.fn(async () => undefined),
  };

  const chunkingService = {
    chunk: vi.fn(async (_params: unknown) => options.chunks ?? []),
  };
  const extractionService = {
    extractBatch: vi.fn(
      async (_inputs: unknown, _documentTitle: string) =>
        options.outcomes ?? [],
    ),
  };

  const service = new GraphBuildService(
    fakeConfig(options.config),
    chunkingService as unknown as ChunkingService,
    extractionService as unknown as ExtractionService,
  );
  // 注入假 Neo4j driver，脱离容器纯单测
  Object.defineProperty(service, 'driver', { value: driver, writable: true });

  return {
    service,
    cypherCalls,
    session,
    chunkingService,
    extractionService,
  };
}

describe('GraphBuildService.buildForDocument 建图优化逻辑', () => {
  it('空白正文：先清理 Neo4j 旧图谱再跳过，不调用分块与 LLM 抽取', async () => {
    const { service, cypherCalls, chunkingService, extractionService } = makeService();

    const result = await service.buildForDocument(makeDoc({ content: '   \n\t  ' }));

    expect(result).toEqual({
      documentId: '1001',
      chunks: 0,
      entities: 0,
      relations: 0,
      failedChunks: 0,
      skipped: true,
      skipReason: 'empty_content',
    });
    // deleteForDocument 会执行 3 条清理 Cypher（关系来源剔除、删文档和块、清孤儿实体）
    expect(cypherCalls.some((c) => c.cypher.includes('DETACH DELETE c, d'))).toBe(true);
    expect(cypherCalls.some((c) => c.cypher.includes('MERGE (d:KnowledgeDocument'))).toBe(false);
    expect(chunkingService.chunk).not.toHaveBeenCalled();
    expect(extractionService.extractBatch).not.toHaveBeenCalled();
  });

  it('低信息量正文（极短/纯代码）：清旧图后仅保留 KnowledgeDocument 节点，跳过 LLM 抽取', async () => {
    const { service, cypherCalls, chunkingService, extractionService } = makeService();

    const result = await service.buildForDocument(
      makeDoc({ content: '```ts\nconst x = 1;\n```' }),
    );

    expect(result).toEqual({
      documentId: '1001',
      chunks: 0,
      entities: 0,
      relations: 0,
      failedChunks: 0,
      skipped: true,
      skipReason: 'low_information',
    });
    expect(cypherCalls.some((c) => c.cypher.includes('DETACH DELETE c, d'))).toBe(true);
    expect(cypherCalls.some((c) => c.cypher.includes('MERGE (d:KnowledgeDocument'))).toBe(true);
    expect(chunkingService.chunk).not.toHaveBeenCalled();
    expect(extractionService.extractBatch).not.toHaveBeenCalled();
  });

  it('分块级低信息量过滤：仅将有效文本块送入 LLM，低信息量代码块跳过抽取', async () => {
    const proseChunk = makeChunk(
      0,
      '财务部负责差旅报销管理，制定报销标准并审核单据，所有员工需遵守相关制度规定。',
    );
    const codeChunk = makeChunk(1, '```sql\nSELECT * FROM kh_document;\n```');

    const { service, extractionService } = makeService({
      chunks: [proseChunk, codeChunk],
      outcomes: [
        {
          chunkId: proseChunk.chunkId,
          result: {
            entities: [{ name: '财务部', type: 'ORGANIZATION' }],
            relations: [],
          },
        },
      ],
    });

    const result = await service.buildForDocument(makeDoc());

    expect(extractionService.extractBatch).toHaveBeenCalledTimes(1);
    expect(extractionService.extractBatch.mock.calls[0][0]).toEqual([
      {
        chunkId: proseChunk.chunkId,
        content: proseChunk.content,
        heading: proseChunk.heading,
      },
    ]);
    expect(result).toEqual({
      documentId: '1001',
      chunks: 2,
      entities: 1,
      relations: 0,
      failedChunks: 0,
      skippedChunks: 1,
      partial: false,
    });
  });

  it('失败率达到阈值（默认 0.5）时抛错重试，且不提前删除原有 Neo4j 图谱', async () => {
    const c0 = makeChunk(0, '财务部负责差旅报销管理，制定报销标准并审核员工提交的差旅单据。');
    const c1 = makeChunk(1, '研发中心负责知识库系统架构设计，确保平台稳定运行与数据安全。');

    const { service, cypherCalls } = makeService({
      chunks: [c0, c1],
      outcomes: [
        {
          chunkId: c0.chunkId,
          result: { entities: [{ name: '财务部', type: 'ORGANIZATION' }], relations: [] },
        },
        {
          chunkId: c1.chunkId,
          result: { entities: [], relations: [] },
          error: '429 rate limit',
        },
      ],
    });

    await expect(service.buildForDocument(makeDoc())).rejects.toThrow(/失败率超阈值/);
    // 先抽后删：抽取失败率超阈值时未触碰 Neo4j，旧图谱完整保留
    expect(cypherCalls).toHaveLength(0);
  });

  it('部分分块失败但低于阈值（如 1/3 < 0.5）时允许落图，并在结果中标记 partial=true', async () => {
    const c0 = makeChunk(0, '财务部负责差旅报销管理，制定报销标准并审核员工提交的差旅单据。');
    const c1 = makeChunk(1, '研发中心负责知识库系统架构设计，确保平台稳定运行与数据安全。');
    const c2 = makeChunk(2, '人事行政部负责新员工入职培训流程以及办公资产管理规范制定。');

    const { service, cypherCalls } = makeService({
      chunks: [c0, c1, c2],
      outcomes: [
        {
          chunkId: c0.chunkId,
          result: { entities: [{ name: '财务部', type: 'ORGANIZATION' }], relations: [] },
        },
        {
          chunkId: c1.chunkId,
          result: { entities: [{ name: '研发中心', type: 'ORGANIZATION' }], relations: [] },
        },
        {
          chunkId: c2.chunkId,
          result: { entities: [], relations: [] },
          error: 'timeout',
        },
      ],
    });

    const result = await service.buildForDocument(makeDoc());

    expect(result).toEqual({
      documentId: '1001',
      chunks: 3,
      entities: 2,
      relations: 0,
      failedChunks: 1,
      skippedChunks: 0,
      partial: true,
    });
    expect(cypherCalls.some((c) => c.cypher.includes('DETACH DELETE c, d'))).toBe(true);
    expect(cypherCalls.some((c) => c.cypher.includes('MERGE (x:KnowledgeEntity'))).toBe(true);
  });
});

describe('GraphBuildService.updateDocumentMetadata 原地元数据更新', () => {
  it('文档节点存在时原地更新并返回 true', async () => {
    const { service, cypherCalls } = makeService({
      sessionRunImpl: () => ({
        records: [{ get: () => 1 }],
      }),
    });

    const updated = await service.updateDocumentMetadata(makeDoc({ title: '新标题', tags: '新标签' }));

    expect(updated).toBe(true);
    expect(cypherCalls).toHaveLength(1);
    expect(cypherCalls[0].cypher).toContain('MATCH (d:KnowledgeDocument {id: $id})');
    expect(cypherCalls[0].params).toMatchObject({
      id: '1001',
      title: '新标题',
      tags: '新标签',
    });
  });

  it('文档节点不存在时返回 false，供上层回退入队建图', async () => {
    const { service } = makeService({
      sessionRunImpl: () => ({
        records: [{ get: () => 0 }],
      }),
    });

    await expect(service.updateDocumentMetadata(makeDoc())).resolves.toBe(false);
  });
});
