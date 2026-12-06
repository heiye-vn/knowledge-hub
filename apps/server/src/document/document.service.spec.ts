import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { RagOrchestrator } from '../rag/rag.orchestrator.js';
import { DocumentService } from './document.service.js';
import type { DocumentReviewService } from './document-review.service.js';
import type { DocumentEntity, DocumentStatus } from './entities/document.entity.js';
import type { SearchIndexService } from '../search/search-index.service.js';
import { DocumentStatus as Status } from './document-status.js';
import { RoleCode } from '../common/constants/roles.js';
import type { ReviewScopeService } from '../review-scope/review-scope.service.js';
import type { NotificationService } from '../notification/notification.service.js';

const categoryStub = {
  normalize: async (id?: string | null) => id?.trim() || null,
  namesByIds: async () => new Map<string, string>(),
};

const versionStub = {
  recordInitial: async () => undefined,
  recordContentChange: async () => undefined,
};

/**
 * 文档状态流转与索引联动的单元测试（不依赖 PG / ES，纯 fake）
 *
 * 背景：发布态守卫此前缺失，已归档（Archived）文档也能被重新发布并重建向量。
 * 引入审核机制后，发布语义进一步分叉（需审 → 待审核；免审 → 直接发布），
 * 用测试锁住这些边界，防退化。
 *
 * 说明：审核开关默认按「免审」构造（requireApproval 缺省 false），
 * 以保持原有 publish 用例的语义；需审分支在「发布审核流程」用例组里单独覆盖。
 */

/** 最小 EntityManager 替身：只实现本文件用例用到的能力 */
interface FakeEm {
  findOne(
    entity: unknown,
    opts?: { where?: Record<string, unknown> },
  ): Promise<unknown>;
  save(doc: DocumentEntity): Promise<DocumentEntity>;
  update(
    entity: unknown,
    criteria?: unknown,
    patch?: Record<string, unknown>,
  ): Promise<undefined>;
  find(entity?: unknown, opts?: unknown): Promise<unknown[]>;
  count(): Promise<number>;
  transaction(cb: (tx: FakeEm) => unknown): Promise<unknown>;
  create(entity: unknown, data: unknown): unknown;
}

function makeDoc(status: DocumentStatus): DocumentEntity {
  return {
    id: '1001',
    title: '测试文档',
    status,
    publishTime: null,
  } as unknown as DocumentEntity;
}

function makeService(
  doc: DocumentEntity | null,
  opts: {
    rag?: boolean;
    search?: boolean;
    kgQueue?: boolean;
    /** 是否开启发布审核（默认 false = 免审） */
    requireApproval?: boolean;
    content?: string;
    contentVersion?: number;
    reviewScope?: Partial<ReviewScopeService>;
    notifications?: Partial<NotificationService>;
  } = {},
) {
  const saved: DocumentEntity[] = [];
  const savedContents: Array<Record<string, unknown>> = [];
  const contentUpdates: Array<{
    criteria: unknown;
    patch?: Record<string, unknown>;
  }> = [];

  const em: FakeEm = {
    // 元数据查询返回 doc；正文查询（where 带 documentId）返回内容行
    findOne: async (_entity, opts2) => {
      if (opts2?.where && 'documentId' in opts2.where) {
        return {
          documentId: opts2.where.documentId,
          content: opts.content ?? '正文内容',
          version: opts.contentVersion ?? 1,
        };
      }
      return doc;
    },
    save: async (d: DocumentEntity) => {
      const value = d as unknown as Record<string, unknown>;
      if ('documentId' in value) savedContents.push(value);
      else saved.push(d);
      return d;
    },
    update: async (_entity, criteria, patch) => {
      contentUpdates.push({ criteria, patch });
      return undefined;
    },
    find: async () => [],
    count: async () => 0,
    transaction: async (cb) => cb(em),
    create: (_e, data) => data,
  };

  const ragOrchestrator = {
    isAvailable: () => opts.rag !== false,
    indexDocument: async (d: { id: string }) => ({
      documentId: d.id,
      chunks: 3,
    }),
    deleteDocument: async () => undefined,
    updateVisibility: async () => 1,
  };

  const searchIndexService = {
    isAvailable: () => opts.search !== false,
    indexDocument: async () => undefined,
    deleteDocument: async () => undefined,
    updateVisibility: async () => 1,
  };

  const graphBuildService = {
    isEnabled: () => true,
    isAvailable: () => true,
    updateVisibility: async () => undefined,
    updateDocumentMetadata: vi.fn(async () => true),
  };

  const kgBuildPublisher = {
    isEnabled: () => opts.kgQueue !== false,
    isAvailable: () => opts.kgQueue !== false,
    enqueueBuildByDocIds: async () => 'kg-task-id',
    enqueueDeleteByDocIds: async () => 'kg-task-id',
  };

  const createdReviews: Array<{ documentId: string; beforeStatus: number }> = [];
  const withdrawnReviews: Array<{ documentId: string }> = [];
  const reviewService = {
    isRequireApproval: () => opts.requireApproval === true,
    createPendingReview: async (
      documentId: string,
      beforeStatus: number,
    ) => {
      createdReviews.push({ documentId, beforeStatus });
      return { id: 'review-1', documentId, beforeStatus };
    },
    loadPendingReview: vi.fn(async () => ({
      id: 'review-1',
      documentId: doc?.id ?? '1001',
      reviewResult: null,
    })),
    approve: async () => ({ id: 'review-1', documentId: doc?.id ?? '1001' }),
    reject: async () => ({ id: 'review-1', documentId: doc?.id ?? '1001' }),
    withdrawByDocumentId: vi.fn(async (documentId: string) => {
      withdrawnReviews.push({ documentId });
      return { id: 'review-1', documentId };
    }),
    listTasks: vi.fn(async () => ({ items: [], total: 0, page: 1, pageSize: 20 })),
    getPendingCount: vi.fn(async () => 0),
    getCurrentReview: vi.fn(async () => null),
    getReviewHistory: vi.fn(async () => []),
  };

  const versions = {
    recordInitial: vi.fn(async () => undefined),
    recordContentChange: vi.fn(async () => undefined),
  };

  const outbox = {
    record: vi.fn(async () => 'outbox-1'),
  };

  const service = new DocumentService(
    em as never,
    ragOrchestrator as unknown as RagOrchestrator,
    searchIndexService as unknown as SearchIndexService,
    kgBuildPublisher as never,
    reviewService as unknown as DocumentReviewService,
    graphBuildService as never,
    outbox as never,
    categoryStub as never,
    versions as never,
    { record: vi.fn() } as never,
    undefined,
    opts.reviewScope as ReviewScopeService | undefined,
    opts.notifications as NotificationService | undefined,
  );

  return {
    service,
    em,
    saved,
    savedContents,
    contentUpdates,
    versions,
    createdReviews,
    withdrawnReviews,
    reviewService,
    outbox,
    ragOrchestrator,
    searchIndexService,
    kgBuildPublisher,
    graphBuildService,
  };
}

