import { describe, expect, it, vi } from 'vitest';
import type { PipelineDocument } from '../rag/types/rag.types.js';
import type { KgBuildMessage } from '../mq/messages/pipeline.messages.js';
import type { ConfigService } from '@nestjs/config';
import { KgBuildWorker } from './kg-build.worker.js';

/**
 * KG 建图 Worker 纯单测（不依赖 Redis / Neo4j / PG / Mongo）
 *
 * 覆盖业务语义：
 * - DELETE / BUILD_BY_DOC_IDS / BUILD_ALL 三种消息的分支
 * - 建图失败汇总后抛错（触发 BullMQ 重试）
 * - 未支持的消息类型直接忽略
 */

function fakeConfig(values: Record<string, string> = {}): ConfigService {
  return {
    get: (key: string, fallback?: unknown) => values[key] ?? fallback,
  } as unknown as ConfigService;
}

function doc(id: string): PipelineDocument {
  return {
    id,
    title: `文档-${id}`,
    content: '正文',
    status: 1,
  } as PipelineDocument;
}

function makeWorker(options: {
  loaded?: PipelineDocument[];
  failed?: Array<{ documentId: string; message: string }>;
}) {
  const deleteForDocument = vi.fn(async () => undefined);
  const buildBatch = vi.fn(async (docs: PipelineDocument[]) => ({
    succeeded: docs.map((d) => ({
      documentId: d.id,
      chunks: 1,
      entities: 2,
      relations: 1,
      failedChunks: 0,
    })),
    failed: options.failed ?? [],
  }));

  const graphBuildService = {
    isAvailable: () => true,
    buildBatch,
    deleteForDocument,
  };

  const em = {
    findOne: async () => null,
    find: async () => [],
  };

  const worker = new KgBuildWorker(
    fakeConfig(),
    graphBuildService as never,
    em as never,
  );
  // 绕过私有加载方法：注入假数据源
  Object.defineProperty(worker, 'loadDocumentsByIds', {
    value: vi.fn(async (ids: string[]) =>
      (options.loaded ?? []).filter((d) => ids.includes(d.id)),
    ),
  });
  Object.defineProperty(worker, 'loadAllPublishedDocuments', {
    value: vi.fn(async () => options.loaded ?? []),
  });

  return { worker, buildBatch, deleteForDocument };
}

const msg = (over: Partial<KgBuildMessage> = {}): KgBuildMessage => ({
  taskId: 'kg-task-1',
  type: 'BUILD_BY_DOC_IDS',
  documentIds: ['d1', 'd2'],
  ...over,
});

describe('KgBuildWorker.processMessage', () => {
  it('按 ID 建图：加载文档 → buildBatch', async () => {
    const { worker, buildBatch } = makeWorker({ loaded: [doc('d1')] });
    await worker.processMessage(msg({ documentIds: ['d1'] }));
    expect(buildBatch).toHaveBeenCalledTimes(1);
    expect(buildBatch.mock.calls[0][0]).toHaveLength(1);
  });

  it('BUILD_ALL：全量已发布文档', async () => {
    const { worker, buildBatch } = makeWorker({
      loaded: [doc('d1'), doc('d2')],
    });
    await worker.processMessage(msg({ type: 'BUILD_ALL', documentIds: undefined }));
    expect(buildBatch).toHaveBeenCalledTimes(1);
    expect(buildBatch.mock.calls[0][0]).toHaveLength(2);
  });

  it('DELETE_BY_DOC_IDS：逐篇清理图谱，不调 buildBatch', async () => {
    const { worker, buildBatch, deleteForDocument } = makeWorker({});
    await worker.processMessage(msg({ type: 'DELETE_BY_DOC_IDS' }));
    expect(deleteForDocument).toHaveBeenCalledTimes(2);
    expect(buildBatch).not.toHaveBeenCalled();
  });

  it('⭐ 建图失败汇总后抛错，触发 BullMQ 重试机制', async () => {
    const { worker } = makeWorker({
      loaded: [doc('d1')],
      failed: [{ documentId: 'd1', message: 'Neo4j 写入超时' }],
    });
    await expect(worker.processMessage(msg())).rejects.toThrow(/KG 建图部分失败/);
  });

  it('无有效文档时不报错也不建图', async () => {
    const { worker, buildBatch } = makeWorker({ loaded: [] });
    await expect(worker.processMessage(msg())).resolves.toBeUndefined();
    expect(buildBatch).not.toHaveBeenCalled();
  });

  it('未支持的消息类型直接忽略', async () => {
    const { worker, buildBatch } = makeWorker({});
    await expect(
      worker.processMessage(msg({ type: 'BY_CATEGORY' as never })),
    ).resolves.toBeUndefined();
    expect(buildBatch).not.toHaveBeenCalled();
  });

  it('BUILD_ALL：队列可用时按已发布 ID 拆分为单篇子任务，不一次性加载全库正文', async () => {
    const buildBatch = vi.fn();
    const enqueueBuildByDocIds = vi.fn(
      async (ids: string[]) => `child-${ids[0]}`,
    );
    const em = {
      find: vi.fn(async () => [{ id: '101' }, { id: '102' }]),
      findOne: vi.fn(async () => null),
    };
    const worker = new KgBuildWorker(
      fakeConfig(),
      { isAvailable: () => true, buildBatch, deleteForDocument: vi.fn() } as never,
      em as never,
      { isAvailable: () => true, enqueueBuildByDocIds } as never,
    );

    const result = await worker.processMessage(
      msg({ type: 'BUILD_ALL', documentIds: undefined }),
    );

    expect(result).toEqual({
      dispatched: 2,
      taskIds: ['child-101', 'child-102'],
    });
    expect(enqueueBuildByDocIds).toHaveBeenNthCalledWith(1, ['101']);
    expect(enqueueBuildByDocIds).toHaveBeenNthCalledWith(2, ['102']);
    expect(buildBatch).not.toHaveBeenCalled();
    expect(em.findOne).not.toHaveBeenCalled();
  });

  it('BUILD_BY_DOC_IDS：多文档去重后拆分为单篇子任务隔离失败', async () => {
    const buildBatch = vi.fn();
    const enqueueBuildByDocIds = vi.fn(
      async (ids: string[]) => `child-${ids[0]}`,
    );
    const worker = new KgBuildWorker(
      fakeConfig(),
      { isAvailable: () => true, buildBatch, deleteForDocument: vi.fn() } as never,
      { find: vi.fn(), findOne: vi.fn() } as never,
      { isAvailable: () => true, enqueueBuildByDocIds } as never,
    );

    const result = await worker.processMessage(
      msg({ documentIds: ['d1', 'd2', 'd1'] }),
    );

    expect(result).toEqual({
      dispatched: 2,
      taskIds: ['child-d1', 'child-d2'],
    });
    expect(enqueueBuildByDocIds).toHaveBeenCalledTimes(2);
    expect(buildBatch).not.toHaveBeenCalled();
  });

  it('单篇消费时跳过已下架 / 草稿 / 归档的非发布态文档', async () => {
    const buildBatch = vi.fn();
    const em = {
      findOne: vi.fn(async () => ({ id: '101', title: '草稿', status: 0 })),
      find: vi.fn(async () => []),
    };
    const worker = new KgBuildWorker(
      fakeConfig(),
      { isAvailable: () => true, buildBatch, deleteForDocument: vi.fn() } as never,
      em as never,
      { isAvailable: () => true, enqueueBuildByDocIds: vi.fn() } as never,
    );

    await worker.processMessage(msg({ documentIds: ['101'] }));

    expect(buildBatch).not.toHaveBeenCalled();
  });
});
