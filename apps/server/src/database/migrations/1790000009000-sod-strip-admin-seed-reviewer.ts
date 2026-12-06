import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 权限职责分离（SoD）数据迁移：
 * 剥离早期种子快照（01-init.sql，已冻结）为默认 admin 账号预绑定的 ROLE_REVIEWER 角色行
 * （id=3000000000000000002），仅在 admin 未显式配置审核范围时清理，
 * 避免影响已显式配置兼任审核范围的环境。
 */
export class SodStripAdminSeedReviewer1790000009000 implements MigrationInterface {
  name = 'SodStripAdminSeedReviewer1790000009000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DELETE FROM kh_user_role
      WHERE id = 3000000000000000002
        AND user_id = 1000000000000000001
        AND role_id = 2000000000000000002
        AND NOT EXISTS (
          SELECT 1 FROM kh_review_scope WHERE user_id = 1000000000000000001
        );
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      INSERT INTO kh_user_role (id, user_id, role_id)
      SELECT 3000000000000000002, 1000000000000000001, 2000000000000000002
      WHERE EXISTS (SELECT 1 FROM kh_user WHERE id = 1000000000000000001)
        AND EXISTS (SELECT 1 FROM kh_role WHERE id = 2000000000000000002)
      ON CONFLICT (id) DO NOTHING;
    `);
  }
}