describe('DocumentService.publish 状态守卫', () => {
  it('草稿可以发布', async () => {
    const { service } = makeService(makeDoc(0));
    await expect(service.publish('1001')).resolves.toMatchObject({
      indexed: true,
      chunks: 3,
    });
  });

  it('已发布文档可再次发布（重建索引）', async () => {
    const { service } = makeService(makeDoc(1));
    await expect(service.publish('1001')).resolves.toMatchObject({
      indexed: true,
    });
  });

  it('已归档文档不允许发布（归档是终态）', async () => {
    const { service, saved } = makeService(makeDoc(2));
    await expect(service.publish('1001')).rejects.toThrow(BadRequestException);
    // 被拒绝时不应产生任何写库动作
    expect(saved).toHaveLength(0);
  });

  it('待审核文档不允许再次发布', async () => {
    const { service } = makeService(makeDoc(3));
    await expect(service.publish('1001')).rejects.toThrow(BadRequestException);
  });

  it('文档不存在时抛 NotFound', async () => {
    const { service } = makeService(null);
    await expect(service.publish('1001')).rejects.toThrow(NotFoundException);
  });
});

/**
 * 两条索引链路的「可用性分开判定」：
 * RAG 需要 ES + Embedding Key，Search 只需要 ES。
 * 没配 Key 时不能把文档搜索一起判死，确保基础全文检索依然可用。
 */
describe('DocumentService.publish 双索引', () => {
  it('默认两条链路都可用', async () => {
    const { service } = makeService(makeDoc(0));
    await expect(service.publish('1001')).resolves.toMatchObject({
      indexed: true,
      chunks: 3,
      searchIndexed: true,
    });
  });

  it('RAG 不可用（缺 Embedding Key）时，文档搜索仍写入', async () => {
    const { service } = makeService(makeDoc(0), { rag: false });
    await expect(service.publish('1001')).resolves.toMatchObject({
      indexed: false,
      chunks: 0,
      searchIndexed: true,
    });
  });

  it('两条链路都不可用时发布成功但都不索引', async () => {
    const { service } = makeService(makeDoc(0), {
      rag: false,
      search: false,
    });
    await expect(service.publish('1001')).resolves.toMatchObject({
      indexed: false,
      searchIndexed: false,
    });
  });
});

describe('DocumentService.remove 双索引清理', () => {
  it('删除已发布文档时清理向量块与文档搜索索引', async () => {
    const { service } = makeService(makeDoc(1));
    await expect(service.remove('1001')).resolves.toMatchObject({
      deleted: true,
      vectorsCleaned: true,
      searchCleaned: true,
    });
  });

  it('删除草稿 / 已归档文档不触发索引清理（本来就不在索引里）', async () => {
    for (const st of [Status.Draft, Status.Archived]) {
      const { service } = makeService(makeDoc(st));
      await expect(service.remove('1001')).resolves.toMatchObject({
        deleted: true,
        vectorsCleaned: false,
        searchCleaned: false,
        kgDeleteQueued: false,
      });
    }
  });

  it('待审核文档禁止直接删除，需先撤回提审', async () => {
    const { service } = makeService(makeDoc(Status.PendingReview));
    await expect(service.remove('1001')).rejects.toThrow(BadRequestException);
  });
});

