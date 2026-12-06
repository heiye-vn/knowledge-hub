import { RoleCode } from '../common/constants/roles.js';
import type { AuthUser } from '../auth/auth-user.interface.js';
import { DocumentStatus } from './document-status.js';
import type { DocumentEntity } from './entities/document.entity.js';

/** 权限语义：retrieve（RAG/ES/KG 检索零豁免） | manage（日常工作台与审核内容阅览，管理员同样无正文豁免） */
export type DocumentAccessPurpose = 'retrieve' | 'manage';

/** 当前用户可读文档作用域 */
export type DocumentAccessScope = {
  unrestricted: boolean;
  userId: string;
  teamIds: string[];
  /** 仅 ROLE_REVIEWER 在 manage 场景下注入：允许阅览的审核负责团队（待审/已发布） */
  reviewTeamIds?: string[];
  /** 仅 ROLE_REVIEWER 在 manage 场景下注入：允许阅览的审核负责分类（待审/已发布） */
  reviewCategoryIds?: string[];
};

/** 最小文档可读鉴权投影 */
export type ReadableDocRef = Pick<
  DocumentEntity,
  'authorId' | 'teamId' | 'isPublic' | 'status'
> & { categoryId?: string | null };

/** 是否具备系统管理员角色（仅用于系统治理、全库元数据视角与生命周期合规动作） */
export function isAdminUser(
  user?: Pick<AuthUser, 'roles'> | null,
): boolean {
  return Boolean(user?.roles?.includes(RoleCode.ADMIN));
}

/** 是否具备专职文档审核员角色（严格职责分离：不再包含 ROLE_ADMIN） */
export function isReviewerUser(
  user?: Pick<AuthUser, 'roles'> | null,
): boolean {
  return Boolean(user?.roles?.includes(RoleCode.REVIEWER));
}

/**
 * 构建文档内容访问作用域（职责分离 SoD）：
 * - purpose = 'retrieve'（默认安全）：彻底取消全部角色豁免，防止私有文档通过检索/问答/图谱泄露；
 * - purpose = 'manage'：管理员不再享有 unrestricted 正文豁免（与日常检索口径一致）；
 *   仅 ROLE_REVIEWER 额外放行其负责团队/分类范围内的待审与已发布文档（用于审核正文）。
 */
export function accessFromUser(
  user: AuthUser,
  purpose: DocumentAccessPurpose = 'retrieve',
): DocumentAccessScope {
  const roles = user.roles ?? [];
  if (purpose === 'retrieve') {
    return {
      unrestricted: false,
      userId: user.userId,
      teamIds: user.teamIds ?? [],
    };
  }

  if (roles.includes(RoleCode.REVIEWER)) {
    return {
      unrestricted: false,
      userId: user.userId,
      teamIds: user.teamIds ?? [],
      reviewTeamIds: user.reviewTeamIds ?? [],
      reviewCategoryIds: user.reviewCategoryIds ?? [],
    };
  }

  return {
    unrestricted: false,
    userId: user.userId,
    teamIds: user.teamIds ?? [],
  };
}

export function canReadDocument(
  doc: ReadableDocRef,
  scope: DocumentAccessScope,
): boolean {
  if (scope.unrestricted) return true;
  if (doc.authorId && doc.authorId === scope.userId) return true;

  // 审核员在 manage 场景下可查看自己负责团队或分类的待审核/已发布文档（不放行他人草稿/归档）
  if (
    (doc.status === DocumentStatus.PendingReview ||
      doc.status === DocumentStatus.Published) &&
    ((doc.teamId && scope.reviewTeamIds?.includes(doc.teamId)) ||
      (doc.categoryId && scope.reviewCategoryIds?.includes(doc.categoryId)))
  ) {
    return true;
  }

  if (doc.status !== DocumentStatus.Published) return false;
  if (doc.isPublic) return true;
  return Boolean(doc.teamId && scope.teamIds.includes(doc.teamId));
}

/**
 * 能否读取文档正文、切块、源文件、内嵌资源、审核记录与互动评论。
 * 遵循 SoD：ROLE_ADMIN 不能越权读取他人私有/非同团队/未发布正文。
 */
