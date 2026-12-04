import { describe, expect, it } from 'vitest'
import {
  KG_ENTITY_TYPE_ORDER,
  KG_RELATION_LABELS,
  formatChunkSnippet,
  getEntityTypeColor,
  getEntityTypeLabel,
  getRelationLabel,
} from './kg'

describe('KG 前端常量映射', () => {
  it('覆盖全部 10 类实体中文名与独立配色', () => {
    expect(KG_ENTITY_TYPE_ORDER).toHaveLength(10)
    const colors = new Set<string>()
    for (const type of KG_ENTITY_TYPE_ORDER) {
      expect(getEntityTypeLabel(type)).not.toBe(type)
      const color = getEntityTypeColor(type)
      expect(color).toMatch(/^#[0-9a-f]{6}$/i)
      colors.add(color)
    }
    expect(colors.size).toBe(10)
  })

  it('覆盖全部 12 类语义关系中文标签，支持大小写不敏感与兜底', () => {
    expect(Object.keys(KG_RELATION_LABELS)).toHaveLength(12)
    expect(getRelationLabel('RESPONSIBLE_FOR')).toBe('负责')
    expect(getRelationLabel('requires')).toBe('依赖/要求')
    expect(getRelationLabel('RELATED_TO')).toBe('关联')
    expect(getRelationLabel('提及')).toBe('提及')
    expect(getRelationLabel(null)).toBe('关联')
  })

  it('formatChunkSnippet 将 HTML 表格与 Markdown 标题清洗为易读纯文本', () => {
    const raw = [
      '## 考勤与休假管理制度',
      '',
      '<table>',
      '  <tbody>',
      '    <tr><th scope="row">制度编号</th><td>YL-HR-002</td></tr>',
      '    <tr><th scope="row">版本号</th><td>1.1</td></tr>',
      '  </tbody>',
      '</table>',
    ].join('\n')

    expect(formatChunkSnippet(raw, '考勤与休假管理制度')).toBe(
      '制度编号：YL-HR-002\n版本号：1.1',
    )

    const multiCol =
      '<table><tr><th>角色</th><th>审批权限</th><th>备注</th></tr><tr><td>直属主管</td><td>3天以内</td><td>需OA提交</td></tr></table>'
    expect(formatChunkSnippet(multiCol)).toBe(
      '角色 | 审批权限 | 备注\n直属主管 | 3天以内 | 需OA提交',
    )
  })
})