describe('DocumentService 发布审核流程', () => {
  it('需审模式下 publish 转为待审核且不建索引', async () => {
    const { service, createdReviews } = makeService(makeDoc(0), {
      requireApproval: true,
    });
    await expect(service.publish('1001')).resolves.toMatchObject({
      status: Status.PendingReview,
      pendingApproval: true,
      reviewId: 'review-1',
    });
    expect(createdReviews).toEqual([
      { documentId: '1001', beforeStatus: Status.Draft },
    ]);
  });

  it('已发布文档改稿提审时会先清掉旧索引', async () => {
    const { service } = makeService(makeDoc(1), { requireApproval: true });
    await expect(service.submitForReview('1001')).resolves.toMatchObject({
      status: Status.PendingReview,
      indexesCleaned: { vectorsCleaned: true, searchCleaned: true },
    });
  });

  it('草稿提审不需要清索引（本来就不在索引里）', async () => {
    const { service } = makeService(makeDoc(0), { requireApproval: true });
    await expect(
      service.submitForReview('1001'),
    ).resolves.toMatchObject({
      status: Status.PendingReview,
      indexesCleaned: null,
    });
  });

  it('已归档文档不允许提审', async () => {
    const { service } = makeService(makeDoc(2), { requireApproval: true });
    await expect(service.submitForReview('1001')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('审核通过：转已发布并建索引', async () => {
    const doc = {
      ...makeDoc(3),
      authorId: 'u-author',
    } as unknown as DocumentEntity;
    const { service } = makeService(doc);
    await expect(
      service.approveReview('review-1', {}, {
        userId: '1000000000000000002',
        username: 'reviewer-zhangsan',
        realName: '审核员张三',
        roles: [RoleCode.REVIEWER],
        permissions: [],
        teamIds: [],
      }),
    ).resolves.toMatchObject({
      status: Status.Published,
      indexed: true,
      chunks: 3,
    });
  });

  it('审核驳回：回草稿', async () => {
    const doc = {
      ...makeDoc(3),
      authorId: 'u-author',
    } as unknown as DocumentEntity;
    const { service } = makeService(doc);
    await expect(
      service.rejectReview(
        'review-1',
        { reviewComment: '请补充操作步骤' },
        {
          userId: '1000000000000000002',
          username: 'reviewer-zhangsan',
          realName: '审核员张三',
          roles: [RoleCode.REVIEWER],
          permissions: [],
          teamIds: [],
        },
      ),
    ).resolves.toMatchObject({
      status: Status.Draft,
      reviewId: 'review-1',
    });
  });

  it('待审核文档可撤回提审：回草稿并关闭待审任务', async () => {
    const doc = {
      ...makeDoc(Status.PendingReview),
      authorId: 'u1',
    } as unknown as DocumentEntity;
    const { service, withdrawnReviews } = makeService(doc);
    await expect(
      service.withdrawReview('1001', {
        userId: 'u1',
        username: 'author',
        roles: [],
        permissions: [],
        teamIds: [],
      }),
    ).resolves.toEqual({
      id: '1001',
      status: Status.Draft,
      reviewId: 'review-1',
    });
    expect(withdrawnReviews).toEqual([{ documentId: '1001' }]);
  });

  it('非待审核文档（草稿 / 已发布 / 已归档）撤回提审抛 BadRequest', async () => {
    for (const st of [Status.Draft, Status.Published, Status.Archived]) {
      const { service } = makeService(makeDoc(st));
      await expect(service.withdrawReview('1001')).rejects.toThrow(
        BadRequestException,
      );
    }
  });

  it('非作者且非管理员撤回提审抛 Forbidden', async () => {
    const doc = {
      ...makeDoc(Status.PendingReview),
      authorId: 'u1',
    } as unknown as DocumentEntity;
    const { service } = makeService(doc);
    await expect(
      service.withdrawReview('1001', {
        userId: 'u2',
        username: 'other',
        roles: [],
        permissions: [],
        teamIds: [],
      }),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe('DocumentService 归档 / 下架', () => {
  it('已发布文档可归档并清索引', async () => {
    const { service } = makeService(makeDoc(1));
    await expect(service.archive('1001')).resolves.toMatchObject({
      status: Status.Archived,
      vectorsCleaned: true,
      searchCleaned: true,
    });
  });

  it('非已发布文档不可归档', async () => {
    const { service } = makeService(makeDoc(0));
    await expect(service.archive('1001')).rejects.toThrow(BadRequestException);
  });

  it('已发布文档可下架为草稿并清索引', async () => {
    const { service } = makeService(makeDoc(1));
    await expect(service.saveAsDraft('1001')).resolves.toMatchObject({
      status: Status.Draft,
      searchCleaned: true,
    });
  });

  it('非已发布文档不可下架为草稿', async () => {
    const { service } = makeService(makeDoc(3));
    await expect(service.saveAsDraft('1001')).rejects.toThrow(
      BadRequestException,
    );
  });
});

describe('DocumentService.update 编辑门禁', () => {
  it('待审核文档不可改正文', async () => {
    const { service } = makeService(makeDoc(3));
    await expect(
      service.update('1001', { content: '# 新内容' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('已发布文档不可直接改正文，提示先下架为草稿', async () => {
    const { service } = makeService(makeDoc(1));
    await expect(
      service.update('1001', { content: '# 新内容' }),
    ).rejects.toThrow('已发布文档不可直接编辑，请先下架为草稿后再修改');
  });

  it('已归档文档不可编辑', async () => {
    const { service } = makeService(makeDoc(2));
    await expect(
      service.update('1001', { title: '新标题', content: '# 新内容' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('草稿文档可以改正文', async () => {
    const { service } = makeService(makeDoc(0));
    await expect(
      service.update('1001', { content: '# 新内容' }),
    ).resolves.toMatchObject({ content: '# 新内容' });
  });

  it('PATCH 不允许直接改状态（状态走专用接口）', async () => {
    const { service } = makeService(makeDoc(0));
    await expect(service.update('1001', { status: 1 })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('PATCH 传入与当前一致的状态不受影响', async () => {
    const { service } = makeService(makeDoc(0));
    await expect(service.update('1001', { status: 0 })).resolves.toMatchObject(
      { id: '1001' },
    );
  });
});

describe('DocumentService.update 正文版本判定', () => {
  it('正文与检索元数据均未变化时不增版本、不写快照、不重建索引', async () => {
    const { service, versions, savedContents, ragOrchestrator } = makeService(
      makeDoc(0),
    );
    const indexDocument = vi.spyOn(ragOrchestrator, 'indexDocument');

    await expect(
      service.update('1001', { content: '正文内容' }),
    ).resolves.toMatchObject({ content: '正文内容' });

    expect(savedContents).toHaveLength(0);
    expect(versions.recordContentChange).not.toHaveBeenCalled();
    expect(indexDocument).not.toHaveBeenCalled();
  });

  it('正文实际变化时递增一个版本并记录前后快照', async () => {
    const { service, versions, savedContents } = makeService(makeDoc(0), {
      contentVersion: 4,
    });

    await service.update('1001', { content: '# 新内容' });

    expect(savedContents).toHaveLength(1);
    expect(savedContents[0]).toMatchObject({
      content: '# 新内容',
      version: 5,
    });
    expect(versions.recordContentChange).toHaveBeenCalledTimes(1);
    expect(versions.recordContentChange).toHaveBeenCalledWith(
      expect.objectContaining({
        previous: expect.objectContaining({
          version: 4,
          content: '正文内容',
        }),
        next: expect.objectContaining({ version: 5, content: '# 新内容' }),
      }),
      expect.anything(),
    );
  });

  it('正文相同但显式修改摘要时只同步内容摘要，不增版本', async () => {
    const { service, versions, savedContents, contentUpdates } = makeService(
      makeDoc(0),
    );

    await service.update('1001', {
      content: '正文内容',
      summary: '新摘要',
    });

    expect(savedContents).toHaveLength(0);
    expect(versions.recordContentChange).not.toHaveBeenCalled();
    expect(contentUpdates).toHaveLength(1);
    expect(contentUpdates[0]?.patch).toMatchObject({
      contentSummary: '新摘要',
    });
  });
});

describe('DocumentService.loadForIndex / findPublishedIds', () => {
  /** ids 中不存在的文档会被跳过；contents 按文档 id 给出正文（kh_document_content） */
  function makeIndexService(options: {
    ids: string[];
    contents?: Record<string, string>;
    publishedIds?: string[];
  }) {
    const contents = options.contents ?? {};

    const em = {
      // where 带 documentId → 内容表查询；否则按「id 是否在 ids 里」区分存在/不存在
      findOne: async (
        _entity: unknown,
        opts: { where: { id?: string; documentId?: string; deleted?: boolean } },
      ) => {
        if (opts.where.documentId !== undefined) {
          return { documentId: opts.where.documentId, content: contents[opts.where.documentId] ?? '' };
        }
        return options.ids.includes(opts.where.id ?? '')
          ? ({
              id: opts.where.id,
              title: `标题-${opts.where.id}`,
              status: 1,
            } as unknown as DocumentEntity)
          : null;
      },
      find: async () => (options.publishedIds ?? []).map((id) => ({ id })),
    };

    const reviewService = {
      isRequireApproval: () => true,
    };

    const service = new DocumentService(
      em as never,
      {} as unknown as RagOrchestrator,
      {} as unknown as SearchIndexService,
      {} as never,
      reviewService as unknown as DocumentReviewService,
      {} as never,
      {} as never,
      categoryStub as never,
      versionStub as never,
      { record: vi.fn() } as never,
    );

    return service;
  }

  it('loadForIndex 返回元数据 + 正文的组合', async () => {
    const service = makeIndexService({
      ids: ['1001', 'doc-2'],
      contents: { '1001': '正文一', 'doc-2': '正文二' },
    });
    const docs = await service.loadForIndex(['1001', 'doc-2']);
    expect(docs).toHaveLength(2);
    expect(docs[0]).toMatchObject({ id: '1001', title: '标题-1001', content: '正文一' });
    expect(docs[1].content).toBe('正文二');
  });

  it('loadForIndex 跳过已删除/不存在的文档，不中断整批', async () => {
    const service = makeIndexService({ ids: ['1001'], contents: { '1001': '正文' } });
    const docs = await service.loadForIndex(['1001', 'ghost']);
    expect(docs).toHaveLength(1);
    expect(docs[0].id).toBe('1001');
  });

  it('findPublishedIds 返回全部已发布未删除文档的 ID', async () => {
    const service = makeIndexService({ ids: [], publishedIds: ['a', 'b'] });
    await expect(service.findPublishedIds()).resolves.toEqual(['a', 'b']);
  });
});

describe('DocumentService 文件元数据持久化', () => {
  it('创建草稿时在同一事务保存正文和内部源文件信息', async () => {
    const saved: Record<string, unknown>[] = [];
    const tx = { create: (_entity: unknown, value: Record<string, unknown>) => value, save: async (value: Record<string, unknown>) => { saved.push(value); return value; } };
    const service = new DocumentService(
      { transaction: async (callback: (manager: typeof tx) => Promise<unknown>) => callback(tx) } as never,
      {} as never, {} as never, {} as never, { isRequireApproval: () => false } as never, {} as never, {} as never,
      categoryStub as never, versionStub as never,
      { record: vi.fn() } as never,
    );
    await service.create({ title: '架构图', content: '# 架构图' }, { fileUrl: '/documents/100/source', objectKey: 'document-imports/100/source.bin', fileName: 'arch.png', fileSize: '1024', fileExtension: 'png' });
    expect(saved[0]).toMatchObject({ title: '架构图', fileExtension: 'png', fileUrl: '/documents/100/source', status: 0 });
    expect(saved[1]).toMatchObject({ content: '# 架构图' });
  });
});

describe('DocumentService 可见性与写权限守卫（Task 3）', () => {
  const authorUser = { userId: 'u1', username: 'author', roles: [], permissions: [], teamIds: ['t1'] };
  const otherUser = { userId: 'u2', username: 'other', roles: [], permissions: [], teamIds: ['t2'] };
  const adminUser = { userId: 'u9', username: 'admin', roles: ['ROLE_ADMIN'], permissions: [], teamIds: [] };

  it('findOne: 本人无论是否发布均可读取', async () => {
    const doc = { id: '1001', authorId: 'u1', status: Status.Draft, isPublic: false } as unknown as DocumentEntity;
    const { service } = makeService(doc);
    await expect(service.findOne('1001', false, authorUser)).resolves.toEqual({
      ...doc,
      categoryName: null,
      authorName: null,
      teamName: null,
    });
  });

  it('findOne: 未发布文档非作者访问抛 Forbidden', async () => {
    const doc = { id: '1001', authorId: 'u1', status: Status.Draft, isPublic: true } as unknown as DocumentEntity;
    const { service } = makeService(doc);
    await expect(service.findOne('1001', false, otherUser)).rejects.toThrow(ForbiddenException);
  });

  it('findOne: 已发布公开文档任何用户可读', async () => {
    const doc = { id: '1001', authorId: 'u1', status: Status.Published, isPublic: true } as unknown as DocumentEntity;
    const { service } = makeService(doc);
    await expect(service.findOne('1001', false, otherUser)).resolves.toEqual({
      ...doc,
      categoryName: null,
      authorName: null,
      teamName: null,
    });
  });

  it('findOne: 已发布团队文档同团队用户可读，不同团队抛 Forbidden', async () => {
    const doc = { id: '1001', authorId: 'u1', teamId: 't1', status: Status.Published, isPublic: false } as unknown as DocumentEntity;
    const { service } = makeService(doc);
    await expect(service.findOne('1001', false, { ...otherUser, teamIds: ['t1'] })).resolves.toEqual({
      ...doc,
      categoryName: null,
      authorName: null,
      teamName: null,
    });
    await expect(service.findOne('1001', false, otherUser)).rejects.toThrow(ForbiddenException);
  });

  it('findOne: 含正文时同时回填 authorName、teamName 与当前版本号 version', async () => {
    const doc = {
      id: '1001',
      authorId: 'u1',
      teamId: 't1',
      status: Status.Published,
      isPublic: false,
    } as unknown as DocumentEntity;
    const { service, em } = makeService(doc, {
      content: '正文内容',
      contentVersion: 3,
    });
    em.find = async (entity: unknown) => {
      const name = (entity as { name?: string })?.name;
      if (name === 'UserEntity') {
        return [{ id: 'u1', username: 'zhangsan', realName: '张三' }];
      }
      if (name === 'TeamEntity') {
        return [{ id: 't1', teamName: '技术中心' }];
      }
      return [];
    };

    await expect(service.findOne('1001', true, authorUser)).resolves.toMatchObject({
      id: '1001',
      authorName: '张三',
      teamName: '技术中心',
      content: '正文内容',
      version: 3,
    });
  });

  it('assertWritable: 非作者调用 update / publish / submit / archive / saveAsDraft / remove 抛 Forbidden', async () => {
    const doc = { id: '1001', authorId: 'u1', status: Status.Draft, isPublic: false } as unknown as DocumentEntity;
    const { service } = makeService(doc);

    await expect(service.update('1001', { title: '新标题' }, otherUser)).rejects.toThrow(ForbiddenException);
    await expect(service.publish('1001', otherUser)).rejects.toThrow(ForbiddenException);
    await expect(service.submitForReview('1001', otherUser)).rejects.toThrow(ForbiddenException);
    await expect(service.archive('1001', otherUser)).rejects.toThrow(ForbiddenException);
    await expect(service.saveAsDraft('1001', otherUser)).rejects.toThrow(ForbiddenException);
    await expect(service.remove('1001', otherUser)).rejects.toThrow(ForbiddenException);
  });

  it('assertContentEditable / assertLifecycleManageable: 作者本人放行全部操作；系统管理员禁止编辑/发布他人文档，仅允许下架/归档/删除生命周期治理', async () => {
    const draftDoc = { id: '1001', authorId: 'u1', status: Status.Draft, isPublic: false } as unknown as DocumentEntity;
    const { service: draftService } = makeService(draftDoc);

    await expect(draftService.update('1001', { title: '新标题' }, authorUser)).resolves.toBeDefined();
    await expect(draftService.update('1001', { title: '管理员越权修改' }, adminUser)).rejects.toThrow(ForbiddenException);
    await expect(draftService.publish('1001', adminUser)).rejects.toThrow(ForbiddenException);
    await expect(draftService.submitForReview('1001', adminUser)).rejects.toThrow(ForbiddenException);
    await expect(draftService.remove('1001', adminUser)).resolves.toMatchObject({ id: '1001', deleted: true });

    const pubDoc = { id: '1002', authorId: 'u1', status: Status.Published, isPublic: false } as unknown as DocumentEntity;
    const { service: pubService } = makeService(pubDoc);
    await expect(pubService.saveAsDraft('1002', adminUser)).resolves.toMatchObject({ status: Status.Draft });

    const pubDoc2 = { id: '1003', authorId: 'u1', status: Status.Published, isPublic: false } as unknown as DocumentEntity;
    const { service: pubService2 } = makeService(pubDoc2);
    await expect(pubService2.archive('1003', adminUser)).resolves.toMatchObject({ status: Status.Archived });
  });

  it('update: 已发布文档仅改可见性时触发索引同步', async () => {
    const doc = {
      id: '1001',
      authorId: 'u1',
      status: Status.Published,
      isPublic: false,
      teamId: 't1',
    } as unknown as DocumentEntity;

    let syncCalled = false;
    const customSearchIndex = {
      isAvailable: () => true,
      updateVisibility: vi.fn(async () => { syncCalled = true; }),
    };

    const em: FakeEm = {
      findOne: async () => doc,
      save: async (d) => d,
      update: async () => undefined,
      find: async () => [],
      count: async () => 0,
      transaction: async (cb) => cb(em),
      create: (_e, data) => data,
    };

    const service = new DocumentService(
      em as never,
      {} as never,
      customSearchIndex as never,
      {} as never,
      { isRequireApproval: () => false } as never,
      {} as never,
      {} as never,
      categoryStub as never,
      versionStub as never,
      { record: vi.fn() } as never,
    );

    await service.update('1001', { isPublic: true }, authorUser);
    expect(customSearchIndex.updateVisibility).toHaveBeenCalledWith('1001', {
      isPublic: true,
      teamId: 't1',
      authorId: 'u1',
    });
    expect(syncCalled).toBe(true);
  });
});

describe('DocumentService.safeBackfillVisibility 存量可见性回填', () => {
  it('当存在存量缺口时，触发 ES 向量块与 KG 图谱节点可见性回填', async () => {
    const publishedDocs = [
      { id: '101', isPublic: true, teamId: 't1', authorId: 'u1' },
      { id: '102', isPublic: false, teamId: 't2', authorId: 'u2' },
    ];

    const mockRag = {
      countMissingVisibilityChunks: vi.fn(async () => 5),
      backfillVisibility: vi.fn(async () => 5),
    };

    const mockKg = {
      isAvailable: vi.fn(() => true),
      countMissingVisibilityDocs: vi.fn(async () => 2),
      updateVisibility: vi.fn(async () => undefined),
    };

    const mockEm = {
      find: vi.fn(async () => publishedDocs),
    };

    const service = new DocumentService(
      mockEm as never,
      mockRag as never,
      {} as never,
      {} as never,
      { isRequireApproval: () => false } as never,
      mockKg as never,
      {} as never,
      categoryStub as never,
      versionStub as never,
      { record: vi.fn() } as never,
    );

    const result = await service.safeBackfillVisibility();

    expect(result.backfilled).toBe(true);
    expect(result.missingChunks).toBe(5);
    expect(result.missingKgDocs).toBe(2);
    expect(mockRag.backfillVisibility).toHaveBeenCalledWith(publishedDocs);
    expect(mockKg.updateVisibility).toHaveBeenCalledTimes(2);
    expect(mockKg.updateVisibility).toHaveBeenCalledWith('101', {
      isPublic: true,
      teamId: 't1',
      authorId: 'u1',
    });
  });

  it('当探测到缺口为 0 时跳过回填', async () => {
    const mockRag = {
      countMissingVisibilityChunks: vi.fn(async () => 0),
      backfillVisibility: vi.fn(),
    };
    const mockKg = {
      countMissingVisibilityDocs: vi.fn(async () => 0),
      updateVisibility: vi.fn(),
    };
    const mockEm = {
      find: vi.fn(async () => []),
    };

    const service = new DocumentService(
      mockEm as never,
      mockRag as never,
      {} as never,
      {} as never,
      { isRequireApproval: () => false } as never,
      mockKg as never,
      {} as never,
      categoryStub as never,
      versionStub as never,
      { record: vi.fn() } as never,
    );

    const result = await service.safeBackfillVisibility();
    expect(result.backfilled).toBe(false);
    expect(mockRag.backfillVisibility).not.toHaveBeenCalled();
    expect(mockKg.updateVisibility).not.toHaveBeenCalled();
  });
});

describe('DocumentService 索引补偿 outbox', () => {
  it('RAG 索引失败写入 outbox、仍执行全文检索与 KG 入队，最后上抛原异常', async () => {
    const {
      service,
      ragOrchestrator,
      searchIndexService,
      kgBuildPublisher,
      outbox,
    } = makeService(makeDoc(Status.Draft));
    vi.spyOn(ragOrchestrator, 'indexDocument').mockRejectedValue(
      new Error('es down'),
    );
    const searchSpy = vi.spyOn(searchIndexService, 'indexDocument');
    const kgSpy = vi.spyOn(kgBuildPublisher, 'enqueueBuildByDocIds');

    await expect(service.publish('1001')).rejects.toThrow('es down');

    expect(outbox.record).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: '1001',
        target: 'rag',
        operation: 'upsert',
      }),
    );
    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(kgSpy).toHaveBeenCalledWith(['1001']);
  });

  it('文档搜索索引失败写入 outbox，但发布继续返回', async () => {
    const { service, searchIndexService, outbox } = makeService(
      makeDoc(Status.Draft),
    );
    vi.spyOn(searchIndexService, 'indexDocument').mockRejectedValue(
      new Error('bulk failed'),
    );

    const result = await service.publish('1001');

    expect(result).toMatchObject({ searchIndexed: false });
    expect(outbox.record).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: '1001',
        target: 'search',
        operation: 'upsert',
      }),
    );
  });

  it('KG 入队失败写入 outbox，但发布继续返回', async () => {
    const { service, kgBuildPublisher, outbox } = makeService(
      makeDoc(Status.Draft),
    );
    vi.spyOn(kgBuildPublisher, 'enqueueBuildByDocIds').mockRejectedValue(
      new Error('redis down'),
    );

    const result = await service.publish('1001');

    expect(result).toMatchObject({ kgQueued: false });
    expect(outbox.record).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: '1001',
        target: 'kg',
        operation: 'upsert',
      }),
    );
  });

  it('KG 队列配置开启但暂时不可用时写入 outbox 待补偿', async () => {
    const { service, kgBuildPublisher, outbox } = makeService(
      makeDoc(Status.Draft),
    );
    vi.spyOn(kgBuildPublisher, 'isEnabled').mockReturnValue(true);
    vi.spyOn(kgBuildPublisher, 'isAvailable').mockReturnValue(false);

    const result = await service.publish('1001');

    expect(result).toMatchObject({ kgQueued: false });
    expect(outbox.record).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: '1001',
        target: 'kg',
        operation: 'upsert',
      }),
    );
  });

  it('KG 元数据模式同步：节点存在时原地更新且不入队重抽，异常时写入 metadata outbox', async () => {
    const { service, graphBuildService, kgBuildPublisher, outbox } = makeService(
      makeDoc(Status.Published),
    );
    const enqueueSpy = vi.spyOn(kgBuildPublisher, 'enqueueBuildByDocIds');

    await expect(
      (service as unknown as { syncKgMetadata(doc: DocumentEntity): Promise<boolean> })
        .syncKgMetadata(makeDoc(Status.Published)),
    ).resolves.toBe(true);
    expect(graphBuildService.updateDocumentMetadata).toHaveBeenCalledTimes(1);
    expect(enqueueSpy).not.toHaveBeenCalled();

    graphBuildService.updateDocumentMetadata.mockRejectedValueOnce(
      new Error('neo4j timeout'),
    );
    await expect(
      (service as unknown as { syncKgMetadata(doc: DocumentEntity): Promise<boolean> })
        .syncKgMetadata(makeDoc(Status.Published)),
    ).resolves.toBe(false);
    expect(outbox.record).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: '1001',
        target: 'kg',
        operation: 'metadata',
      }),
    );
  });

  it('可见性同步失败写入 outbox，但不影响文档保存', async () => {
    const { service, graphBuildService, outbox } = makeService(
      makeDoc(Status.Published),
    );
    vi.spyOn(graphBuildService, 'updateVisibility').mockRejectedValue(
      new Error('neo4j down'),
    );

    const result = await service.update('1001', { isPublic: true });

    expect(result).toMatchObject({ id: '1001', isPublic: true });
    expect(outbox.record).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: '1001',
        target: 'visibility',
        operation: 'visibility',
      }),
    );
  });

  it('listChunks: 已发布文档返回 ES 切块列表，草稿文档返回空且不查 ES', async () => {
    const findByDocumentId = vi.fn().mockResolvedValue({
      total: 2,
      items: [
        {
          chunkId: 'c1',
          chunkIndex: 0,
          totalChunks: 2,
          heading: '第一章',
          content: '正文块一',
          charLength: 4,
          indexedAt: '2026-11-24T10:00:00.000Z',
        },
      ],
    });
    const publishedDoc = {
      ...makeDoc(Status.Published),
      isPublic: true,
    } as DocumentEntity;
    const em = {
      findOne: async () => publishedDoc,
      find: async () => [],
    };
    const service = new DocumentService(
      em as never,
      {} as RagOrchestrator,
      {} as SearchIndexService,
      {} as never,
      {} as DocumentReviewService,
      {} as never,
      {} as never,
      categoryStub as never,
      versionStub as never,
      {} as never,
      { findByDocumentId } as never,
    );

    const publishedRes = await service.listChunks('1001');
    expect(findByDocumentId).toHaveBeenCalledWith('1001');
    expect(publishedRes).toMatchObject({
      documentId: '1001',
      documentStatus: Status.Published,
      indexed: true,
      totalChunks: 2,
      indexedAt: '2026-11-24T10:00:00.000Z',
    });
    expect(publishedRes.items).toHaveLength(1);

    findByDocumentId.mockClear();
    const draftDoc = {
      ...makeDoc(Status.Draft),
      isPublic: true,
    } as DocumentEntity;
    const draftService = new DocumentService(
      { findOne: async () => draftDoc, find: async () => [] } as never,
      {} as RagOrchestrator,
      {} as SearchIndexService,
      {} as never,
      {} as DocumentReviewService,
      {} as never,
      {} as never,
      categoryStub as never,
      versionStub as never,
      {} as never,
      { findByDocumentId } as never,
    );
    const draftRes = await draftService.listChunks('1001');
    expect(findByDocumentId).not.toHaveBeenCalled();
    expect(draftRes).toEqual({
      documentId: '1001',
      documentStatus: Status.Draft,
      indexed: false,
      totalChunks: 0,
      indexedAt: null,
      items: [],
    });
  });
});

describe('DocumentService 审核列表关联与读取权限', () => {
  it('listReviewTasks 关联补齐文档标题、作者、分类与软删标记', async () => {
    const doc = {
      ...makeDoc(Status.PendingReview),
      id: '1001',
      title: '报销规范 v2',
      authorId: 'u1',
      categoryId: 'c1',
      deleted: false,
    } as unknown as DocumentEntity;
    const { service, em, reviewService } = makeService(doc);
    reviewService.listTasks = vi.fn(async () => ({
      items: [
        { id: 'r1', documentId: '1001', reviewResult: null, beforeStatus: 0 },
        { id: 'r2', documentId: '9999', reviewResult: null, beforeStatus: 0 },
      ],
      total: 2,
      page: 1,
      pageSize: 20,
    })) as never;
    em.find = async (entity: unknown) => {
      const name = (entity as { name?: string })?.name;
      if (name === 'DocumentEntity') return [doc];
      if (name === 'UserEntity') {
        return [{ id: 'u1', username: 'zhangsan', realName: '张三' }];
      }
      return [];
    };

    const res = await service.listReviewTasks({ status: 'pending' });
    expect(res.items[0]).toMatchObject({
      id: 'r1',
      documentTitle: '报销规范 v2',
      authorName: '张三',
      documentStatus: Status.PendingReview,
      documentDeleted: false,
    });
    expect(res.items[1]).toMatchObject({
      id: 'r2',
      documentTitle: null,
      documentDeleted: true,
    });
  });

  it('getCurrentReview / getReviewHistory 校验文档读权限', async () => {
    const privateDoc = {
      ...makeDoc(Status.Draft),
      authorId: 'u1',
      isPublic: false,
      teamId: null,
    } as unknown as DocumentEntity;
    const { service } = makeService(privateDoc);
    const otherUser = {
      userId: 'u2',
      username: 'other',
      roles: [],
      permissions: [],
      teamIds: [],
    };
    const authorUser = {
      userId: 'u1',
      username: 'author',
      roles: [],
      permissions: [],
      teamIds: [],
    };

    await expect(service.getCurrentReview('1001', otherUser)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.getReviewHistory('1001', otherUser)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.getCurrentReview('1001', authorUser)).resolves.toBeNull();
    await expect(service.getReviewHistory('1001', authorUser)).resolves.toEqual([]);
  });
});

describe('DocumentService T5 审核范围、防自审与提审通知', () => {
  it('审核员在范围内可审批通过，越权或自审抛 ForbiddenException', async () => {
    const doc = {
      ...makeDoc(Status.PendingReview),
      authorId: 'u-author',
      teamId: 't-hr',
      categoryId: 'c-rule',
    } as unknown as DocumentEntity;

    const inScopeUser = {
      userId: 'rev-1',
      username: 'rev1',
      roles: [RoleCode.REVIEWER],
      permissions: [],
      teamIds: [],
    };
    const outScopeUser = {
      userId: 'rev-2',
      username: 'rev2',
      roles: [RoleCode.REVIEWER],
      permissions: [],
      teamIds: [],
    };
    const selfReviewer = {
      userId: 'u-author',
      username: 'author',
      roles: [RoleCode.REVIEWER],
      permissions: [],
      teamIds: [],
    };
    const selfAdmin = {
      userId: 'u-author',
      username: 'admin-author',
      roles: [RoleCode.ADMIN],
      permissions: [],
      teamIds: [],
    };

    const reviewScope: Partial<ReviewScopeService> = {
      canReviewDocument: vi.fn(async (_d, actor) => {
        if (actor.userId === 'u-author') {
          return { allowed: false as const, reason: 'self_review' as const };
        }
        if (actor.userId === 'rev-1') {
          return { allowed: true };
        }
        return { allowed: false as const, reason: 'out_of_scope' as const };
      }),
    };

    const { service } = makeService(doc, { reviewScope });

    await expect(
      service.approveReview('r1', {}, inScopeUser),
    ).resolves.toMatchObject({ status: Status.Published });

    await expect(
      service.approveReview('r1', {}, outScopeUser),
    ).rejects.toThrow(new ForbiddenException('该文档不在您的审核负责范围内'));

    await expect(
      service.rejectReview('r1', { reviewComment: 'x' }, outScopeUser),
    ).rejects.toThrow(new ForbiddenException('该文档不在您的审核负责范围内'));

    await expect(
      service.approveReview('r1', {}, selfReviewer),
    ).rejects.toThrow(new ForbiddenException('不允许审核自己提交的文档'));

    await expect(
      service.approveReview('r1', {}, selfAdmin),
    ).rejects.toThrow(new ForbiddenException('不允许审核自己提交的文档'));
  });

  it('纯 ROLE_ADMIN 调 listReviewTasks / getPendingReviewCount 拿到空范围；ROLE_REVIEWER 按审核范围过滤', async () => {
    const doc2 = {
      ...makeDoc(Status.PendingReview),
      id: '1002',
      title: '有审核人文档',
      authorId: 'u2',
      teamId: 't2',
      categoryId: 'c2',
      deleted: false,
    } as unknown as DocumentEntity;

    const reviewScope: Partial<ReviewScopeService> = {
      expandUserScope: vi.fn(async () => ({
        teamIds: ['t2'],
        categoryIds: ['c2'],
        isEmpty: false,
      })),
    };

    const { service, em, reviewService } = makeService(doc2, { reviewScope });
    reviewService.listTasks = vi.fn(async (_q, scopeFilter) => {
      if (!scopeFilter?.teamIds?.length && !scopeFilter?.categoryIds?.length) {
        return { items: [], total: 0, page: 1, pageSize: 20 };
      }
      return {
        items: [
          { id: 'r2', documentId: '1002', reviewResult: null, beforeStatus: 0 },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      };
    }) as never;
    em.find = async (entity: unknown) => {
      const name = (entity as { name?: string })?.name;
      if (name === 'DocumentEntity') return [doc2];
      return [];
    };

    const pureAdminList = await service.listReviewTasks(
      { status: 'pending' },
      {
        userId: 'admin-1',
        username: 'admin',
        roles: [RoleCode.ADMIN],
        permissions: [],
        teamIds: [],
      },
    );
    expect(pureAdminList.items).toEqual([]);
    expect(reviewService.listTasks).toHaveBeenCalledWith(
      { status: 'pending' },
      { teamIds: [], categoryIds: [] },
    );

    const reviewerList = await service.listReviewTasks(
      { status: 'pending' },
      {
        userId: 'rev-2',
        username: 'rev2',
        roles: [RoleCode.REVIEWER],
        permissions: [],
        teamIds: [],
      },
    );
    expect(reviewerList.items).toHaveLength(1);
    expect(reviewerList.items[0]).toMatchObject({
      id: 'r2',
      isSelfAuthored: false,
    });

    await service.getPendingReviewCount({
      userId: 'rev-2',
      username: 'rev2',
      roles: [RoleCode.REVIEWER],
      permissions: [],
      teamIds: [],
    });
    expect(reviewService.getPendingCount).toHaveBeenCalledWith({
      teamIds: ['t2'],
      categoryIds: ['c2'],
      excludeAuthorId: 'rev-2',
    });
  });

  it('submitForReview：命中审核员时通知审核员，无匹配时兜底通知管理员', async () => {
    const doc = {
      ...makeDoc(Status.Draft),
      id: '1001',
      title: '财务管理规定',
      authorId: 'u-author',
      teamId: 't-fin',
      categoryId: 'c-fin',
    } as unknown as DocumentEntity;
    const authorActor = {
      userId: 'u-author',
      username: 'author',
      roles: [],
      permissions: [],
      teamIds: [],
    };

    const notifyMatched = vi.fn(async () => undefined);
    const { service: svcMatched } = makeService(doc, {
      reviewScope: {
        findMatchedReviewerIdsForDocs: vi.fn(
          async () => new Map([['1001', ['rev-fin-1', 'rev-fin-2']]]),
        ),
        findActiveAdminIds: vi.fn(async () => ['admin-1']),
      },
      notifications: { notify: notifyMatched as never },
    });
    await svcMatched.submitForReview('1001', authorActor);
    expect(notifyMatched).toHaveBeenCalledTimes(2);
    expect(notifyMatched).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'rev-fin-1',
        type: 'system',
        documentId: '1001',
      }),
    );

    const notifyFallback = vi.fn(async () => undefined);
    const { service: svcFallback } = makeService(
      { ...doc, status: Status.Draft } as unknown as DocumentEntity,
      {
        reviewScope: {
          findMatchedReviewerIdsForDocs: vi.fn(
            async () => new Map([['1001', []]]),
          ),
          findActiveAdminIds: vi.fn(async () => ['admin-1']),
        },
        notifications: { notify: notifyFallback as never },
      },
    );
    await svcFallback.submitForReview('1001', authorActor);
    expect(notifyFallback).toHaveBeenCalledTimes(1);
    expect(notifyFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'admin-1',
        title: expect.stringContaining('暂无匹配审核人'),
      }),
    );
  });
});

