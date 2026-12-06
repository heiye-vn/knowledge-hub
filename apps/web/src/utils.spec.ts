import { describe, expect, it } from 'vitest'
import {
  can,
  canEditDocumentContent,
  canManageDocumentLifecycle,
  escapeHtml,
  flattenCategories,
  formatFileSize,
  getVisibilityMeta,
  isAdmin,
  isReviewer,
  normalizeSearchTags,
  parseHighlightSegments,
  pickSearchSnippet,
  roleLabel,
} from './utils'
import { extFromName, fileTypeLabel } from './components/FileTypeIcon'
import type { AuthUser } from './types'

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    userId: 'u1',
    username: 'user',
    roles: ['ROLE_USER'],
    permissions: [],
    teamIds: [],
    ...overrides,
  }
}

describe('权限工具', () => {
  it('未登录用户没有任何权限', () => {
    expect(can(null, 'document:list')).toBe(false)
    expect(isAdmin(null)).toBe(false)
    expect(isReviewer(null)).toBe(false)
    expect(canEditDocumentContent({ authorId: 'u1' }, null)).toBe(false)
    expect(canManageDocumentLifecycle({ authorId: 'u1' }, null)).toBe(false)
  })

  it('管理员与通配权限短路放行', () => {
    expect(can(makeUser({ roles: ['ROLE_ADMIN'] }), 'anything')).toBe(true)
    expect(can(makeUser({ permissions: ['*'] }), 'anything')).toBe(true)
    expect(isAdmin(makeUser({ roles: ['ROLE_ADMIN'] }))).toBe(true)
  })

  it('普通用户只命中显式权限码', () => {
    const user = makeUser({ permissions: ['document:list'] })
    expect(can(user, 'document:list')).toBe(true)
    expect(can(user, 'document:delete')).toBe(false)
  })

  it('审核员身份严格仅认 ROLE_REVIEWER（剥离 ROLE_ADMIN 默认审核权）', () => {
    expect(isReviewer(makeUser({ roles: ['ROLE_REVIEWER'] }))).toBe(true)
    expect(
      isReviewer(makeUser({ roles: ['ROLE_ADMIN', 'ROLE_REVIEWER'] })),
    ).toBe(true)
    expect(isReviewer(makeUser({ roles: ['ROLE_ADMIN'] }))).toBe(false)
    expect(isReviewer(makeUser())).toBe(false)
  })

  it('正文编辑仅作者本人；生命周期治理允许作者或系统管理员', () => {
    const author = makeUser({ userId: 'u1' })
    const other = makeUser({ userId: 'u2' })
    const admin = makeUser({ userId: 'u2', roles: ['ROLE_ADMIN'] })

    expect(canEditDocumentContent({ authorId: 'u1' }, author)).toBe(true)
    expect(canEditDocumentContent({ authorId: 'u1' }, other)).toBe(false)
    expect(canEditDocumentContent({ authorId: 'u1' }, admin)).toBe(false)
    expect(canEditDocumentContent({ authorId: null }, author)).toBe(false)

    expect(canManageDocumentLifecycle({ authorId: 'u1' }, author)).toBe(true)
    expect(canManageDocumentLifecycle({ authorId: 'u1' }, other)).toBe(false)
    expect(canManageDocumentLifecycle({ authorId: 'u1' }, admin)).toBe(true)
  })

  it('可见性标签按公开 / 团队 / 个人降级', () => {
    expect(getVisibilityMeta({ isPublic: true, teamId: 't1' }).scope).toBe(
      'public',
    )
    expect(getVisibilityMeta({ isPublic: false, teamId: 't1' }).scope).toBe(
      'team',
    )
    expect(getVisibilityMeta({}).scope).toBe('private')
  })

  it('HTML 转义覆盖标签、属性与引号', () => {
    expect(escapeHtml(`<img src=x onerror="alert('x')">`)).toBe(
      '&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;',
    )
    expect(escapeHtml('财务部 & 差旅')).toBe('财务部 &amp; 差旅')
  })

  it('分类树按层级打平，子分类带全角缩进', () => {
    const flat = flattenCategories([
      {
        id: '1',
        name: '制度规范',
        parentId: '0',
        sort: 1,
        children: [
          {
            id: '2',
            name: '财务制度',
            parentId: '1',
            sort: 1,
            children: [],
          },
        ],
      },
      { id: '3', name: '技术文档', parentId: '0', sort: 2, children: [] },
    ])
    expect(flat.map((item) => item.id)).toEqual(['1', '2', '3'])
    expect(flat.map((item) => item.label)).toEqual([
      '制度规范',
      '　财务制度',
      '技术文档',
    ])
  })

  it('formatFileSize 正确转换字节体积', () => {
    expect(formatFileSize(null)).toBe('')
    expect(formatFileSize(512)).toBe('512 B')
    expect(formatFileSize('2048')).toBe('2.0 KB')
    expect(formatFileSize(2.5 * 1024 * 1024)).toBe('2.5 MB')
  })

  it('文件类型优先使用 fileExtension，且版本号小数点不误判为 FILE', () => {
    expect(extFromName('新员工入职指南（研发中心）v1.1')).toBe('md')
    expect(fileTypeLabel('新员工入职指南（研发中心）v1.1')).toBe('MD')
    expect(fileTypeLabel('新员工入职指南（研发中心）v1.1', 'pdf')).toBe('PDF')
    expect(fileTypeLabel('架构图.png')).toBe('IMG')
    expect(fileTypeLabel('任意标题', '.docx')).toBe('DOCX')
    expect(fileTypeLabel('未知附件', 'csv')).toBe('FILE')
  })

  it('roleLabel 将系统角色码映射为友好中文标签，未知编码回退原值', () => {
    expect(roleLabel('ROLE_ADMIN')).toBe('系统管理员')
    expect(roleLabel('ROLE_REVIEWER')).toBe('文档审核员')
    expect(roleLabel('ROLE_USER')).toBe('普通成员')
    expect(roleLabel('ROLE_FINANCE_EDITOR')).toBe('ROLE_FINANCE_EDITOR')
  })

  it('normalizeSearchTags 兼容数组、逗号分隔字符串与空值', () => {
    expect(normalizeSearchTags(['架构', ' ES ', ''])).toEqual(['架构', 'ES'])
    expect(normalizeSearchTags('a, b, ')).toEqual(['a', 'b'])
    expect(normalizeSearchTags(null)).toEqual([])
    expect(normalizeSearchTags(undefined)).toEqual([])
  })

  it('pickSearchSnippet 按正文高亮 > snippet > 摘要高亮 > 原始摘要顺序回退', () => {
    expect(
      pickSearchSnippet({
        highlight: { content: ['<em>正文</em>片段'], summary: ['<em>摘要</em>片段'] },
        snippet: '默认截断片段',
        summary: '原始摘要',
      }),
    ).toBe('<em>正文</em>片段')
    expect(
      pickSearchSnippet({
        highlight: { summary: ['<em>摘要</em>片段'] },
        snippet: '默认截断片段',
        summary: '原始摘要',
      }),
    ).toBe('默认截断片段')
    expect(
      pickSearchSnippet({
        highlight: { summary: ['<em>摘要</em>片段'] },
        snippet: null,
        summary: '原始摘要',
      }),
    ).toBe('<em>摘要</em>片段')
    expect(
      pickSearchSnippet({
        highlight: null,
        snippet: null,
        summary: '原始摘要',
      }),
    ).toBe('原始摘要')
    expect(
      pickSearchSnippet({ highlight: null, snippet: null, summary: null }),
    ).toBe('')
  })

  it('parseHighlightSegments 拆分 ES 高亮片段并保持潜在脚本为纯文本', () => {
    expect(parseHighlightSegments('普通<em>高亮</em>文本')).toEqual([
      { text: '普通', highlighted: false },
      { text: '高亮', highlighted: true },
      { text: '文本', highlighted: false },
    ])
    expect(parseHighlightSegments('<img src=x><em>命中</em>')).toEqual([
      { text: '<img src=x>', highlighted: false },
      { text: '命中', highlighted: true },
    ])
    expect(parseHighlightSegments('')).toEqual([])
  })
})
