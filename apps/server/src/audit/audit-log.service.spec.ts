import { describe, expect, it, vi } from 'vitest';
import { RoleCode } from '../common/constants/roles.js';
import type { AuthUser } from '../auth/auth-user.interface.js';
import { AuditLogService } from './audit-log.service.js';

function makeAuthUser(
  userId: string,
  roles: string[] = [RoleCode.USER],
): AuthUser {
  return {
    userId,
    username: `user-${userId}`,
    realName: `用户${userId}`,
    roles,
    permissions: [],
    teamIds: [],
  };
}

describe('AuditLogService', () => {
  it('record 写入失败时记 warn 告警但不抛出异常', async () => {
    const em = {
      insert: vi.fn(async () => {
        throw new Error('pg write failed');
      }),
    };
    const service = new AuditLogService(em as never);
    const warnSpy = vi
      .spyOn((service as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn')
      .mockImplementation(() => undefined);

    service.record({
      actor: makeAuthUser('1', [RoleCode.ADMIN]),
      action: 'admin_view_private',
      targetType: 'document',
      targetId: '1001',
      targetName: '机密制度',
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('写入审计日志失败：action=admin_view_private'),
    );
  });

  it('recent 对非管理员强制过滤 actor_id，并补齐 targetExists', async () => {
    const rows = [
      {
        id: 'a1',
        actorId: 'u1',
        actorName: '张三',
        action: 'create',
        targetType: 'document',
        targetId: '1001',
        targetName: '文档A',
        detail: null,
        createdAt: new Date(),
      },
      {
        id: 'a2',
        actorId: 'u1',
        actorName: '张三',
        action: 'delete',
        targetType: 'document',
        targetId: '1002',
        targetName: '已删文档B',
        detail: null,
        createdAt: new Date(),
      },
    ];
    const qb = {
      orderBy: vi.fn().mockReturnThis(),
      take: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      getMany: vi.fn(async () => rows),
    };
    const em = {
      createQueryBuilder: vi.fn(() => qb),
      find: vi.fn(async () => [{ id: '1001' }]),
    };

    const service = new AuditLogService(em as never);
    const list = await service.recent(makeAuthUser('u1', [RoleCode.USER]), 10);

    expect(qb.where).toHaveBeenCalledWith('log.actor_id = :actorId', {
      actorId: 'u1',
    });
    expect(list.map((r) => ({ id: r.id, targetExists: r.targetExists }))).toEqual([
      { id: 'a1', targetExists: true },
      { id: 'a2', targetExists: false },
    ]);
  });

  it('page 按 action / actorId / targetId / 时间段筛选分页并回填 targetExists', async () => {
    const rows = [
      {
        id: 'a10',
        actorId: '1',
        actorName: '管理员',
        action: 'admin_view_private',
        targetType: 'document',
        targetId: '2001',
        targetName: '私有薪资制度',
        detail: '管理端查看私有文档详情',
        createdAt: new Date('2026-11-29T10:00:00Z'),
      },
    ];
    const qb = {
      orderBy: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      take: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      getManyAndCount: vi.fn(async () => [rows, 1]),
    };
    const em = {
      createQueryBuilder: vi.fn(() => qb),
      find: vi.fn(async () => [{ id: '2001' }]),
    };
    const service = new AuditLogService(em as never);

    const res = await service.page({
      action: 'admin_view_private',
      actorId: '1',
      targetId: '2001',
      from: '2026-11-29T00:00:00Z',
      to: '2026-11-30T00:00:00Z',
      page: 2,
      pageSize: 10,
    });

    expect(qb.andWhere).toHaveBeenCalledWith('log.action = :action', {
      action: 'admin_view_private',
    });
    expect(qb.andWhere).toHaveBeenCalledWith('log.actor_id = :actorId', {
      actorId: '1',
    });
    expect(qb.andWhere).toHaveBeenCalledWith('log.target_id = :targetId', {
      targetId: '2001',
    });
    expect(qb.skip).toHaveBeenCalledWith(10);
    expect(qb.take).toHaveBeenCalledWith(10);
    expect(res).toMatchObject({
      total: 1,
      page: 2,
      pageSize: 10,
      items: [{ id: 'a10', action: 'admin_view_private', targetExists: true }],
    });
  });
});