export function canReadDocumentContent(
  doc: ReadableDocRef,
  user: AuthUser,
): boolean {
  return canReadDocument(doc, accessFromUser(user, 'manage'));
}

/**
 * 能否编辑文档正文、发布/提审、查看与回滚历史版本、管理公开分享链接。
 * 遵循 SoD：仅文档作者本人可执行，系统管理员不再默认充当业务文档编辑者。
 */
export function canEditDocumentContent(
  doc: Pick<DocumentEntity, 'authorId'>,
  user: AuthUser,
): boolean {
  return Boolean(doc.authorId && doc.authorId === user.userId);
}

/**
 * 能否执行文档生命周期与合规治理动作（下架回草稿 / 归档 / 删除 / 撤回提审）。
 * 允许作者本人，以及具备 ROLE_ADMIN 的平台治理管理员（操作留审计日志，不暴露正文）。
 */
export function canManageDocumentLifecycle(
  doc: Pick<DocumentEntity, 'authorId'>,
  user: AuthUser,
): boolean {
  if (isAdminUser(user)) return true;
  return Boolean(doc.authorId && doc.authorId === user.userId);
}

/** ES 索引字段映射（主项目统一采用 snake_case） */
export const ES_VISIBILITY_FIELDS = {
  isPublic: 'is_public',
  authorId: 'author_id',
  teamId: 'team_id',
} as const;

/**
 * Elasticsearch 可见性 filter（只筛不打分）。
 * 针对主项目统一使用 snake_case（is_public, author_id, team_id）。
 */
export function esVisibilityFilter(
  scope: DocumentAccessScope,
  fields: { isPublic: string; authorId: string; teamId: string } = ES_VISIBILITY_FIELDS,
): Record<string, unknown> | null {
  if (scope.unrestricted) return null;
  // 公开 ∪ 自己写的；有团队再 OR 所在团队。
  const should: Record<string, unknown>[] = [
    { term: { [fields.isPublic]: true } },
    { term: { [fields.authorId]: scope.userId } },
  ];
  if (scope.teamIds.length) {
    should.push({ terms: { [fields.teamId]: scope.teamIds } });
  }
  // filter 上下文中 should = 或；至少命中一条才可见
  return { bool: { should, minimum_should_match: 1 } };
}

/** 相关性查询放 must，可见性放 filter，避免权限条件影响打分 */
export function wrapEsQuery(
  query: Record<string, unknown>,
  filter: Record<string, unknown> | null,
): Record<string, unknown> {
  if (!filter) return query;
  return {
    bool: {
      must: [query],
      filter: [filter],
    },
  };
}

export function neo4jAccessParams(scope?: DocumentAccessScope) {
  return {
    unrestricted: !scope || scope.unrestricted,
    accessUserId: scope?.userId ?? '',
    accessTeamIds: scope?.teamIds ?? [],
    publishedStatus: DocumentStatus.Published,
  };
}

/** Cypher：文档节点是否对当前用户可见（图谱只存已发布文档） */
export function neo4jDocumentAccessWhere(alias = 'd'): string {
  return (
    `(${alias}.status = $publishedStatus AND ` +
    `($unrestricted OR ${alias}.authorId = $accessUserId ` +
    `OR ${alias}.isPublic = true OR ${alias}.teamId IN $accessTeamIds))`
  );
}

/**
 * Cypher：关系是否可对当前用户展示。
 *
 * 关系边写入时必须记录来源块 `sourceChunkIds`；这里只认来源块所属文档的
 * 可见性，不再用「两端实体共现」近似。无来源的存量边任何人不可见，
 * 需全量重建图谱补齐来源。
 */
export function neo4jRelationAccessWhere(relationAlias = 'r'): string {
  return (
    `EXISTS { ` +
    `MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(c:DocumentChunk) ` +
    `WHERE c.chunkId IN coalesce(${relationAlias}.sourceChunkIds, []) ` +
    `AND ${neo4jDocumentAccessWhere('d')} ` +
    `}`
  );
}
