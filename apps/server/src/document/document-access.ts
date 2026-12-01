import { RoleCode } from '../common/constants/roles.js';
import type { AuthUser } from '../auth/auth-user.interface.js';
import { DocumentStatus } from './document-status.js';
import type { DocumentEntity } from './entities/document.entity.js';

/** 权限语义：retrieve（RAG/ES/KG 检索零豁免） | manage（管理端/审核阅览） */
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

/**
 * 构建文档访问作用域：
 * - purpose = 'retrieve'（默认安全）：彻底取消全部角色豁免，防止私有文档通过检索/问答泄露；
 * - purpose = 'manage'：管理员 unrestricted=true（配合调用端强制审计）；审核员仅额外放行其负责范围内的待审/已发布文档。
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

  if (roles.includes(RoleCode.ADMIN)) {
    return {
      unrestricted: true,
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
 * 判定本次管理端查阅是否属于「管理员特权查阅私有内容」：
 * 若按 retrieve 常规权限无法读取，但凭借 ROLE_ADMIN unrestricted=true 放行，则必须写入审计日志。
 */
export function isAdminPrivilegeRead(
  doc: ReadableDocRef,
  user?: AuthUser,
): boolean {
  if (!user || !user.roles?.includes(RoleCode.ADMIN)) return false;
  return !canReadDocument(doc, accessFromUser(user, 'retrieve'));
}

export function canWriteDocument(
  doc: Pick<DocumentEntity, 'authorId'>,
  user: AuthUser,
): boolean {
  if (user.roles?.includes(RoleCode.ADMIN)) return true;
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
