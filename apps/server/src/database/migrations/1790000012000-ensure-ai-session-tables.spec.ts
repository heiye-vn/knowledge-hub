import { describe, expect, it, vi } from 'vitest';
import type { QueryRunner } from 'typeorm';
import { EnsureAiSessionTables1790000012000 } from './1790000012000-ensure-ai-session-tables.js';

describe('EnsureAiSessionTables1790000012000（补建 AI 会话表迁移）', () => {
  it('up 幂等补建 kh_ai_session / kh_ai_message 与配套索引', async () => {
    const query = vi.fn(async (_sql: string) => undefined);
    const migration = new EnsureAiSessionTables1790000012000();

    await migration.up({ query } as unknown as QueryRunner);
    const sql = query.mock.calls.map((call) => String(call[0])).join('\n');

    expect(sql).toContain('CREATE TABLE IF NOT EXISTS kh_ai_session');
    expect(sql).toContain('idx_kh_ai_session_user_updated');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS kh_ai_message');
    expect(sql).toContain('REFERENCES kh_ai_session(id) ON DELETE CASCADE');
    expect(sql).toContain('idx_kh_ai_message_session_id');
    expect(sql.indexOf('kh_ai_session')).toBeLessThan(
      sql.indexOf('kh_ai_message'),
    );
  });

  it('down 为空操作，不删除基线表与用户会话数据', async () => {
    const query = vi.fn(async (_sql: string) => undefined);
    const migration = new EnsureAiSessionTables1790000012000();

    await migration.down();

    expect(query).not.toHaveBeenCalled();
  });
});
