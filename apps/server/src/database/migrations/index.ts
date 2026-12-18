import { Baseline1780000000000 } from './1780000000000-baseline.js';
import { IndexOutbox1790000001000 } from './1790000001000-index-outbox.js';
import { DocumentImports1790000002000 } from './1790000002000-document-imports.js';
import { DocumentImportDismiss1790000003000 } from './1790000003000-document-import-dismiss.js';
import { DocumentExperience1790000004000 } from './1790000004000-document-experience.js';
import { ChatMemoryMirror1790000005000 } from './1790000005000-chat-memory-mirror.js';
import { Observability1790000006000 } from './1790000006000-observability.js';
import { LlmUsage1790000007000 } from './1790000007000-llm-usage.js';
import { ReviewScope1790000008000 } from './1790000008000-review-scope.js';
import { SodStripAdminSeedReviewer1790000009000 } from './1790000009000-sod-strip-admin-seed-reviewer.js';
import { SodStripAdminReviewPermission1790000010000 } from './1790000010000-sod-strip-admin-review-permission.js';
import { AuditLogClientMeta1790000011000 } from './1790000011000-audit-log-client-meta.js';
import { EnsureAiSessionTables1790000012000 } from './1790000012000-ensure-ai-session-tables.js';

/**
 * 迁移清单：新增迁移必须在此登记（运行时与 CLI 共用同一份列表），
 * 顺序按 timestamp 升序。
 */
export const MIGRATIONS = [
  Baseline1780000000000,
  IndexOutbox1790000001000,
  DocumentImports1790000002000,
  DocumentImportDismiss1790000003000,
  DocumentExperience1790000004000,
  ChatMemoryMirror1790000005000,
  Observability1790000006000,
  LlmUsage1790000007000,
  ReviewScope1790000008000,
  SodStripAdminSeedReviewer1790000009000,
  SodStripAdminReviewPermission1790000010000,
  AuditLogClientMeta1790000011000,
  EnsureAiSessionTables1790000012000,
];
