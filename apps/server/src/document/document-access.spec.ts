import { describe, it, expect } from 'vitest';
import {
  accessFromUser,
  canReadDocument,
  canWriteDocument,
  isAdminPrivilegeRead,
  esVisibilityFilter,
  wrapEsQuery,
  neo4jAccessParams,
  neo4jDocumentAccessWhere,
  neo4jRelationAccessWhere,
  ES_VISIBILITY_FIELDS,
} from './document-access.js';
import { DocumentStatus } from './document-status.js';
import { RoleCode } from '../common/constants/roles.js';
import type { AuthUser } from '../auth/auth-user.interface.js';

describe('document-access', () => {
  const normalUser: AuthUser = {
    userId: '100',
    username: 'alice',
    roles: [RoleCode.USER],
    permissions: [],
    teamIds: ['team-1', 'team-2'],
  };

  const adminUser: AuthUser = {
    userId: '1',
    username: 'admin',
    roles: [RoleCode.ADMIN],
    permissions: ['*'],
    teamIds: ['team-admin'],
  };

  const reviewerUser: AuthUser = {
    userId: '2',
    username: 'reviewer',
    roles: [RoleCode.REVIEWER],
    permissions: [],
    teamIds: [],
    reviewTeamIds: ['team-hr'],
    reviewCategoryIds: ['cat-policy'],
  };

  describe('accessFromUser（retrieve vs manage 语义分离）', () => {
    it('retrieve（默认）彻底取消管理员与审核员豁免', () => {
      expect(accessFromUser(normalUser)).toEqual({
        unrestricted: false,
        userId: '100',
        teamIds: ['team-1', 'team-2'],
      });
      expect(accessFromUser(adminUser, 'retrieve')).toEqual({
        unrestricted: false,
        userId: '1',
        teamIds: ['team-admin'],
      });
      expect(accessFromUser(reviewerUser, 'retrieve')).toEqual({
        unrestricted: false,
        userId: '2',
        teamIds: [],
      });
    });

    it('manage：仅管理员 unrestricted 为 true；审核员携带负责团队/分类但不 unrestricted', () => {
      expect(accessFromUser(adminUser, 'manage').unrestricted).toBe(true);
      expect(accessFromUser(reviewerUser, 'manage')).toEqual({
        unrestricted: false,
        userId: '2',
        teamIds: [],
        reviewTeamIds: ['team-hr'],
        reviewCategoryIds: ['cat-policy'],
      });
    });
  });

  describe('canReadDocument', () => {
    it('manage 模式下管理员无限制放行，retrieve 模式下不能读取他人私有/未发布文档', () => {
      const privateOtherDoc = {
        authorId: '999',
        teamId: 'team-secret',
        isPublic: false,
        status: DocumentStatus.Draft,
      };
      expect(
        canReadDocument(privateOtherDoc, accessFromUser(adminUser, 'manage')),
      ).toBe(true);
      expect(
        canReadDocument(privateOtherDoc, accessFromUser(adminUser, 'retrieve')),
      ).toBe(false);
    });

    it('审核员在 manage 模式下仅可读取负责范围内的待审核/已发布文档，不能读他人草稿', () => {
      const manageScope = accessFromUser(reviewerUser, 'manage');
      // 命中负责团队 + 待审核 -> 可读
      expect(
        canReadDocument(
          {
            authorId: '999',
            teamId: 'team-hr',
            categoryId: null,
            isPublic: false,
            status: DocumentStatus.PendingReview,
          },
          manageScope,
        ),
      ).toBe(true);
      // 命中负责分类 + 已发布私有 -> 可读
      expect(
        canReadDocument(
          {
            authorId: '999',
            teamId: 'other-team',
            categoryId: 'cat-policy',
            isPublic: false,
            status: DocumentStatus.Published,
          },
          manageScope,
        ),
      ).toBe(true);
      // 他人草稿即使在负责团队内也不可读
      expect(
        canReadDocument(
          {
            authorId: '999',
            teamId: 'team-hr',
            categoryId: 'cat-policy',
            isPublic: false,
            status: DocumentStatus.Draft,
          },
          manageScope,
        ),
      ).toBe(false);
      // 范围外团队的已发布私有文档不可读
      expect(
        canReadDocument(
          {
            authorId: '999',
            teamId: 'team-fin',
            categoryId: 'cat-other',
            isPublic: false,
            status: DocumentStatus.Published,
          },
          manageScope,
        ),
      ).toBe(false);
    });

    it('作者本人可读任何状态的文档（包含草稿/待审/归档）', () => {
      const scope = accessFromUser(normalUser, 'manage');
      expect(
        canReadDocument(
          {
            authorId: '100',
            teamId: null,
            isPublic: false,
            status: DocumentStatus.Draft,
          },
          scope,
        ),
      ).toBe(true);
      expect(
        canReadDocument(
          {
            authorId: '100',
            teamId: 'other-team',
            isPublic: false,
            status: DocumentStatus.PendingReview,
          },
          scope,
        ),
      ).toBe(true);
    });

    it('已发布公开文档与所在团队文档对普通用户可读，其它不可读', () => {
      const scope = accessFromUser(normalUser, 'retrieve');
      expect(
        canReadDocument(
          {
            authorId: '999',
            teamId: null,
            isPublic: true,
            status: DocumentStatus.Published,
          },
          scope,
        ),
      ).toBe(true);
      expect(
        canReadDocument(
          {
            authorId: '999',
            teamId: 'team-1',
            isPublic: false,
            status: DocumentStatus.Published,
          },
          scope,
        ),
      ).toBe(true);
      expect(
        canReadDocument(
          {
            authorId: '999',
            teamId: 'team-999',
            isPublic: false,
            status: DocumentStatus.Published,
          },
          scope,
        ),
      ).toBe(false);
    });
  });

  describe('isAdminPrivilegeRead', () => {
    it('管理员查阅他人未公开且非同团队文档（含待审/草稿）判定为特权查阅', () => {
      expect(
        isAdminPrivilegeRead(
          {
            authorId: '999',
            teamId: 'team-999',
            isPublic: false,
            status: DocumentStatus.Published,
          },
          adminUser,
        ),
      ).toBe(true);
      expect(
        isAdminPrivilegeRead(
          {
            authorId: '999',
            teamId: 'team-admin',
            isPublic: true,
            status: DocumentStatus.Draft,
          },
          adminUser,
        ),
      ).toBe(true);
    });

    it('管理员看自己的文档、已发布公开文档或所在团队文档不判定为特权查阅；非管理员返回 false', () => {
      expect(
        isAdminPrivilegeRead(
          {
            authorId: '1',
            teamId: null,
            isPublic: false,
            status: DocumentStatus.Draft,
          },
          adminUser,
        ),
      ).toBe(false);
      expect(
        isAdminPrivilegeRead(
          {
            authorId: '999',
            teamId: null,
            isPublic: true,
            status: DocumentStatus.Published,
          },
          adminUser,
        ),
      ).toBe(false);
      expect(
        isAdminPrivilegeRead(
          {
            authorId: '999',
            teamId: 'team-admin',
            isPublic: false,
            status: DocumentStatus.Published,
          },
          adminUser,
        ),
      ).toBe(false);
      expect(
        isAdminPrivilegeRead(
          {
            authorId: '999',
            teamId: 'team-hr',
            isPublic: false,
            status: DocumentStatus.PendingReview,
          },
          reviewerUser,
        ),
      ).toBe(false);
    });
  });

  describe('canWriteDocument', () => {
    it('系统管理员拥有写权限', () => {
      expect(canWriteDocument({ authorId: '999' }, adminUser)).toBe(true);
    });

    it('作者本人拥有写权限，非作者普通用户无写权限', () => {
      expect(canWriteDocument({ authorId: '100' }, normalUser)).toBe(true);
      expect(canWriteDocument({ authorId: '999' }, normalUser)).toBe(false);
    });
  });

  describe('esVisibilityFilter', () => {
    it('retrieve 下管理员也不返回 null（强制带上可见性过滤）', () => {
      expect(
        esVisibilityFilter(accessFromUser(adminUser, 'retrieve'), ES_VISIBILITY_FIELDS),
      ).toEqual({
        bool: {
          should: [
            { term: { is_public: true } },
            { term: { author_id: '1' } },
            { terms: { team_id: ['team-admin'] } },
          ],
          minimum_should_match: 1,
        },
      });
      expect(
        esVisibilityFilter(accessFromUser(adminUser, 'manage'), ES_VISIBILITY_FIELDS),
      ).toBeNull();
    });

    it('有团队的用户生成包含 is_public、author_id 和 team_id 的 should 子句', () => {
      const scope = accessFromUser(normalUser, 'retrieve');
      const filter = esVisibilityFilter(scope, ES_VISIBILITY_FIELDS);
      expect(filter).toEqual({
        bool: {
          should: [
            { term: { is_public: true } },
            { term: { author_id: '100' } },
            { terms: { team_id: ['team-1', 'team-2'] } },
          ],
          minimum_should_match: 1,
        },
      });
    });

    it('无团队的用户生成不含 team_id 的 should 子句', () => {
      const userWithoutTeams: AuthUser = { ...normalUser, teamIds: [] };
      const scope = accessFromUser(userWithoutTeams, 'retrieve');
      const filter = esVisibilityFilter(scope, ES_VISIBILITY_FIELDS);
      expect(filter).toEqual({
        bool: {
          should: [
            { term: { is_public: true } },
            { term: { author_id: '100' } },
          ],
          minimum_should_match: 1,
        },
      });
    });
  });

  describe('wrapEsQuery', () => {
    const baseQuery = { match_all: {} };

    it('无 filter 时原样返回 query', () => {
      expect(wrapEsQuery(baseQuery, null)).toBe(baseQuery);
    });

    it('有 filter 时包裹为 bool.must + bool.filter', () => {
      const filter = { term: { is_public: true } };
      expect(wrapEsQuery(baseQuery, filter)).toEqual({
        bool: {
          must: [baseQuery],
          filter: [filter],
        },
      });
    });
  });

  describe('neo4jAccessParams & neo4jDocumentAccessWhere', () => {
    it('生成正确的 Cypher 参数', () => {
      const scope = accessFromUser(normalUser, 'retrieve');
      expect(neo4jAccessParams(scope)).toEqual({
        unrestricted: false,
        accessUserId: '100',
        accessTeamIds: ['team-1', 'team-2'],
        publishedStatus: DocumentStatus.Published,
      });
      expect(neo4jAccessParams(undefined)).toEqual({
        unrestricted: true,
        accessUserId: '',
        accessTeamIds: [],
        publishedStatus: DocumentStatus.Published,
      });
    });

    it('生成带发布状态与可见性的 Cypher 过滤子句', () => {
      expect(neo4jDocumentAccessWhere('d')).toBe(
        '(d.status = $publishedStatus AND ($unrestricted OR d.authorId = $accessUserId OR d.isPublic = true OR d.teamId IN $accessTeamIds))',
      );
      expect(neo4jDocumentAccessWhere('n')).toBe(
        '(n.status = $publishedStatus AND ($unrestricted OR n.authorId = $accessUserId OR n.isPublic = true OR n.teamId IN $accessTeamIds))',
      );
    });

    it('关系可见性严格沿 sourceChunkIds 回查来源文档', () => {
      expect(neo4jRelationAccessWhere('r')).toBe(
        'EXISTS { MATCH (d:KnowledgeDocument)-[:HAS_CHUNK]->(c:DocumentChunk) ' +
          'WHERE c.chunkId IN coalesce(r.sourceChunkIds, []) ' +
          'AND (d.status = $publishedStatus AND ($unrestricted OR d.authorId = $accessUserId OR d.isPublic = true OR d.teamId IN $accessTeamIds)) }',
      );
    });
  });
});
