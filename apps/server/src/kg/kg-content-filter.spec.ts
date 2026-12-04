import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KG_MIN_CHUNK_EFFECTIVE_CHARS,
  DEFAULT_KG_MIN_EFFECTIVE_CHARS,
  countEffectiveSemanticChars,
  evaluateKgContent,
} from './kg-content-filter.js';

describe('kg-content-filter 前置内容过滤', () => {
  it('纯空白文本返回 empty_content', () => {
    expect(evaluateKgContent('   \n\t  ', DEFAULT_KG_MIN_EFFECTIVE_CHARS)).toEqual({
      eligible: false,
      effectiveChars: 0,
      minEffectiveChars: DEFAULT_KG_MIN_EFFECTIVE_CHARS,
      reason: 'empty_content',
    });
  });

  it('纯代码块、纯图片、纯 URL、纯数字与表格分隔线被识别为低信息量', () => {
    const pureCode = [
      '# 代码示例',
      '```typescript',
      'export function add(a: number, b: number) {',
      '  return a + b;',
      '}',
      '```',
    ].join('\n');
    expect(evaluateKgContent(pureCode, DEFAULT_KG_MIN_EFFECTIVE_CHARS)).toMatchObject({
      eligible: false,
      reason: 'low_information',
    });

    const pureMediaAndLinks = [
      '![架构图](https://example.com/arch.png)',
      'https://example.com/a/b/c/d/e/f/g',
      '| 100 | 200 | 300 |',
      '| --- | --- | --- |',
      '| 400 | 500 | 600 |',
    ].join('\n');
    expect(
      evaluateKgContent(pureMediaAndLinks, DEFAULT_KG_MIN_EFFECTIVE_CHARS),
    ).toMatchObject({
      eligible: false,
      effectiveChars: 0,
      reason: 'low_information',
    });
  });

  it('纯公式块被剥离，不计入有效语义字符', () => {
    const mathOnly = '$$\n\\sum_{i=1}^{n} x_i = \\alpha + \\beta\n$$';
    expect(countEffectiveSemanticChars(mathOnly)).toBe(0);
    expect(
      evaluateKgContent(mathOnly, DEFAULT_KG_MIN_CHUNK_EFFECTIVE_CHARS),
    ).toMatchObject({
      eligible: false,
      reason: 'low_information',
    });
  });

  it('极短测试正文低于阈值时判为 low_information，阈值为 0 时放行', () => {
    const shortText = '测试一下看看能不能发布。';
    expect(evaluateKgContent(shortText, 30)).toMatchObject({
      eligible: false,
      reason: 'low_information',
    });
    expect(evaluateKgContent(shortText, 0)).toMatchObject({
      eligible: true,
    });
  });

  it('正常业务制度正文通过过滤，且 Markdown 链接保留锚文本', () => {
    const doc = [
      '# 差旅报销管理办法',
      '财务部负责[差旅报销管理](https://intra.example.com/policy)，制定报销标准并审核单据。',
      '出差申请必须提前三天提交，由直属主管审批后方可出行。',
    ].join('\n');
    const result = evaluateKgContent(doc, DEFAULT_KG_MIN_EFFECTIVE_CHARS);
    expect(result.eligible).toBe(true);
    expect(result.effectiveChars).toBeGreaterThanOrEqual(
      DEFAULT_KG_MIN_EFFECTIVE_CHARS,
    );
  });
});

