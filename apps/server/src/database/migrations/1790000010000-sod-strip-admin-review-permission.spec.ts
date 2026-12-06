import { describe, expect, it, vi } from 'vitest';
import type { QueryRunner } from 'typeorm';
import { SodStripAdminReviewPermission1790000010000 } from './1790000010000-sod-strip-admin-review-permission.js';

describe('SodStripAdminReviewPermission1790000010000（SoD 剥离 ROLE_ADMIN 文档审核权限绑定）', () => {
  it('up 删除 ROLE_ADMIN 与 document:review 的角色权限关联', async () => {
    const query = vi.fn(async (_sql: string) => undefined);
    const migration = new SodStripAdminReviewPermission1790000010000();

    await migration.up({ query } as unknown as QueryRunner);
    const sql = query.mock.calls.map((call) => String(call[0])).join('\n');

    expect(sql).toContain('DELETE FROM kh_role_permission');
    expect(sql).toContain("role_code = 'ROLE_ADMIN'");
    expect(sql).toContain("permission_code = 'document:review'");
  });

  it('down 幂等恢复关联', async () => {
    const query = vi.fn(async (_sql: string) => undefined);
    const migration = new SodStripAdminReviewPermission1790000010000();

    await migration.down({ query } as unknown as QueryRunner);
    const sql = query.mock.calls.map((call) => String(call[0])).join('\n');

    expect(sql).toContain('INSERT INTO kh_role_permission');
    expect(sql).toContain('ON CONFLICT (id) DO NOTHING');
  });
});
