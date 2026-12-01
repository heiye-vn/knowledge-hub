import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager, In } from 'typeorm';
import type { AuthUser } from '../auth/auth-user.interface.js';
import { RoleCode, type RoleCodeValue } from '../common/constants/roles.js';
import { nextSnowflakeId } from '../common/snowflake-id.js';
import { CategoryEntity } from '../document/entities/category.entity.js';
import { TeamEntity } from '../team/entities/team.entity.js';
import { RoleEntity } from '../user/entities/role.entity.js';
import { UserRoleEntity } from '../user/entities/user-role.entity.js';
import { UserEntity } from '../user/entities/user.entity.js';
import type { ReviewScopeItemDto } from './dto/review-scope.dto.js';
import {
  ReviewScopeEntity,
  ReviewScopeType,
} from './entities/review-scope.entity.js';

/** 审核范围视图（附带团队名 / 分类名） */
export interface ReviewScopeItemView {
  id: string;
  userId: string;
  scopeType: ReviewScopeType;
  scopeId: string;
  scopeName: string | null;
  includeChildren: boolean;
  createBy: string | null;
  createdAt: Date;
}

/** 展开后的审核负责集合（已含有效子团队 / 子分类） */
export interface ExpandedReviewScope {
  teamIds: string[];
  categoryIds: string[];
  isEmpty: boolean;
}

/** 待校验文档最小投影 */
export interface ReviewableDocRef {
  id?: string;
  authorId?: string | null;
  teamId?: string | null;
  categoryId?: string | null;
}

/** 审核权限校验结论 */
export interface ReviewAuthCheckResult {
  allowed: boolean;
  reason?: 'self_review' | 'not_reviewer' | 'out_of_scope';
}

interface TreeNodeRef {
  id: string;
  parentId?: string | null;
}

/**
 * 构建 parentId -> childrenIds 的内存索引，并在 includeChildren 为 true 时
 * 通过 BFS 展开全部有效子孙节点（带 visited 集合防环）。
 */
function buildTreeIndex(nodes: TreeNodeRef[]): {
  validIds: Set<string>;
  childrenMap: Map<string, string[]>;
} {
  const validIds = new Set<string>();
  const childrenMap = new Map<string, string[]>();
  for (const node of nodes) {
    const id = String(node.id);
    validIds.add(id);
    const parent = node.parentId && node.parentId !== '0' ? String(node.parentId) : '0';
    if (parent !== '0') {
      const list = childrenMap.get(parent);
      if (list) {
        list.push(id);
      } else {
        childrenMap.set(parent, [id]);
      }
    }
  }
  return { validIds, childrenMap };
}

function expandFromRules(
  rules: Array<{ scopeId: string; includeChildren: boolean }>,
  index: { validIds: Set<string>; childrenMap: Map<string, string[]> },
): string[] {
  if (!rules.length || !index.validIds.size) return [];
  const result = new Set<string>();

  for (const rule of rules) {
    if (!index.validIds.has(rule.scopeId)) continue;
    if (!rule.includeChildren) {
      result.add(rule.scopeId);
      continue;
    }
    const queue = [rule.scopeId];
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      if (result.has(curr) || !index.validIds.has(curr)) continue;
      result.add(curr);
      const children = index.childrenMap.get(curr);
      if (children?.length) {
        for (const childId of children) {
          if (!result.has(childId)) queue.push(childId);
        }
      }
    }
  }
  return [...result];
}

/**
 * 审核范围服务（单一事实源）
 *
 * 仅依赖 EntityManager，供 UserModule 与 DocumentModule 共用而不引入循环依赖：
 * - 管理端读写审核员负责的团队 / 分类（支持向下包含子级）
 * - 运行时展开负责集合并判定审核权限（硬禁止自审，含 ROLE_ADMIN）
 * - 批量匹配待审文档的可审人员（提审通知 + unassigned 判定）
 */
@Injectable()
export class ReviewScopeService {
  constructor(
    @InjectEntityManager()
    private readonly em: EntityManager,
  ) {}