describe('DocumentService SoD 严苛内容隔离与全库治理（findOne / listChunks / findAll / transferOwnership）', () => {
  const adminActor = {
    userId: 'admin-1',
    username: 'admin',
    roles: [RoleCode.ADMIN],
    permissions: ['*'],
    teamIds: ['team-a'],
  };

  const normalActor = {
    userId: 'u-normal',
    username: 'lisi',
    roles: [RoleCode.USER],
    permissions: ['document:list'],
    teamIds: ['team-b'],
  };

  it('系统管理员直接访问他人私有文档的详情、切块与审核历史一律返回 403 Forbidden', async () => {
    const privateDoc = {
      id: '3001',
      title: '机密薪酬制度',
      authorId: 'u-other',
      teamId: 'team-secret',
      isPublic: false,
      status: Status.Published,
      deleted: false,
    } as unknown as DocumentEntity;

    const { service } = makeService(privateDoc);

    await expect(service.findOne('3001', true, adminActor)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.listChunks('3001', adminActor)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.getCurrentReview('3001', adminActor)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.getReviewHistory('3001', adminActor)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('系统管理员可读公开已发布文档、所在团队已发布文档及自己创建的草稿', async () => {
    const publicDoc = {
      id: '3002',
      title: '公开员工手册',
      authorId: 'u-other',
      teamId: null,
      isPublic: true,
      status: Status.Published,
      deleted: false,
    } as unknown as DocumentEntity;
    const ownDraft = {
      id: '3003',
      title: '管理员自己的草稿',
      authorId: 'admin-1',
      teamId: null,
      isPublic: false,
      status: Status.Draft,
      deleted: false,
    } as unknown as DocumentEntity;

    for (const target of [publicDoc, ownDraft]) {
      const { service } = makeService(target);
      await expect(service.findOne(target.id, true, adminActor)).resolves.toMatchObject({
        id: target.id,
        content: '正文内容',
      });
    }
  });

  it('findAll：非管理员传 adminView=true 抛 403；管理员默认走可见性过滤，开启 adminView=true 跳过过滤并标记 contentReadable', async () => {
    const docs = [
      {
        id: '4001',
        title: '他人私有文档',
        authorId: 'u-other',
        teamId: null,
        isPublic: false,
        status: Status.Published,
      },
      {
        id: '4002',
        title: '公开制度',
        authorId: 'u-other',
        teamId: null,
        isPublic: true,
        status: Status.Published,
      },
    ];

    const andWhereCalls: string[] = [];
    const qb = {
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn((sql: string) => {
        andWhereCalls.push(sql);
        return qb;
      }),
      orderBy: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      take: vi.fn().mockReturnThis(),
      getManyAndCount: vi.fn(async () => [docs, docs.length]),
    };

    const em = {
      createQueryBuilder: vi.fn(() => qb),
      find: vi.fn(async () => []),
    };

    const service = new DocumentService(
      em as never,
      {} as RagOrchestrator,
      {} as SearchIndexService,
      {} as never,
      {} as DocumentReviewService,
      {} as never,
      {} as never,
      categoryStub as never,
      versionStub as never,
      { record: vi.fn() } as never,
    );

    // 非管理员禁止开启全库管理视角
    await expect(
      service.findAll({ adminView: true }, normalActor),
    ).rejects.toThrow(ForbiddenException);

    // 管理员默认日常视角：必须追加业务可见性 WHERE 条件
    andWhereCalls.length = 0;
    await service.findAll({}, adminActor);
    expect(andWhereCalls.some((sql) => sql.includes('doc.author_id = :me'))).toBe(true);

    // 管理员显式开启全库管理视角：不追加可见性过滤，但精确标记每条 contentReadable
    andWhereCalls.length = 0;
    const adminRes = await service.findAll({ adminView: true }, adminActor);
    expect(andWhereCalls.some((sql) => sql.includes('doc.author_id = :me'))).toBe(false);
    expect(adminRes.items[0].contentReadable).toBe(false);
    expect(adminRes.items[1].contentReadable).toBe(true);
  });

  it('transferOwnership：仅管理员可转移归属，已发布文档自动同步可见性并写审计日志且不返回正文', async () => {
    const privatePublished = {
      id: '5001',
      title: '离职员工私有文档',
      authorId: 'u-old',
      teamId: null,
      isPublic: false,
      status: Status.Published,
      deleted: false,
    } as unknown as DocumentEntity;

    const auditRecord = vi.fn();
    const syncSearch = vi.fn(async () => 1);
    const syncRag = vi.fn(async () => 1);
    const syncKg = vi.fn(async () => undefined);

    const em = {
      findOne: vi.fn(async (entity: unknown, opts?: { where?: Record<string, unknown> }) => {
        const name = (entity as { name?: string })?.name;
        if (name === 'UserEntity') {
          if (opts?.where?.id === 'u-new') {
            return { id: 'u-new', username: 'wangwu', realName: '王五', status: 1 };
          }
          if (opts?.where?.id === 'u-disabled') {
            return { id: 'u-disabled', username: 'disabled', realName: '已离职', status: 0 };
          }
          return null;
        }
        return privatePublished;
      }),
      find: vi.fn(async () => [{ id: 'u-old', username: 'lisi', realName: '李四' }]),
      save: vi.fn(async (d: DocumentEntity) => d),
    };

    const service = new DocumentService(
      em as never,
      { updateVisibility: syncRag } as unknown as RagOrchestrator,
      { updateVisibility: syncSearch } as unknown as SearchIndexService,
      {} as never,
      {} as DocumentReviewService,
      { updateVisibility: syncKg } as never,
      { record: vi.fn() } as never,
      categoryStub as never,
      versionStub as never,
      { record: auditRecord } as never,
    );

    // 非管理员拒绝
    await expect(
      service.transferOwnership('5001', { targetAuthorId: 'u-new' }, normalActor),
    ).rejects.toThrow(ForbiddenException);

    // 禁用目标用户拒绝
    await expect(
      service.transferOwnership('5001', { targetAuthorId: 'u-disabled' }, adminActor),
    ).rejects.toThrow(BadRequestException);

    // 正常转移归属
    const res = await service.transferOwnership(
      '5001',
      { targetAuthorId: 'u-new', reason: '离职交接' },
      adminActor,
    );
    expect(res).toEqual({
      id: '5001',
      title: '离职员工私有文档',
      previousAuthorId: 'u-old',
      authorId: 'u-new',
      authorName: '王五',
      status: Status.Published,
    });
    expect((res as Record<string, unknown>).content).toBeUndefined();
    expect(syncSearch).toHaveBeenCalledWith('5001', {
      isPublic: false,
      teamId: null,
      authorId: 'u-new',
    });
    expect(syncRag).toHaveBeenCalledTimes(1);
    expect(syncKg).toHaveBeenCalledTimes(1);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: adminActor,
        action: 'transfer',
        targetId: '5001',
        detail: '转移归属：李四 → 王五（离职交接）',
      }),
    );
  });
});

