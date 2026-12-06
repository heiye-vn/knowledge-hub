import { describe, expect, it, vi } from 'vitest';
import type { QueryRunner } from 'typeorm';
import { SodStripAdminSeedReviewer1790000009000 } from './1790000009000-sod-strip-admin-seed-reviewer.js';

describe('SodStripAdminSeedReviewer1790000009000（SoD 剥离默认 admin 审核员种子绑定）', () => {
  it('up 仅在 admin 未配置审核范围时移除遗留种子角色绑定', async () => {
    const query = vi.fn(async (_sql: string) => undefined);
    const migration = new SodStripAdminSeedReviewer1790000009000();

    await migration.up({ query } as unknown as QueryRunner);
    const sql = query.mock.calls.map((call) => String(call[0])).join('\n');

    expect(sql).toContain('DELETE FROM kh_user_role');
    expect(sql).toContain('3000000000000000002');
    expect(sql).toContain('NOT EXISTS');
    expect(sql).toContain('kh_review_scope');
  });

  it('down 幂等恢复默认种子绑定', async () => {
    const query = vi.fn(async (_sql: string) => undefined);
    const migration = new SodStripAdminSeedReviewer1790000009000();

    await migration.down({ query } as unknown as QueryRunner);
    const sql = query.mock.calls.map((call) => String(call[0])).join('\n');

    expect(sql).toContain('INSERT INTO kh_user_role');
    expect(sql).toContain('ON CONFLICT (id) DO NOTHING');
  });
});
