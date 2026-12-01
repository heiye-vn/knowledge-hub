import { describe, expect, it, vi } from 'vitest';
import type { QueryRunner } from 'typeorm';
import { ReviewScope1790000008000 } from './1790000008000-review-scope.js';

describe('ReviewScope1790000008000（迁移 SQL 结构）', () => {
  it('up 建表并建立唯一索引与用户索引', async () => {
    const query = vi.fn(async (_sql: string) => undefined);
    const migration = new ReviewScope1790000008000();

    await migration.up({ query } as unknown as QueryRunner);
    const sql = query.mock.calls.map((call) => String(call[0])).join('\n');

    expect(sql).toContain('CREATE TABLE IF NOT EXISTS kh_review_scope');
    expect(sql).toContain('uq_kh_review_scope_user_target');
    expect(sql).toContain('idx_kh_review_scope_user');
    expect(sql).toContain('include_children BOOLEAN NOT NULL DEFAULT TRUE');
  });

  it('down 先删索引再删表', async () => {
    const query = vi.fn(async (_sql: string) => undefined);
    const migration = new ReviewScope1790000008000();

    await migration.down({ query } as unknown as QueryRunner);
    const sql = query.mock.calls.map((call) => String(call[0])).join('\n');

    expect(sql).toContain('DROP INDEX IF EXISTS idx_kh_review_scope_user');
    expect(sql).toContain('DROP INDEX IF EXISTS uq_kh_review_scope_user_target');
    expect(sql).toContain('DROP TABLE IF EXISTS kh_review_scope');
    expect(sql.indexOf('DROP INDEX')).toBeLessThan(sql.indexOf('DROP TABLE'));
  });
});

