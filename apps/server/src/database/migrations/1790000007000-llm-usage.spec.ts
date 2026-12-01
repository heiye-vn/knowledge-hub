import { describe, expect, it, vi } from 'vitest';
import type { QueryRunner } from 'typeorm';
import { LlmUsage1790000007000 } from './1790000007000-llm-usage.js';

describe('LlmUsage1790000007000（迁移 SQL 结构）', () => {
  it('up 建表、建立双索引并幂等插入 system:usage 权限码', async () => {
    const query = vi.fn(async (_sql: string) => undefined);
    const migration = new LlmUsage1790000007000();

    await migration.up({ query } as unknown as QueryRunner);
    const sql = query.mock.calls.map((call) => String(call[0])).join('\n');

    expect(sql).toContain('CREATE TABLE IF NOT EXISTS kh_llm_usage');
    expect(sql).toContain('idx_kh_llm_usage_user_created');
    expect(sql).toContain('idx_kh_llm_usage_purpose_created');
    expect(sql).toContain("permission_code = 'system:usage'");
    expect(sql).toContain('WHERE NOT EXISTS');
  });

  it('down 清理权限关联并删除索引与表', async () => {
    const query = vi.fn(async (_sql: string) => undefined);
    const migration = new LlmUsage1790000007000();

    await migration.down({ query } as unknown as QueryRunner);
    const sql = query.mock.calls.map((call) => String(call[0])).join('\n');

    expect(sql).toContain('DELETE FROM kh_role_permission');
    expect(sql).toContain('DELETE FROM kh_permission');
    expect(sql).toContain('DROP INDEX IF EXISTS idx_kh_llm_usage_user_created');
    expect(sql).toContain('DROP TABLE IF EXISTS kh_llm_usage');
    expect(sql.indexOf('DROP INDEX')).toBeLessThan(sql.indexOf('DROP TABLE'));
  });
});