  /** 查询用户已配置审核范围（附带团队 / 分类名称） */
  async getUserScopes(userId: string): Promise<ReviewScopeItemView[]> {
    const rows = await this.em.find(ReviewScopeEntity, {
      where: { userId },
      order: { scopeType: 'ASC', createdAt: 'ASC' },
    });
    if (!rows.length) return [];

    const teamIds = [
      ...new Set(
        rows
          .filter((r) => r.scopeType === ReviewScopeType.Team)
          .map((r) => r.scopeId),
      ),
    ];
    const categoryIds = [
      ...new Set(
        rows
          .filter((r) => r.scopeType === ReviewScopeType.Category)
          .map((r) => r.scopeId),
      ),
    ];

    const [teams, categories] = await Promise.all([
      teamIds.length
        ? this.em.find(TeamEntity, {
            where: { id: In(teamIds), deleted: false },
            select: { id: true, teamName: true },
          })
        : Promise.resolve([]),
      categoryIds.length
        ? this.em.find(CategoryEntity, {
            where: { id: In(categoryIds), deleted: false },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
    ]);

    const teamNameMap = new Map(teams.map((t) => [t.id, t.teamName]));
    const catNameMap = new Map(categories.map((c) => [c.id, c.name]));

    return rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      scopeType: row.scopeType,
      scopeId: row.scopeId,
      scopeName:
        row.scopeType === ReviewScopeType.Team
          ? (teamNameMap.get(row.scopeId) ?? null)
          : (catNameMap.get(row.scopeId) ?? null),
      includeChildren: Boolean(row.includeChildren),
      createBy: row.createBy ?? null,
      createdAt: row.createdAt,
    }));
  }

  /**
   * 整体替换用户审核范围（校验目标团队/分类存在后事务写库）
   */
  async replaceUserScopes(
    userId: string,
    items: ReviewScopeItemDto[],
    actorId?: string,
  ): Promise<ReviewScopeItemView[]> {
    // 按 (scopeType, scopeId) 去重，保留最后一条配置
    const dedupMap = new Map<string, ReviewScopeItemDto>();
    for (const item of items) {
      dedupMap.set(`${item.scopeType}:${item.scopeId}`, item);
    }
    const uniqueItems = [...dedupMap.values()];

    const teamIds = [
      ...new Set(
        uniqueItems
          .filter((i) => i.scopeType === ReviewScopeType.Team)
          .map((i) => i.scopeId),
      ),
    ];
    const categoryIds = [
      ...new Set(
        uniqueItems
          .filter((i) => i.scopeType === ReviewScopeType.Category)
          .map((i) => i.scopeId),
      ),
    ];

    if (teamIds.length) {
      const foundTeams = await this.em.find(TeamEntity, {
        where: { id: In(teamIds), deleted: false },
        select: { id: true },
      });
      if (foundTeams.length !== teamIds.length) {
        throw new BadRequestException('部分指定的团队不存在或已删除');
      }
    }

    if (categoryIds.length) {
      const foundCats = await this.em.find(CategoryEntity, {
        where: { id: In(categoryIds), deleted: false },
        select: { id: true },
      });
      if (foundCats.length !== categoryIds.length) {
        throw new BadRequestException('部分指定的分类不存在或已删除');
      }
    }

    await this.em.transaction(async (tx) => {
      await tx.delete(ReviewScopeEntity, { userId });
      if (!uniqueItems.length) return;
      const entities = uniqueItems.map((item) =>
        tx.create(ReviewScopeEntity, {
          id: nextSnowflakeId(),
          userId,
          scopeType: item.scopeType,
          scopeId: item.scopeId,
          includeChildren: item.includeChildren ?? true,
          createBy: actorId ?? null,
        }),
      );
      await tx.save(entities);
    });

    return this.getUserScopes(userId);
  }

  /** 将用户配置的审核范围规则展开为有效团队 ID / 分类 ID 集合 */
  async expandUserScope(userId: string): Promise<ExpandedReviewScope> {
    const rules = await this.em.find(ReviewScopeEntity, {
      where: { userId },
    });
    if (!rules.length) {
      return { teamIds: [], categoryIds: [], isEmpty: true };
    }

    const teamRules = rules.filter((r) => r.scopeType === ReviewScopeType.Team);
    const catRules = rules.filter(
      (r) => r.scopeType === ReviewScopeType.Category,
    );

    const [teamRows, catRows] = await Promise.all([
      teamRules.length
        ? this.em.find(TeamEntity, {
            where: { deleted: false },
            select: { id: true, parentId: true },
          })
        : Promise.resolve([]),
      catRules.length
        ? this.em.find(CategoryEntity, {
            where: { deleted: false },
            select: { id: true, parentId: true },
          })
        : Promise.resolve([]),
    ]);

    const teamIds = expandFromRules(teamRules, buildTreeIndex(teamRows));
    const categoryIds = expandFromRules(catRules, buildTreeIndex(catRows));

    return {
      teamIds,
      categoryIds,
      isEmpty: teamIds.length === 0 && categoryIds.length === 0,
    };
  }

  /**
   * 判定登录用户是否可以审核指定文档：
   * 1. 硬禁止自审（含 ROLE_ADMIN）：doc.authorId === actor.userId 一律拒绝
   * 2. 非 ROLE_ADMIN 且非 ROLE_REVIEWER 拒绝
   * 3. ROLE_ADMIN 放行（非自审）
   * 4. ROLE_REVIEWER 必须命中其展开后的团队或分类范围
   */
  async canReviewDocument(
    doc: ReviewableDocRef,
    actor: AuthUser,
    preExpandedScope?: ExpandedReviewScope,
  ): Promise<ReviewAuthCheckResult> {
    if (doc.authorId != null && doc.authorId === actor.userId) {
      return { allowed: false, reason: 'self_review' };
    }

    const roles = actor.roles ?? [];
    const isAdmin = roles.includes(RoleCode.ADMIN);
    const isReviewer = roles.includes(RoleCode.REVIEWER);

    if (!isAdmin && !isReviewer) {
      return { allowed: false, reason: 'not_reviewer' };
    }
    if (isAdmin) {
      return { allowed: true };
    }

    const scope = preExpandedScope ?? (await this.expandUserScope(actor.userId));
    if (scope.isEmpty) {
      return { allowed: false, reason: 'out_of_scope' };
    }

    const hitTeam = Boolean(doc.teamId && scope.teamIds.includes(doc.teamId));
    const hitCat = Boolean(
      doc.categoryId && scope.categoryIds.includes(doc.categoryId),
    );
    return hitTeam || hitCat
      ? { allowed: true }
      : { allowed: false, reason: 'out_of_scope' };
  }

  /**
   * 批量匹配文档对应的可用审核员 ID（已排除每篇文档作者本人，避免 N+1 查询）
   */
  async findMatchedReviewerIdsForDocs(
    docs: Array<ReviewableDocRef & { id: string }>,
  ): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    if (!docs.length) return result;
    for (const d of docs) result.set(d.id, []);

    const reviewerIds = await this.findActiveUserIdsByRole(RoleCode.REVIEWER);
    if (!reviewerIds.length) return result;

    const allRules = await this.em.find(ReviewScopeEntity, {
      where: { userId: In(reviewerIds) },
    });
    if (!allRules.length) return result;

    const hasTeamRules = allRules.some((r) => r.scopeType === ReviewScopeType.Team);
    const hasCatRules = allRules.some(
      (r) => r.scopeType === ReviewScopeType.Category,
    );

    const [teamRows, catRows] = await Promise.all([
      hasTeamRules
        ? this.em.find(TeamEntity, {
            where: { deleted: false },
            select: { id: true, parentId: true },
          })
        : Promise.resolve([]),
      hasCatRules
        ? this.em.find(CategoryEntity, {
            where: { deleted: false },
            select: { id: true, parentId: true },
          })
        : Promise.resolve([]),
    ]);

    const teamIndex = buildTreeIndex(teamRows);
    const catIndex = buildTreeIndex(catRows);

    const rulesByUser = new Map<string, ReviewScopeEntity[]>();
    for (const rule of allRules) {
      const list = rulesByUser.get(rule.userId);
      if (list) list.push(rule);
      else rulesByUser.set(rule.userId, [rule]);
    }

    const expandedByUser = new Map<
      string,
      { teamSet: Set<string>; catSet: Set<string> }
    >();
    for (const [uid, rules] of rulesByUser.entries()) {
      const tIds = expandFromRules(
        rules.filter((r) => r.scopeType === ReviewScopeType.Team),
        teamIndex,
      );
      const cIds = expandFromRules(
        rules.filter((r) => r.scopeType === ReviewScopeType.Category),
        catIndex,
      );
      if (tIds.length || cIds.length) {
        expandedByUser.set(uid, {
          teamSet: new Set(tIds),
          catSet: new Set(cIds),
        });
      }
    }

    for (const doc of docs) {
      const matched: string[] = [];
      for (const [uid, sets] of expandedByUser.entries()) {
        if (doc.authorId != null && uid === doc.authorId) continue;
        const hitTeam = Boolean(doc.teamId && sets.teamSet.has(doc.teamId));
        const hitCat = Boolean(
          doc.categoryId && sets.catSet.has(doc.categoryId),
        );
        if (hitTeam || hitCat) matched.push(uid);
      }
      result.set(doc.id, matched);
    }

    return result;
  }

  /** 查询启用且未删除的管理员 ID（用于无匹配审核员时的通知兜底） */
  async findActiveAdminIds(excludeUserId?: string | null): Promise<string[]> {
    const ids = await this.findActiveUserIdsByRole(RoleCode.ADMIN);
    if (!excludeUserId) return ids;
    return ids.filter((id) => id !== excludeUserId);
  }

  private async findActiveUserIdsByRole(roleCode: RoleCodeValue): Promise<string[]> {
    const rows = await this.em
      .createQueryBuilder(UserEntity, 'u')
      .innerJoin(UserRoleEntity, 'ur', 'ur.user_id = u.id')
      .innerJoin(RoleEntity, 'r', 'r.id = ur.role_id')
      .select('DISTINCT u.id', 'userId')
      .where('u.deleted = false')
      .andWhere('u.status = 1')
      .andWhere('r.status = 1')
      .andWhere('r.role_code = :roleCode', { roleCode })
      .getRawMany<{ userId: string | number }>();

    return rows.map((row) => String(row.userId));
  }
}
