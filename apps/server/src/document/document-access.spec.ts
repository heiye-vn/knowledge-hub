import { describe, it, expect } from 'vitest';
import {
  accessFromUser,
  canEditDocumentContent,
  canManageDocumentLifecycle,
  canReadDocument,
  canReadDocumentContent,
  esVisibilityFilter,
  isAdminUser,
  isReviewerUser,
  wrapEsQuery,
  neo4jAccessParams,
  neo4jDocumentAccessWhere,
  neo4jRelationAccessWhere,
  ES_VISIBILITY_FIELDS,
} from './document-access.js';
import { DocumentStatus } from './document-status.js';
import { RoleCode } from '../common/constants/roles.js';
import type { AuthUser } from '../auth/auth-user.interface.js';

describe('document-access（权限职责分离 SoD）', () => {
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

  const dualAdminReviewer: AuthUser = {
    userId: '3',
    username: 'admin-rev',
    roles: [RoleCode.ADMIN, RoleCode.REVIEWER],
    permissions: ['*'],
    teamIds: ['team-admin'],
    reviewTeamIds: ['team-hr'],
    reviewCategoryIds: ['cat-policy'],
  };

  describe('角色判定', () => {
    it('isAdminUser / isReviewerUser 严格分离', () => {
      expect(isAdminUser(adminUser)).toBe(true);
      expect(isReviewerUser(adminUser)).toBe(false);
      expect(isAdminUser(reviewerUser)).toBe(false);
      expect(isReviewerUser(reviewerUser)).toBe(true);
      expect(isAdminUser(dualAdminReviewer)).toBe(true);
      expect(isReviewerUser(dualAdminReviewer)).toBe(true);
    });
  });

  describe('accessFromUser（retrieve vs manage 零管理员正文豁免）', () => {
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

    it('manage：管理员同样 unrestricted=false；具备 ROLE_REVIEWER 时携带审核范围', () => {
      expect(accessFromUser(adminUser, 'manage')).toEqual({
        unrestricted: false,
        userId: '1',
        teamIds: ['team-admin'],
      });
      expect(accessFromUser(reviewerUser, 'manage')).toEqual({
        unrestricted: false,
        userId: '2',
        teamIds: [],
        reviewTeamIds: ['team-hr'],
        reviewCategoryIds: ['cat-policy'],
      });
      expect(accessFromUser(dualAdminReviewer, 'manage')).toEqual({
        unrestricted: false,
        userId: '3',
        teamIds: ['team-admin'],
        reviewTeamIds: ['team-hr'],
        reviewCategoryIds: ['cat-policy'],
      });
    });
  });

  describe('canReadDocumentContent', () => {
    it('系统管理员无法读取他人私有、非同团队或未发布文档正文', () => {
      const privateOtherDraft = {
        authorId: '999',
        teamId: null,
        isPublic: false,
        status: DocumentStatus.Draft,
      };
      const privateOtherPublished = {
        authorId: '999',
        teamId: null,
        isPublic: false,
        status: DocumentStatus.Published,
      };
      const otherTeamPublished = {
        authorId: '999',
        teamId: 'team-secret',
        isPublic: false,
        status: DocumentStatus.Published,
      };
      const publicOtherDoc = {
        authorId: '999',
        teamId: null,
        isPublic: true,
        status: DocumentStatus.Published,
      };
      const ownTeamPublished = {
        authorId: '999',
        teamId: 'team-admin',
        isPublic: false,
        status: DocumentStatus.Published,
      };
      const ownDraft = {
        authorId: '1',
        teamId: null,
        isPublic: false,
        status: DocumentStatus.Draft,
      };

      expect(canReadDocumentContent(privateOtherDraft, adminUser)).toBe(false);
      expect(canReadDocumentContent(privateOtherPublished, adminUser)).toBe(false);
      expect(canReadDocumentContent(otherTeamPublished, adminUser)).toBe(false);
      expect(canReadDocumentContent(publicOtherDoc, adminUser)).toBe(true);
      expect(canReadDocumentContent(ownTeamPublished, adminUser)).toBe(true);
      expect(canReadDocumentContent(ownDraft, adminUser)).toBe(true);
    });

    it('审核员（含兼任管理员+审核员）仅可读取负责范围内的待审/已发布文档，不能读他人草稿', () => {
      for (const actor of [reviewerUser, dualAdminReviewer]) {
        expect(
          canReadDocumentContent(
            {
              authorId: '999',
              teamId: 'team-hr',
              categoryId: null,
              isPublic: false,
              status: DocumentStatus.PendingReview,
            },
            actor,
          ),
        ).toBe(true);
        expect(
          canReadDocumentContent(
            {
              authorId: '999',
              teamId: 'other-team',
              categoryId: 'cat-policy',
              isPublic: false,
              status: DocumentStatus.Published,
            },
            actor,
          ),
        ).toBe(true);
        expect(
          canReadDocumentContent(
            {
              authorId: '999',
              teamId: 'team-hr',
              categoryId: 'cat-policy',
              isPublic: false,
              status: DocumentStatus.Draft,
            },
            actor,
          ),
        ).toBe(false);
        expect(
          canReadDocumentContent(
            {
              authorId: '999',
              teamId: 'team-fin',
              categoryId: 'cat-other',
              isPublic: false,
              status: DocumentStatus.Published,
            },
            actor,
          ),
        ).toBe(false);
      }
    });

    it('作者本人可读任何状态的文档（包含草稿/待审/归档）', () => {
      expect(
        canReadDocumentContent(
          {
            authorId: '100',
            teamId: null,
            isPublic: false,
            status: DocumentStatus.Draft,
          },
          normalUser,
        ),
      ).toBe(true);
      expect(
        canReadDocumentContent(
          {
            authorId: '100',
            teamId: 'other-team',
            isPublic: false,
            status: DocumentStatus.PendingReview,
          },
          normalUser,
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

  describe('canEditDocumentContent vs canManageDocumentLifecycle', () => {
    it('正文编辑仅允许作者本人，系统管理员不可编辑他人文档', () => {
      expect(canEditDocumentContent({ authorId: '100' }, normalUser)).toBe(true);
      expect(canEditDocumentContent({ authorId: '999' }, normalUser)).toBe(false);
      expect(canEditDocumentContent({ authorId: '1' }, adminUser)).toBe(true);
      expect(canEditDocumentContent({ authorId: '999' }, adminUser)).toBe(false);
    });

    it('生命周期治理（下架/归档/删除/撤回）允许作者本人与系统管理员', () => {
      expect(canManageDocumentLifecycle({ authorId: '100' }, normalUser)).toBe(true);
      expect(canManageDocumentLifecycle({ authorId: '999' }, normalUser)).toBe(false);
      expect(canManageDocumentLifecycle({ authorId: '999' }, adminUser)).toBe(true);
      expect(canManageDocumentLifecycle({ authorId: '999' }, reviewerUser)).toBe(false);
    });
  });

  describe('esVisibilityFilter', () => {
    it('retrieve 与 manage 下管理员均不返回 null（强制带上可见性过滤）', () => {
      const expected = {
        bool: {
          should: [
            { term: { is_public: true } },
            { term: { author_id: '1' } },
            { terms: { team_id: ['team-admin'] } },
          ],
          minimum_should_match: 1,
        },
      };
      expect(
        esVisibilityFilter(accessFromUser(adminUser, 'retrieve'), ES_VISIBILITY_FIELDS),
      ).toEqual(expected);
      expect(
        esVisibilityFilter(accessFromUser(adminUser, 'manage'), ES_VISIBILITY_FIELDS),
      ).toEqual(expected);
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
