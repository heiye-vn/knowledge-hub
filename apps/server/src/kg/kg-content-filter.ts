/**
 * KG 实体抽取前置内容过滤（文档级 + 分块级）
 *
 * 【设计目标】
 * 在调用高耗时、高成本的 LLM 抽取前，过滤掉明显不具备实体抽取价值的内容
 * （如纯代码块、纯数学公式、纯图片/链接列表、极短测试文本或纯数字/符号），
 * 既节省 Token 与队列时间，也避免 LLM 强行抽取泛化词或代码标识符污染全局图谱。
 */

/** 文档级默认最小有效语义字符数（设为 0 可关闭过滤） */
export const DEFAULT_KG_MIN_EFFECTIVE_CHARS = 30;

/** 分块级默认最小有效语义字符数（设为 0 可关闭过滤） */
export const DEFAULT_KG_MIN_CHUNK_EFFECTIVE_CHARS = 20;

export interface KgContentEvaluation {
  eligible: boolean;
  effectiveChars: number;
  minEffectiveChars: number;
  reason?: 'empty_content' | 'low_information';
}

/**
 * 剥离 Markdown 非正文噪声，提取用于判断信息量的纯语义文本：
 * 1. 移除围栏代码块（``` / ~~~）与展示型数学公式块（$$...$$）
 * 2. 移除图片语法 ![alt](url)，保留链接展示文本 [text](url) -> text
 * 3. 移除行内代码、裸 URL、HTML 标签与表格分隔线
 * 4. 仅统计 Unicode 字母与表意文字（\p{L}），排除纯数字、纯标点与空白
 */
export function extractEffectiveProseText(raw: string): string {
  if (!raw) return '';

  const stripped = raw
    // 围栏代码块（```...``` 或 ~~~...~~~）
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\r?\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, ' ')
    // 未闭合的围栏代码块（截断片段兜底）
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\r?\n[\s\S]*$/gm, ' ')
    // 展示型数学公式块 $$...$$
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    // Markdown 图片 ![alt](url)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    // Markdown 链接 [text](url) -> 仅保留 text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // 引用式链接定义 [id]: https://...
    .replace(/^[ \t]*\[[^\]]+\]:[ \t]*\S+.*$/gm, ' ')
    // 行内代码 `code`
    .replace(/`[^`\n]+`/g, ' ')
    // 裸 URL
    .replace(/https?:\/\/\S+/gi, ' ')
    // HTML 标签
    .replace(/<[^>]+>/g, ' ')
    // 表格对齐分隔行 | --- | :---: |
    .replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*$/gm, ' ');

  return stripped.replace(/\s+/g, ' ').trim();
}

/** 统计文本中的有效语言字符数（汉字、假名、拉丁字母等 Unicode \p{L}，不含纯数字与符号） */
export function countEffectiveSemanticChars(raw: string): number {
  const prose = extractEffectiveProseText(raw);
  if (!prose) return 0;
  const matches = prose.match(/\p{L}/gu);
  return matches ? matches.length : 0;
}

/**
 * 评估正文或分块是否满足 LLM 实体抽取门槛。
 * - 纯空白直接判为 empty_content
 * - minEffectiveChars <= 0 时不设低信息量门槛（仅过滤纯空白）
 * - 有效语义字符数低于 minEffectiveChars 时判为 low_information
 */
export function evaluateKgContent(
  content: string | null | undefined,
  minEffectiveChars: number,
): KgContentEvaluation {
  const threshold = Number.isFinite(minEffectiveChars)
    ? Math.max(0, Math.floor(minEffectiveChars))
    : 0;

  if (!content?.trim()) {
    return {
      eligible: false,
      effectiveChars: 0,
      minEffectiveChars: threshold,
      reason: 'empty_content',
    };
  }

  const effectiveChars = countEffectiveSemanticChars(content);
  if (threshold > 0 && effectiveChars < threshold) {
    return {
      eligible: false,
      effectiveChars,
      minEffectiveChars: threshold,
      reason: 'low_information',
    };
  }

  return {
    eligible: true,
    effectiveChars,
    minEffectiveChars: threshold,
  };
}

