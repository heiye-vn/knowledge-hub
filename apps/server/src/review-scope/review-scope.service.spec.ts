import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from 'typeorm';
import type { AuthUser } from '../auth/auth-user.interface.js';
import { RoleCode } from '../common/constants/roles.js';
import { CategoryEntity } from '../document/entities/category.entity.js';
import { TeamEntity } from '../team/entities/team.entity.js';
import {
  ReviewScopeEntity,
  ReviewScopeType,
} from './entities/review-scope.entity.js';
import { ReviewScopeService } from './review-scope.service.js';

function makeActor(
  userId: string,
  roles: string[] = [RoleCode.REVIEWER],
): AuthUser {
  return {
    userId,
    username: `user-${userId}`,
    roles,
    permissions: [],
    teamIds: [],
  };
}

function makeEntityManagerMock(opts: {
  rules?: Array<Partial<ReviewScopeEntity>>;
  teams?: Array<{ id: string; parentId: string; teamName?: string }>;
  categories?: Array<{ id: string; parentId: string; name?: string }>;
  activeReviewerIds?: string[];
  activeAdminIds?: string[];
}) {
  const savedEntities: ReviewScopeEntity[] = [];
  let deletedFilter: unknown = null;

  const findImpl = async (entity: unknown, options?: { where?: Record<string, unknown> }) => {
    const name = (entity as { name?: string })?.name;
    if (name === 'ReviewScopeEntity') {
      return (opts.rules ?? []).map((r, i) => ({
        id: r.id ?? String(100 + i),
        userId: r.userId ?? 'u-rev',
        scopeType: r.scopeType ?? ReviewScopeType.Team,
        scopeId: r.scopeId ?? 't1',
        includeChildren: r.includeChildren ?? true,
        createBy: r.createBy ?? null,
        createdAt: new Date(),
      }));
    }
    if (name === 'TeamEntity') {
      const all = opts.teams ?? [];
      const idIn = (options?.where?.id as { _value?: string[] } | undefined)?._value;
      return idIn ? all.filter((t) => idIn.includes(t.id)) : all;
    }
    if (name === 'CategoryEntity') {
      const all = opts.categories ?? [];
      const idIn = (options?.where?.id as { _value?: string[] } | undefined)?._value;
      return idIn ? all.filter((c) => idIn.includes(c.id)) : all;
    }
    return [];
  };

  let qbRoleFilter = '';
  const qb = {
    innerJoin: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    andWhere: vi.fn((sql: string, params?: Record<string, unknown>) => {
      if (sql.includes('role_code') && typeof params?.roleCode === 'string') {
        qbRoleFilter = params.roleCode;
      }
      return qb;
    }),
    getRawMany: vi.fn(async () => {
      if (qbRoleFilter === RoleCode.ADMIN) {
        return (opts.activeAdminIds ?? []).map((userId) => ({ userId }));
      }
      return (opts.activeReviewerIds ?? []).map((userId) => ({ userId }));
    }),
  };

  const tx = {
    delete: vi.fn(async (_entity: unknown, filter: unknown) => {
      deletedFilter = filter;
    }),
    create: vi.fn((_entity: unknown, data: Partial<ReviewScopeEntity>) => ({
      ...data,
    })),
    save: vi.fn(async (rows: ReviewScopeEntity[]) => {
      savedEntities.push(...rows);
      return rows;
    }),
  };

  const em = {
    find: vi.fn(findImpl),
    createQueryBuilder: vi.fn(() => qb),
    transaction: vi.fn(async (fn: (manager: typeof tx) => Promise<void>) =>
      fn(tx),
    ),
  } as unknown as EntityManager;

  return {
    em,
    getSaved: () => savedEntities,
    getDeletedFilter: () => deletedFilter,
  };
}

