import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 审计日志补充客户端环境字段：ip 与 user_agent。
 * 历史记录允许为空，新写入由全局请求上下文中间件自动采集。
 */
export class AuditLogClientMeta1790000011000 implements MigrationInterface {
  name = 'AuditLogClientMeta1790000011000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE kh_audit_log
        ADD COLUMN IF NOT EXISTS ip VARCHAR(64),
        ADD COLUMN IF NOT EXISTS user_agent VARCHAR(500);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE kh_audit_log
        DROP COLUMN IF EXISTS user_agent,
        DROP COLUMN IF EXISTS ip;
    `);
  }
}
