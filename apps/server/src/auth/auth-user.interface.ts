/** JWT 校验后注入到 Controller 的当前用户（不含密码等敏感字段） */
export interface AuthUser {
  userId: string;
  username: string;
  realName?: string | null;
  email?: string | null;
  avatar?: string | null;
  /** 角色编码列表（ROLE_ADMIN / ROLE_REVIEWER / ROLE_USER） */
  roles: string[];
  /**
   * 权限码集合（直接赋权 ∪ 角色间接权限；管理员额外并入常量）。
   * 由 buildAuthUser 每请求重算，管理端改权限即时生效。
   */
  permissions: string[];
  /** 所在团队 ID 列表（含普通成员与担任负责人的团队），用于文档可见性控制 */
  teamIds: string[];
  /** 仅 ROLE_REVIEWER 预加载：负责审核的团队 ID（已展开子级） */
  reviewTeamIds?: string[];
  /** 仅 ROLE_REVIEWER 预加载：负责审核的分类 ID（已展开子级） */
  reviewCategoryIds?: string[];
}