describe('ReviewScopeService', () => {
  it('expandUserScope：includeChildren=true 展开子孙团队与分类，false 仅保留节点自身', async () => {
    const { em } = makeEntityManagerMock({
      rules: [
        {
          userId: 'rev-1',
          scopeType: ReviewScopeType.Team,
          scopeId: '10',
          includeChildren: true,
        },
        {
          userId: 'rev-1',
          scopeType: ReviewScopeType.Category,
          scopeId: '20',
          includeChildren: false,
        },
      ],
      teams: [
        { id: '10', parentId: '0' },
        { id: '11', parentId: '10' },
        { id: '12', parentId: '11' },
        { id: '99', parentId: '0' },
      ],
      categories: [
        { id: '20', parentId: '0' },
        { id: '21', parentId: '20' },
      ],
    });
    const service = new ReviewScopeService(em);

    const expanded = await service.expandUserScope('rev-1');
    expect(expanded.teamIds).toEqual(['10', '11', '12']);
    expect(expanded.categoryIds).toEqual(['20']);
    expect(expanded.isEmpty).toBe(false);
  });

  it('canReviewDocument：剥离 ROLE_ADMIN 默认审核权，硬禁止自审，仅认 ROLE_REVIEWER + 审核范围', async () => {
    const { em } = makeEntityManagerMock({
      rules: [
        {
          userId: 'dual-1',
          scopeType: ReviewScopeType.Team,
          scopeId: '10',
          includeChildren: false,
        },
      ],
      teams: [{ id: '10', parentId: '0' }],
    });
    const service = new ReviewScopeService(em);

    // 自审拒绝
    const adminSelf = await service.canReviewDocument(
      { id: 'd1', authorId: 'admin-1', teamId: '10', categoryId: '20' },
      makeActor('admin-1', [RoleCode.ADMIN]),
    );
    expect(adminSelf).toEqual({ allowed: false, reason: 'self_review' });

    const reviewerSelf = await service.canReviewDocument(
      { id: 'd1', authorId: 'rev-1', teamId: '10', categoryId: '20' },
      makeActor('rev-1', [RoleCode.REVIEWER]),
    );
    expect(reviewerSelf).toEqual({ allowed: false, reason: 'self_review' });

    // 纯 ROLE_ADMIN 无默认审核权
    const adminOther = await service.canReviewDocument(
      { id: 'd1', authorId: 'author-2', teamId: '10', categoryId: '20' },
      makeActor('admin-1', [RoleCode.ADMIN]),
    );
    expect(adminOther).toEqual({ allowed: false, reason: 'not_reviewer' });

    // 显式叠加 ROLE_REVIEWER + 范围后，命中范围可审、超范围拒绝
    const dualInScope = await service.canReviewDocument(
      { id: 'd1', authorId: 'author-2', teamId: '10', categoryId: '20' },
      makeActor('dual-1', [RoleCode.ADMIN, RoleCode.REVIEWER]),
    );
    expect(dualInScope).toEqual({ allowed: true });

    const dualOutScope = await service.canReviewDocument(
      { id: 'd2', authorId: 'author-2', teamId: '999', categoryId: '999' },
      makeActor('dual-1', [RoleCode.ADMIN, RoleCode.REVIEWER]),
    );
    expect(dualOutScope).toEqual({ allowed: false, reason: 'out_of_scope' });
  });

  it('canReviewDocument：ROLE_REVIEWER 命中团队或分类放行，未配置或越权拒绝', async () => {
    const { em } = makeEntityManagerMock({
      rules: [
        {
          userId: 'rev-1',
          scopeType: ReviewScopeType.Team,
          scopeId: '10',
          includeChildren: true,
        },
        {
          userId: 'rev-1',
          scopeType: ReviewScopeType.Category,
          scopeId: '20',
          includeChildren: false,
        },
      ],
      teams: [
        { id: '10', parentId: '0' },
        { id: '11', parentId: '10' },
      ],
      categories: [{ id: '20', parentId: '0' }],
    });
    const service = new ReviewScopeService(em);

    // 命中子团队
    await expect(
      service.canReviewDocument(
        { id: 'd1', authorId: 'u2', teamId: '11', categoryId: '99' },
        makeActor('rev-1', [RoleCode.REVIEWER]),
      ),
    ).resolves.toEqual({ allowed: true });

    // 命中分类
    await expect(
      service.canReviewDocument(
        { id: 'd2', authorId: 'u2', teamId: '999', categoryId: '20' },
        makeActor('rev-1', [RoleCode.REVIEWER]),
      ),
    ).resolves.toEqual({ allowed: true });

    // 越权
    await expect(
      service.canReviewDocument(
        { id: 'd3', authorId: 'u2', teamId: '999', categoryId: '888' },
        makeActor('rev-1', [RoleCode.REVIEWER]),
      ),
    ).resolves.toEqual({ allowed: false, reason: 'out_of_scope' });
  });

  it('replaceUserScopes：不存在的团队或分类抛 BadRequestException，正常去重替换', async () => {
    const mock = makeEntityManagerMock({
      teams: [{ id: '10', parentId: '0', teamName: '研发部' }],
      categories: [{ id: '20', parentId: '0', name: '技术规范' }],
      rules: [
        {
          userId: 'rev-1',
          scopeType: ReviewScopeType.Team,
          scopeId: '10',
          includeChildren: true,
        },
      ],
    });
    const service = new ReviewScopeService(mock.em);

    await expect(
      service.replaceUserScopes('rev-1', [
        { scopeType: ReviewScopeType.Team, scopeId: '404' },
      ]),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.replaceUserScopes('rev-1', [
        { scopeType: ReviewScopeType.Category, scopeId: '404' },
      ]),
    ).rejects.toThrow(BadRequestException);

    const view = await service.replaceUserScopes(
      'rev-1',
      [
        { scopeType: ReviewScopeType.Team, scopeId: '10', includeChildren: false },
        { scopeType: ReviewScopeType.Team, scopeId: '10', includeChildren: true },
        { scopeType: ReviewScopeType.Category, scopeId: '20' },
      ],
      'admin-1',
    );
    expect(mock.getDeletedFilter()).toEqual({ userId: 'rev-1' });
    expect(mock.getSaved()).toHaveLength(2);
    expect(mock.getSaved()[0]).toMatchObject({
      scopeType: ReviewScopeType.Team,
      scopeId: '10',
      includeChildren: true,
      createBy: 'admin-1',
    });
    expect(view[0]?.scopeName).toBe('研发部');
  });

  it('findMatchedReviewerIdsForDocs：批量匹配并自动排除文档作者本人', async () => {
    const { em } = makeEntityManagerMock({
      activeReviewerIds: ['rev-1', 'rev-2'],
      rules: [
        {
          userId: 'rev-1',
          scopeType: ReviewScopeType.Team,
          scopeId: '10',
          includeChildren: true,
        },
        {
          userId: 'rev-2',
          scopeType: ReviewScopeType.Category,
          scopeId: '20',
          includeChildren: false,
        },
      ],
      teams: [
        { id: '10', parentId: '0' },
        { id: '11', parentId: '10' },
      ],
      categories: [{ id: '20', parentId: '0' }],
    });
    const service = new ReviewScopeService(em);

    const map = await service.findMatchedReviewerIdsForDocs([
      // 作者正好是 rev-1，命中子团队 11 时必须排除 rev-1，仅保留命中的 rev-2
      { id: 'doc-1', authorId: 'rev-1', teamId: '11', categoryId: '20' },
      // 无任何匹配审核员
      { id: 'doc-2', authorId: 'u9', teamId: '999', categoryId: '999' },
    ]);

    expect(map.get('doc-1')).toEqual(['rev-2']);
    expect(map.get('doc-2')).toEqual([]);
  });

  it('findActiveAdminIds：排除提交人自身', async () => {
    const { em } = makeEntityManagerMock({
      activeAdminIds: ['admin-1', 'admin-2'],
    });
    const service = new ReviewScopeService(em);

    await expect(service.findActiveAdminIds('admin-1')).resolves.toEqual([
      'admin-2',
    ]);
  });
});

// 类型编译校验：引用实体类避免未用警告
void CategoryEntity;
void TeamEntity;

