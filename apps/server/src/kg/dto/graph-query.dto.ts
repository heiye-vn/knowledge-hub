import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import type { GraphViewScope } from '../types/kg.types.js';

const GRAPH_VIEW_SCOPES: GraphViewScope[] = ['all', 'public', 'team', 'mine'];

function parseBooleanQuery(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return undefined;
}

/** 实体检索请求（GET /kg/entities） */
export class GraphEntitiesDto {
  /** 关键词（实体名包含匹配，大小写不敏感）；空 = 全部 */
  @IsOptional()
  @IsString()
  keyword?: string;

  /** 返回条数 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/** 邻居查询请求（GET /kg/neighbors） */
export class GraphNeighborsDto {
  /** 中心实体名（逐字匹配） */
  @IsString()
  @IsNotEmpty()
  name!: string;

  /** 返回条数 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/** 图谱关键词检索请求（GET /kg/search，feat-v10） */
export class GraphSearchDto {
  /** 关键词：跨文档/块/实体三类节点的六种属性做包含匹配 */
  @IsString()
  @IsNotEmpty()
  keyword!: string;

  /** 返回条数 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

/** 图谱节点 / 边列表请求（GET /kg/nodes、/kg/edges，feat-v10） */
export class GraphQueryDto {
  /** 实体类型过滤（PERSON / ORGANIZATION / CONCEPT …；空 = 全部） */
  @IsOptional()
  @IsString()
  type?: string;

  /** 返回条数 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  limit?: number;
}

/** 全景图谱查询请求（GET /kg/overview） */
export class GraphOverviewDto {
  /** 视图范围切片：全部可见 / 公开知识库 / 团队空间 / 我的文档 */
  @IsOptional()
  @IsIn(GRAPH_VIEW_SCOPES)
  scope?: GraphViewScope;

  /** 分类 ID 过滤 */
  @IsOptional()
  @IsString()
  categoryId?: string;

  /** 单篇文档聚焦下钻（传文档 ID 时仅展示该文档的精简核心子图） */
  @IsOptional()
  @IsString()
  documentId?: string;

  /** 关键词（匹配文档标题、摘要、标签或实体名/描述/别名） */
  @IsOptional()
  @IsString()
  keyword?: string;

  /** 实体类型过滤 */
  @IsOptional()
  @IsString()
  entityType?: string;

  /** 文档 updatedAt 下界（ISO 8601 字符串） */
  @IsOptional()
  @IsString()
  from?: string;

  /** 文档 updatedAt 上界（ISO 8601 字符串） */
  @IsOptional()
  @IsString()
  to?: string;

  /** 是否在画布上显示文档节点与提及边（默认 false，仅展示核心实体关系骨架） */
  @IsOptional()
  @Transform(({ value }) => parseBooleanQuery(value))
  @IsBoolean()
  includeDocuments?: boolean;

  /** 首屏核心实体预算上限（默认 40，最小 5，最大 120） */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(120)
  entityLimit?: number;

  /** 左侧导航栏与文档图层的文档条数上限（默认 50，最小 1，最大 100） */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  docLimit?: number;
}

/** 实体详情与原文溯源请求（GET /kg/entity-detail） */
export class GraphEntityDetailDto {
  /** 实体精确名称 */
  @IsString()
  @IsNotEmpty()
  name!: string;

  /** 当前视图范围切片 */
  @IsOptional()
  @IsIn(GRAPH_VIEW_SCOPES)
  scope?: GraphViewScope;

  /** 分类 ID 过滤 */
  @IsOptional()
  @IsString()
  categoryId?: string;

  /** 单篇聚焦文档 ID（可选） */
  @IsOptional()
  @IsString()
  documentId?: string;

  /** 溯源原文分块数量上限（默认 8，最大 30） */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  chunkLimit?: number;

  /** 关联关系条数上限（默认 30，最大 100） */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  relationLimit?: number;
}

/** 实体 1~2 跳邻居子图展开请求（GET /kg/subgraph） */
export class GraphSubgraphDto {
  /** 中心实体精确名称 */
  @IsString()
  @IsNotEmpty()
  name!: string;

  /** 展开跳数（1 或 2，默认 1） */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2)
  hops?: number;

  /** 展开后返回实体节点总数上限（默认 25，最大 80） */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(80)
  limit?: number;

  /** 当前视图范围切片 */
  @IsOptional()
  @IsIn(GRAPH_VIEW_SCOPES)
  scope?: GraphViewScope;

  /** 分类 ID 过滤 */
  @IsOptional()
  @IsString()
  categoryId?: string;

  /** 单篇聚焦文档 ID（可选） */
  @IsOptional()
  @IsString()
  documentId?: string;
}

/** 入图覆盖率统计请求（GET /kg/coverage） */
export class GraphCoverageDto {
  /** 视图范围切片：全部可见 / 公开知识库 / 团队空间 / 我的文档 */
  @IsOptional()
  @IsIn(GRAPH_VIEW_SCOPES)
  scope?: GraphViewScope;

  /** 分类 ID 过滤 */
  @IsOptional()
  @IsString()
  categoryId?: string;
}

