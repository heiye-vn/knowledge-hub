import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 补建 AI 会话表（kh_ai_session / kh_ai_message）。
 *
 * 【背景】早于 feat-v13（818b163）初始化的本地/存量库已包含 kh_document，
 * 引入迁移体系后 Baseline1780000000000 仅探测 public.kh_document 即跳过 DDL，
 * 导致该批存量库缺失 kh_ai_session 与 kh_ai_message 两张基线表。
 *
 * 【幂等】全部语句使用 IF NOT EXISTS，新库重复执行无副作用；
 * down() 不删表，避免回滚此修复迁移时误删基线表与用户历史会话。
 */
export class EnsureAiSessionTables1790000012000 implements MigrationInterface {
  name = 'EnsureAiSessionTables1790000012000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE IF NOT EXISTS kh_ai_session (
        id BIGINT PRIMARY KEY,
        user_id BIGINT NOT NULL,
        title VARCHAR(80) NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_kh_ai_session_user_updated
        ON kh_ai_session(user_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS kh_ai_message (
        id BIGINT PRIMARY KEY,
        session_id BIGINT NOT NULL REFERENCES kh_ai_session(id) ON DELETE CASCADE,
        role VARCHAR(16) NOT NULL,
        content TEXT NOT NULL,
        sources JSONB,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_kh_ai_message_session_id
        ON kh_ai_message(session_id, created_at);

      COMMENT ON TABLE kh_ai_session IS 'AI 对话会话（updated_at 随最新一轮问答推进，列表按其倒序展示）';
      COMMENT ON COLUMN kh_ai_session.user_id IS '所属用户（→ kh_user.id）';
      COMMENT ON TABLE kh_ai_message IS 'AI 会话消息';
      COMMENT ON COLUMN kh_ai_message.sources IS 'assistant 消息的引用溯源（JSONB 数组，无引用为 NULL）';
    `);
  }

  async down(): Promise<void> {
    // kh_ai_session / kh_ai_message 属于基线表，回滚修复迁移不得删表，避免误删历史会话。
  }
}
