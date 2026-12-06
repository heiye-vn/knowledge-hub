import { describe, expect, it, vi } from 'vitest';
import { RoleCode } from '../common/constants/roles.js';
import type { AuthUser } from '../auth/auth-user.interface.js';
import {
  AUDIT_EXPORT_MAX_ROWS,
  AuditLogService,
} from './audit-log.service.js';
import { runWithAuditRequestContext } from './audit-request-context.js';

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

  it('record 自动从请求上下文读取 ip 与 userAgent 落库', async () => {
    const insert = vi.fn(async () => undefined);
    const service = new AuditLogService({ insert } as never);

    runWithAuditRequestContext(
      {
        ip: '192.168.10.8',
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36',
      },
      () => {
        service.record({
          actor: makeAuthUser('1', [RoleCode.ADMIN]),
          action: 'delete',
          targetType: 'document',
          targetId: '3001',
          targetName: '测试文档',
        });
      },
    );

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ip: '192.168.10.8',
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36',
      }),
    );
  });

  it('page 支持按 ip 筛选并透出 ip 与 userAgent 字段', async () => {
    const rows = [
      {
        id: 'a20',
        actorId: '1',
        actorName: '管理员',
        action: 'delete',
        targetType: 'document',
        targetId: '2002',
        targetName: '过期文档',
        detail: null,
        ip: '10.0.0.5',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0.0.0',
        createdAt: new Date('2026-12-01T08:00:00Z'),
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
      find: vi.fn(async () => []),
    };
    const service = new AuditLogService(em as never);

    const res = await service.page({ ip: '10.0.0' });
    expect(qb.andWhere).toHaveBeenCalledWith('log.ip ILIKE :ip', {
      ip: '%10.0.0%',
    });
    expect(res.items[0]).toMatchObject({
      ip: '10.0.0.5',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0.0.0',
      targetExists: false,
    });
  });

  it('exportCsv 生成带 BOM 与防公式注入的安全 CSV 并识别截断状态', async () => {
    const baseRow = {
      id: 'a30',
      actorId: '1',
      actorName: '系统管理员',
      action: 'delete',
      targetType: 'document',
      targetId: '3001',
      targetName: '=HYPERLINK("http://evil")',
      detail: '含逗号,与"引号"',
      ip: '10.1.2.3',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0',
      createdAt: new Date('2026-12-05T10:20:30Z'),
    };
    const rows = Array.from({ length: AUDIT_EXPORT_MAX_ROWS + 1 }, (_, i) => ({
      ...baseRow,
      id: String(i + 1),
    }));
    const qb = {
      orderBy: vi.fn().mockReturnThis(),
      take: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      getMany: vi.fn(async () => rows),
    };
    const service = new AuditLogService({
      createQueryBuilder: vi.fn(() => qb),
    } as never);

    const res = await service.exportCsv({ action: 'delete' });
    expect(qb.take).toHaveBeenCalledWith(AUDIT_EXPORT_MAX_ROWS + 1);
    expect(res.count).toBe(AUDIT_EXPORT_MAX_ROWS);
    expect(res.truncated).toBe(true);
    expect(res.csv.startsWith('\uFEFF')).toBe(true);
    expect(res.csv).toContain('操作时间,操作人,操作人ID,操作类型');
    expect(res.csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(res.csv).toContain('"含逗号,与""引号"""');
    expect(res.csv).toContain('Windows / Chrome 131');
  });
});

