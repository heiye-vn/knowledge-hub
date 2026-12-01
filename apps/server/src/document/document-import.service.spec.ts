import { describe, expect, it, vi } from 'vitest';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { DocumentImportService } from './document-import.service.js';
import { DocumentImportEntity } from './entities/document-import.entity.js';
import { RoleCode } from '../common/constants/roles.js';
import { DocumentStatus } from './document-status.js';
import type { AuthUser } from '../auth/auth-user.interface.js';

const actor = { userId: '42', teamIds: [], roles: [] } as unknown as AuthUser;

function updateChain(affected: number | undefined) {
  const chain = {
    set: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    andWhere: vi.fn().mockReturnThis(),
    execute: vi.fn().mockResolvedValue({ affected }),
  };
  return { chain, update: vi.fn().mockReturnValue(chain) };
}

function createService(affected: number | undefined, row: unknown = null) {
  const { chain, update } = updateChain(affected);
  const em = {
    find: vi.fn().mockResolvedValue([]),
    findOneBy: vi.fn().mockResolvedValue(row),
    createQueryBuilder: vi.fn().mockReturnValue({ update }),
  };
  const service = new DocumentImportService(
    em as never,
    {} as never,
    {} as never,
    {} as never,
    { recordInitial: vi.fn() } as never,
    { normalize: async () => null } as never,
  );
  return { service, em, chain, update };
}

describe('document import record dismissal', () => {
  it('hides only unfinished-active-free records of the owner', async () => {
    const { service, chain } = createService(1);
    await expect(service.dismiss('1001', actor)).resolves.toEqual({
      dismissed: 1,
    });
    expect(chain.set).toHaveBeenCalledWith(
      expect.objectContaining({ dismissed: true }),
    );
    expect(chain.andWhere).toHaveBeenCalledWith(
      "state IN ('completed', 'failed')",
    );
    expect(chain.where).toHaveBeenCalledWith(
      'id = :id AND owner_id = :ownerId',
      { id: '1001', ownerId: '42' },
    );
  });

  it('rejects dismissing an active task', async () => {
    const { service } = createService(0, { id: '1001', state: 'processing' });
    await expect(service.dismiss('1001', actor)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('returns not-found for a task outside the owner scope', async () => {
    const { service } = createService(0, null);
    await expect(service.dismiss('9999', actor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('dismisses all finished records and reports the affected count', async () => {
    const { service, chain } = createService(7);
    await expect(service.dismissFinished(actor)).resolves.toEqual({
      dismissed: 7,
    });
    expect(chain.where).toHaveBeenCalledWith(
      'owner_id = :ownerId AND dismissed = false',
      { ownerId: '42' },
    );
  });

  it('lists only visible records', async () => {
    const { service, em } = createService(0);
    await service.list(actor);
    expect(em.find).toHaveBeenCalledWith(
      DocumentImportEntity,
      expect.objectContaining({
        where: { ownerId: '42', dismissed: false },
        take: 20,
      }),
    );
  });
});

vi.mock('./document-resource.reader.js', () => ({
  SOURCE_RESOURCE_PATH: '__source__',
  readDocumentResource: vi.fn(async () => ({
    path: 'assets/chart.png',
    bytes: Buffer.from('binary'),
    contentType: 'image/png',
  })),
}));

describe('DocumentImportService.readResource 特权审计与切图 60s 去重', () => {
  const adminActor = {
    userId: '1',
    username: 'admin',
    roles: [RoleCode.ADMIN],
    permissions: ['*'],
    teamIds: [],
  } as unknown as AuthUser;

  const privateDoc = {
    id: '2001',
    title: '私有财报',
    authorId: '42',
    teamId: null,
    isPublic: false,
    status: DocumentStatus.Published,
    fileName: 'report.pdf',
    deleted: false,
  };

  function makeResourceService(opts: {
    doc?: Record<string, unknown>;
    setNxExResult?: boolean | Error;
    redisAvailable?: boolean;
  } = {}) {
    const em = {
      findOneBy: vi.fn().mockResolvedValue(opts.doc ?? privateDoc),
    };
    const record = vi.fn();
    const setNxEx = vi.fn(async () => {
      if (opts.setNxExResult instanceof Error) throw opts.setNxExResult;
      return opts.setNxExResult ?? true;
    });
    const redis = {
      isAvailable: () => opts.redisAvailable ?? true,
      setNxEx,
    };
    const service = new DocumentImportService(
      em as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { record } as never,
      redis as never,
    );
    return { service, record, setNxEx };
  }

  it('管理员下载他人私有文档源文件时写 admin_view_private 审计（不去重）', async () => {
    const { service, record, setNxEx } = makeResourceService();
    await service.readResource('2001', null, adminActor);
    await service.readResource('2001', null, adminActor);

    expect(setNxEx).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin_view_private',
        targetId: '2001',
        detail: '管理端下载私有文档源文件',
      }),
    );
  });

  it('管理员查看他人私有文档切图时按 (actorId, docId) 在 60s 内去重审计', async () => {
    const { service, record, setNxEx } = makeResourceService();
    setNxEx.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await service.readResource('2001', '9001', adminActor);
    await service.readResource('2001', '9002', adminActor);

    expect(setNxEx).toHaveBeenCalledTimes(2);
    expect(setNxEx).toHaveBeenCalledWith('kh_audit:admin_view_asset:1:2001', '1', 60);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin_view_private',
        targetId: '2001',
      }),
    );
  });

  it('Redis 不可用时切图审计 fail-open 照常写日志，且公开/作者本人不记特权审计', async () => {
    const { service, record } = makeResourceService({ redisAvailable: false });
    await service.readResource('2001', '9001', adminActor);
    expect(record).toHaveBeenCalledTimes(1);

    const publicService = makeResourceService({
      doc: { ...privateDoc, isPublic: true },
    });
    await publicService.service.readResource('2001', '9001', adminActor);
    expect(publicService.record).not.toHaveBeenCalled();
  });
});
