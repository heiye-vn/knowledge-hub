import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 新增审核范围表（kh_review_scope）：
 * 按团队（scope_type=1）或分类（scope_type=2）限定 ROLE_REVIEWER 的审核负责范围。
 */
export class ReviewScope1790000008000 implements MigrationInterface {
  name = 'ReviewScope1790000008000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE IF NOT EXISTS kh_review_scope (
        id BIGINT PRIMARY KEY,
        user_id BIGINT NOT NULL,
        scope_type SMALLINT NOT NULL,
        scope_id BIGINT NOT NULL,
        include_children BOOLEAN NOT NULL DEFAULT TRUE,
        create_by BIGINT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_kh_review_scope_user_target
        ON kh_review_scope(user_id, scope_type, scope_id);
      CREATE INDEX IF NOT EXISTS idx_kh_review_scope_user
        ON kh_review_scope(user_id);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP INDEX IF EXISTS idx_kh_review_scope_user;
      DROP INDEX IF EXISTS uq_kh_review_scope_user_target;
      DROP TABLE IF EXISTS kh_review_scope;
    `);
  }
}

