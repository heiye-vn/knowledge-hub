import { describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { EntityManager } from 'typeorm';
import { GraphBuildService } from './graph-build.service.js';
import type { ChunkingService } from '../rag/chunking.service.js';
import type { ExtractionService } from './extraction.service.js';
import type { DocumentAccessScope } from '../document/document-access.js';

function fakeConfig(values: Record<string, string> = {}): ConfigService {
  return {
    get: (key: string, fallback?: unknown) => values[key] ?? fallback,
  } as unknown as ConfigService;
}

function makeRecord(map: Record<string, unknown>) {
  return {
    get: (key: string) => map[key],
  };
}

function makeMockService(options: {
  sessionRunImpl?: (cypher: string, params?: Record<string, unknown>) => unknown;
  pgDocIds?: string[];
  pgAllPublishedIds?: string[];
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

  const qb = {
    select: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    andWhere: vi.fn().mockReturnThis(),
    getRawMany: vi.fn(async () =>
      (options.pgDocIds ?? []).map((id) => ({ id })),
    ),
  };

  const em = {
    createQueryBuilder: vi.fn(() => qb),
    find: vi.fn(async () =>
      (options.pgAllPublishedIds ?? options.pgDocIds ?? []).map((id) => ({ id })),
    ),
  } as unknown as EntityManager;

  const service = new GraphBuildService(
    fakeConfig(),
    {} as ChunkingService,
    {} as ExtractionService,
    em,
  );
  Object.defineProperty(service, 'driver', { value: driver, writable: true });

  return { service, cypherCalls, session, em, qb };
}

const USER_SCOPE: DocumentAccessScope = {
  unrestricted: false,
  userId: 'u-1',
  teamIds: ['team-1'],
};

describe('GraphBuildService.getOverview / 溯源 / 覆盖率 / 孤儿清理 (纯单测)', () => {
  it('Neo4j 未启用或不可用时静默降级，明确标记 neo4jAvailable=false', async () => {
    const config = fakeConfig({ NEO4J_ENABLED: 'false' });
    const service = new GraphBuildService(
      config,
      {} as ChunkingService,
      {} as ExtractionService,
    );
    await service.onModuleInit();

    expect(service.isAvailable()).toBe(false);
    const overview = await service.getOverview({ scope: 'public' });

    expect(overview.neo4jAvailable).toBe(false);
    expect(overview.scope).toBe('public');
    expect(overview.includeDocuments).toBe(false);
    expect(overview.focusedDocument).toBeNull();
    expect(overview.documents).toEqual([]);
    expect(overview.nodes).toEqual([]);
    expect(overview.edges).toEqual([]);
    expect(overview.stats).toEqual({
      nodeCount: 0,
      edgeCount: 0,
      documentCount: 0,
      entityCount: 0,
      tagCount: 0,
      mentionCount: 0,
      relatedCount: 0,
      entityTypes: [],
    });
    expect(overview.topEntities).toEqual([]);
    expect(overview.recentNodes).toEqual([]);
    expect(overview.entityTypes).toEqual([]);
  });

  it('默认返回核心实体骨架（不含文档节点），并带出左侧文档列表与视图切片参数', async () => {
    let callIndex = 0;
    const { service, cypherCalls } = makeMockService({
      sessionRunImpl: () => {
        callIndex += 1;
        if (callIndex === 1) {
          return {
            records: [
              makeRecord({
                documentCount: 2,
                entityCount: 15,
                relatedCount: 12,
                mentionCount: 28,
              }),
            ],
          };
        }
        if (callIndex === 2) {
          return {
            records: [
              makeRecord({ type: 'ORGANIZATION', count: 5 }),
              makeRecord({ type: 'PROCESS', count: 4 }),
            ],
          };
        }
        if (callIndex === 3) {
          return {
            records: [
              makeRecord({
                id: 'doc-1',
                title: '差旅报销规范',
                summary: '差旅规范摘要',
                categoryId: 'cat-1',
                tags: '财务,报销',
                isPublic: true,
                teamId: null,
                authorId: 'u-1',
                updatedAt: '2026-12-04T10:00:00Z',
                chunkCount: 4,
                entityCount: 8,
              }),
            ],
          };
        }
        if (callIndex === 4) {
          return {
            records: [
              makeRecord({
                name: '财务部',
                type: 'ORGANIZATION',
                description: '负责差旅审批',
                aliases: ['财务中心'],
                docCount: 2,
                mentions: 6,
                relDegree: 4,
                score: 28,
              }),
              makeRecord({
                name: '差旅报销',
                type: 'PROCESS',
                description: '返程报销流程',
                aliases: [],
                docCount: 1,
                mentions: 4,
                relDegree: 3,
                score: 18,
              }),
            ],
          };
        }
        return {
          records: [
            makeRecord({
              source: '财务部',
              target: '差旅报销',
              relation: 'RESPONSIBLE_FOR',
              weight: 0.9,
            }),
          ],
        };
      },
    });

    const overview = await service.getOverview(
      { scope: 'public', categoryId: 'cat-1', entityLimit: 30 },
      USER_SCOPE,
    );

    expect(overview.neo4jAvailable).toBe(true);
    expect(overview.scope).toBe('public');
    expect(overview.includeDocuments).toBe(false);
    expect(overview.documents).toHaveLength(1);
    expect(overview.documents[0]).toMatchObject({
      id: 'doc-1',
      title: '差旅报销规范',
      tags: ['财务', '报销'],
      entityCount: 8,
      chunkCount: 4,
    });
    expect(overview.nodes).toHaveLength(2);
    expect(overview.nodes.every((n) => n.kind === 'entity')).toBe(true);
    expect(overview.edges).toEqual([
      {
        source: 'entity:财务部',
        target: 'entity:差旅报销',
        relation: 'RESPONSIBLE_FOR',
        kind: 'related',
        weight: 0.9,
      },
    ]);
    expect(overview.topEntities[0]).toMatchObject({
      name: '财务部',
      type: 'ORGANIZATION',
      docCount: 2,
      relDegree: 4,
      mentions: 6,
    });
    // 严格遵守 retrieve 零越权边界
    expect(cypherCalls[0].params).toMatchObject({
      unrestricted: false,
      accessUserId: 'u-1',
      accessTeamIds: ['team-1'],
      viewScope: 'public',
      categoryId: 'cat-1',
    });
  });

  it('开启 includeDocuments=true 时叠加文档节点与提及边', async () => {
    let callIndex = 0;
    const { service } = makeMockService({
      sessionRunImpl: () => {
        callIndex += 1;
        if (callIndex === 1) {
          return {
            records: [
              makeRecord({
                documentCount: 1,
                entityCount: 1,
                relatedCount: 0,
                mentionCount: 2,
              }),
            ],
          };
        }
        if (callIndex === 2) {
          return { records: [makeRecord({ type: 'ORGANIZATION', count: 1 })] };
        }
        if (callIndex === 3) {
          return {
            records: [
              makeRecord({
                id: 'doc-1',
                title: '差旅报销规范',
                summary: '',
                categoryId: null,
                tags: null,
                isPublic: true,
                teamId: null,
                authorId: 'u-1',
                updatedAt: '2026-12-04T10:00:00Z',
                chunkCount: 2,
                entityCount: 1,
              }),
            ],
          };
        }
        if (callIndex === 4) {
          return {
            records: [
              makeRecord({
                name: '财务部',
                type: 'ORGANIZATION',
                description: null,
                aliases: [],
                docCount: 1,
                mentions: 2,
                relDegree: 0,
                score: 7,
              }),
            ],
          };
        }
        if (callIndex === 5) {
          return { records: [] };
        }
        return {
          records: [
            makeRecord({
              docId: 'doc-1',
              docTitle: '差旅报销规范',
              summary: '规范摘要',
              updatedAt: '2026-12-04T10:00:00Z',
              entityNames: ['财务部'],
            }),
          ],
        };
      },
    });

    const overview = await service.getOverview(
      { includeDocuments: true },
      USER_SCOPE,
    );

    expect(overview.includeDocuments).toBe(true);
    expect(overview.nodes.some((n) => n.kind === 'document' && n.id === 'doc:doc-1')).toBe(true);
    expect(overview.edges).toEqual([
      {
        source: 'doc:doc-1',
        target: 'entity:财务部',
        relation: '提及',
        kind: 'mentions',
      },
    ]);
  });

  it('getEntityDetail 返回实体元数据、可见关系与按文档聚合的原文分块', async () => {
    let callIndex = 0;
    const { service } = makeMockService({
      sessionRunImpl: () => {
        callIndex += 1;
        if (callIndex === 1) {
          return {
            records: [
              makeRecord({
                name: '财务部',
                type: 'ORGANIZATION',
                description: '负责差旅审批',
                aliases: ['财务中心'],
                docCount: 1,
                mentions: 2,
              }),
            ],
          };
        }
        if (callIndex === 2) {
          return {
            records: [
              makeRecord({
                name: '差旅报销',
                type: 'PROCESS',
                description: '报销流程',
                relation: 'RESPONSIBLE_FOR',
                weight: 0.9,
                sourceChunkIds: ['c-1'],
                outbound: true,
              }),
            ],
          };
        }
        return {
          records: [
            makeRecord({
              documentId: 'doc-1',
              title: '差旅报销规范',
              summary: '摘要',
              categoryId: 'cat-1',
              updatedAt: '2026-12-04T10:00:00Z',
              isPublic: true,
              chunkId: 'c-1',
              heading: '第一章',
              content: '财务部负责差旅报销审核。',
              chunkIndex: 0,
            }),
            makeRecord({
              documentId: 'doc-1',
              title: '差旅报销规范',
              summary: '摘要',
              categoryId: 'cat-1',
              updatedAt: '2026-12-04T10:00:00Z',
              isPublic: true,
              chunkId: 'c-2',
              heading: '第二章',
              content: '返程后 5 个工作日内提交财务部。',
              chunkIndex: 1,
            }),
          ],
        };
      },
    });

    const detail = await service.getEntityDetail({ name: '财务部' }, USER_SCOPE);

    expect(detail.neo4jAvailable).toBe(true);
    expect(detail.entity).toEqual({
      name: '财务部',
      type: 'ORGANIZATION',
      description: '负责差旅审批',
      aliases: ['财务中心'],
      mentions: 2,
      docCount: 1,
    });
    expect(detail.relations).toHaveLength(1);
    expect(detail.relations[0]).toMatchObject({
      relation: 'RESPONSIBLE_FOR',
      direction: 'out',
      entity: { name: '差旅报销' },
    });
    expect(detail.sources).toHaveLength(1);
    expect(detail.sources[0].chunks).toHaveLength(2);
  });

  it('expandEntitySubgraph 支持 2 跳邻居子图展开并返回可见边', async () => {
    let callIndex = 0;
    const { service } = makeMockService({
      sessionRunImpl: () => {
        callIndex += 1;
        if (callIndex === 1) {
          return {
            records: [
              makeRecord({
                name: '财务部',
                type: 'ORGANIZATION',
                description: null,
                aliases: [],
                docCount: 1,
                mentions: 3,
              }),
            ],
          };
        }
        if (callIndex === 2) {
          return {
            records: [
              makeRecord({
                name: '差旅报销',
                type: 'PROCESS',
                description: null,
                aliases: [],
                docCount: 0,
                mentions: 0,
              }),
            ],
          };
        }
        if (callIndex === 3) {
          return {
            records: [
              makeRecord({
                name: '增值税专用发票',
                type: 'RESOURCE',
                description: null,
                aliases: [],
                docCount: 0,
                mentions: 0,
              }),
            ],
          };
        }
        return {
          records: [
            makeRecord({
              source: '财务部',
              target: '差旅报销',
              relation: 'RESPONSIBLE_FOR',
              weight: 0.9,
            }),
            makeRecord({
              source: '差旅报销',
              target: '增值税专用发票',
              relation: 'REQUIRES',
              weight: 0.85,
            }),
          ],
        };
      },
    });

    const sub = await service.expandEntitySubgraph(
      { name: '财务部', hops: 2, limit: 20 },
      USER_SCOPE,
    );

    expect(sub.neo4jAvailable).toBe(true);
    expect(sub.hops).toBe(2);
    expect(sub.nodes.map((n) => n.name)).toEqual([
      '财务部',
      '差旅报销',
      '增值税专用发票',
    ]);
    expect(sub.edges).toHaveLength(2);
  });

  it('getCoverage 正确统计覆盖率；管理员可见孤儿文档数、普通用户返回 null', async () => {
    const { service } = makeMockService({
      pgDocIds: ['doc-1', 'doc-2'],
      pgAllPublishedIds: ['doc-1', 'doc-2'],
      sessionRunImpl: (cypher) => {
        if (cypher.includes('count(DISTINCT d)')) {
          return { records: [makeRecord({ cnt: 2 })] };
        }
        return {
          records: [
            makeRecord({ id: 'doc-1' }),
            makeRecord({ id: 'doc-2' }),
            makeRecord({ id: 'orphan-1' }),
            makeRecord({ id: 'orphan-2' }),
          ],
        };
      },
    });

    const userCov = await service.getCoverage({ scope: 'all' }, USER_SCOPE, false);
    expect(userCov).toEqual({
      neo4jAvailable: true,
      scope: 'all',
      publishedCount: 2,
      indexedCount: 2,
      missingCount: 0,
      coverageRate: 1,
      orphanCount: null,
    });

    const adminCov = await service.getCoverage({ scope: 'all' }, USER_SCOPE, true);
    expect(adminCov.orphanCount).toBe(2);
  });

  it('syncOrphans 找出 Neo4j 中已与 PG 失联的孤儿文档并级联清理', async () => {
    const { service, cypherCalls } = makeMockService({
      pgAllPublishedIds: ['doc-1'],
      sessionRunImpl: (cypher) => {
        if (cypher.includes('RETURN d.id AS id')) {
          return {
            records: [
              makeRecord({ id: 'doc-1' }),
              makeRecord({ id: 'orphan-1' }),
              makeRecord({ id: 'orphan-2' }),
            ],
          };
        }
        if (cypher.includes('RETURN size(orphans) AS removed')) {
          return { records: [makeRecord({ removed: 1 })] };
        }
        return { records: [] };
      },
    });

    const res = await service.syncOrphans();

    expect(res).toEqual({
      scannedNeo4jDocs: 3,
      removedDocIds: ['orphan-1', 'orphan-2'],
      removedDocuments: 2,
      removedOrphanChunks: 1,
      removedOrphanEntities: 1,
    });
    expect(
      cypherCalls.filter((c) => c.cypher.includes('DETACH DELETE c, d')),
    ).toHaveLength(2);
  });
});
