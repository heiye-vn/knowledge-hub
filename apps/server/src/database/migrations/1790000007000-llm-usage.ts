import type { MigrationInterface, QueryRunner } from 'typeorm';

const SYSTEM_USAGE_PERMISSION_ID = '4000000000000000025';
const SYSTEM_PARENT_PERMISSION_ID = '4000000000000000005';

/**
 * 新增 LLM Token 用量流水表（kh_llm_usage）与用量统计权限码（system:usage）。
 *
 * 账单表不建外键——保留用户或会话删除后的历史消耗记录，
 * 便于后续成本核算与额度审计。
 */
export class LlmUsage1790000007000 implements MigrationInterface {
  name = 'LlmUsage1790000007000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE IF NOT EXISTS kh_llm_usage (
        id BIGINT PRIMARY KEY,
        user_id BIGINT,
        session_id BIGINT,
        purpose VARCHAR(32) NOT NULL,
        model VARCHAR(100) NOT NULL,
        prompt_tokens INT NOT NULL DEFAULT 0,
        completion_tokens INT NOT NULL DEFAULT 0,
        total_tokens INT NOT NULL DEFAULT 0,
        is_estimated BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_kh_llm_usage_user_created
        ON kh_llm_usage(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_kh_llm_usage_purpose_created
        ON kh_llm_usage(purpose, created_at DESC);
    `);

    await runner.query(`
      INSERT INTO kh_permission
        (id, parent_id, permission_name, permission_code, permission_type, sort)
      SELECT ${SYSTEM_USAGE_PERMISSION_ID}, ${SYSTEM_PARENT_PERMISSION_ID}, 'AI 用量统计', 'system:usage', 3, 5
      WHERE NOT EXISTS (
        SELECT 1 FROM kh_permission
        WHERE permission_code = 'system:usage' AND deleted = FALSE
      );
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DELETE FROM kh_role_permission
      WHERE permission_id = ${SYSTEM_USAGE_PERMISSION_ID};
      DELETE FROM kh_user_permission
      WHERE permission_id = ${SYSTEM_USAGE_PERMISSION_ID};
      DELETE FROM kh_permission
      WHERE permission_code = 'system:usage';

      DROP INDEX IF EXISTS idx_kh_llm_usage_purpose_created;
      DROP INDEX IF EXISTS idx_kh_llm_usage_user_created;
      DROP TABLE IF EXISTS kh_llm_usage;
    `);
  }
}

