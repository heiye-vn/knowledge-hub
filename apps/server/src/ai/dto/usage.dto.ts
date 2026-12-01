import { IsIn, IsOptional, Matches } from 'class-validator';
import type { LlmPurpose } from '../../model/model-config.js';

const PURPOSES: readonly LlmPurpose[] = [
  'chat',
  'route',
  'rewrite',
  'compress',
  'memory',
  'kg_extract',
  'judge',
];

/** LLM 用量汇总查询参数（GET /ai/usage/summary） */
export class QueryUsageSummaryDto {
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate 格式须为 YYYY-MM-DD',
  })
  startDate?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate 格式须为 YYYY-MM-DD',
  })
  endDate?: string;

  @IsOptional()
  @Matches(/^\d+$/, { message: 'userId 须为纯数字字符串' })
  userId?: string;

  @IsOptional()
  @IsIn(PURPOSES)
  purpose?: LlmPurpose;
}

