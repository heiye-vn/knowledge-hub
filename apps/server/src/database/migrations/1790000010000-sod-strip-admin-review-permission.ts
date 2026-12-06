import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 权限职责分离（SoD）数据迁移：
 * 移除 kh_role_permission 中为 ROLE_ADMIN 绑定的 document:review（文档审核）权限行，
 * 确保角色权限管理界面与运行时权限判定完全一致。
 */
export class SodStripAdminReviewPermission1790000010000
  implements MigrationInterface
{
  name = 'SodStripAdminReviewPermission1790000010000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DELETE FROM kh_role_permission rp
      USING kh_role r, kh_permission p
      WHERE rp.role_id = r.id
        AND rp.permission_id = p.id
        AND r.role_code = 'ROLE_ADMIN'
        AND p.permission_code = 'document:review';
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      INSERT INTO kh_role_permission (id, role_id, permission_id)
      SELECT 4100000000000000099, r.id, p.id
      FROM kh_role r, kh_permission p
      WHERE r.role_code = 'ROLE_ADMIN'
        AND p.permission_code = 'document:review'
        AND NOT EXISTS (
          SELECT 1 FROM kh_role_permission rp
          WHERE rp.role_id = r.id AND rp.permission_id = p.id
        )
      ON CONFLICT (id) DO NOTHING;
    `);
  }
}
