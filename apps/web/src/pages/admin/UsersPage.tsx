import { useEffect, useMemo, useState } from 'react'
import {
  Alert,
  Button,
  Drawer,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  TreeSelect,
  message,
} from 'antd'
import {
  categoryApi,
  permissionApi,
  roleApi,
  teamApi,
  userApi,
} from '../../api'
import { ApiError } from '../../api/client'
import { useAuth } from '../../auth'
import CopyableCell from '../../components/CopyableCell'
import type {
  CategoryNode,
  PermissionNode,
  RoleItem,
  TeamTreeNode,
  UserVO,
} from '../../types'
import { formatTime } from '../../utils'

interface PermSelectNode {
  title: string
  value: string
  key: string
  children?: PermSelectNode[]
}

interface TreeSelectLabeledValue {
  value: string
  label?: React.ReactNode
}

function toTreeSelect(nodes: PermissionNode[]): PermSelectNode[] {
  return nodes.map((n) => ({
    title: `${n.permissionName} (${n.permissionCode})`,
    value: n.id,
    key: n.id,
    children: n.children?.length ? toTreeSelect(n.children) : undefined,
  }))
}

function buildPermNameMap(
  nodes: PermissionNode[],
  map = new Map<string, string>(),
): Map<string, string> {
  for (const n of nodes) {
    map.set(n.id, `${n.permissionName} (${n.permissionCode})`)
    if (n.children?.length) buildPermNameMap(n.children, map)
  }
  return map
}

function toTeamTreeSelect(nodes: TeamTreeNode[]): PermSelectNode[] {
  return nodes.map((n) => ({
    title: n.teamName,
    value: n.id,
    key: n.id,
    children: n.children?.length ? toTeamTreeSelect(n.children) : undefined,
  }))
}

function toCategoryTreeSelect(nodes: CategoryNode[]): PermSelectNode[] {
  return nodes.map((n) => ({
    title: n.name,
    value: n.id,
    key: n.id,
    children: n.children?.length ? toCategoryTreeSelect(n.children) : undefined,
  }))
}

function normalizeTreeSelectIds(
  values: Array<string | TreeSelectLabeledValue>,
): string[] {
  return values
    .map((v) => (typeof v === 'string' ? v : v.value))
    .filter((id): id is string => Boolean(id))
}

export default function UsersPage() {
  const currentUser = useAuth()
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [items, setItems] = useState<UserVO[]>([])
  const [roles, setRoles] = useState<RoleItem[]>([])
  const [permTree, setPermTree] = useState<PermissionNode[]>([])
  const [teamTree, setTeamTree] = useState<TeamTreeNode[]>([])
  const [categoryTree, setCategoryTree] = useState<CategoryNode[]>([])
  const [loading, setLoading] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [editingUser, setEditingUser] = useState<UserVO | null>(null)
  const [saving, setSaving] = useState(false)

  // 角色分配
  const [roleUser, setRoleUser] = useState<UserVO | null>(null)
  const [roleCodes, setRoleCodes] = useState<string[]>([])

  // 重置密码
  const [pwdUser, setPwdUser] = useState<UserVO | null>(null)
  const [newPassword, setNewPassword] = useState('')

  // 用户直接赋权（主项目扩展特性：编辑直接绑定的 permissionIds，同时展示最终生效的 permissionCodes）
  const [permUser, setPermUser] = useState<UserVO | null>(null)
  const [userDirectPermValues, setUserDirectPermValues] = useState<
    Array<string | TreeSelectLabeledValue>
  >([])
  const [userEffectivePermCodes, setUserEffectivePermCodes] = useState<string[]>(
    [],
  )

  // 审核范围配置（按团队 / 分类）
  const [scopeUser, setScopeUser] = useState<UserVO | null>(null)
  const [scopeLoading, setScopeLoading] = useState(false)
  const [scopeSaving, setScopeSaving] = useState(false)
  const [scopeTeamValues, setScopeTeamValues] = useState<
    Array<string | TreeSelectLabeledValue>
  >([])
  const [scopeCatValues, setScopeCatValues] = useState<
    Array<string | TreeSelectLabeledValue>
  >([])
  const [includeTeamChildren, setIncludeTeamChildren] = useState(true)
  const [includeCatChildren, setIncludeCatChildren] = useState(true)

  const [createForm] = Form.useForm()
  const [editForm] = Form.useForm()

  const roleNameMap = useMemo(
    () => new Map(roles.map((r) => [r.roleCode, r.roleName])),
    [roles],
  )

  async function load(nextPage = page) {
    setLoading(true)
    try {
      const res = await userApi.page({
        page: nextPage,
        pageSize: 10,
        keyword: keyword.trim() || undefined,
      })
      setItems(res.items)
      setTotal(res.total)
      setPage(nextPage)
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(1)
    roleApi.list().then(setRoles).catch(() => undefined)
    permissionApi.tree().then(setPermTree).catch(() => undefined)
    teamApi.tree().then(setTeamTree).catch(() => undefined)
    categoryApi.tree().then(setCategoryTree).catch(() => undefined)
  }, [])

  function openEdit(row: UserVO) {
    setEditingUser(row)
    editForm.setFieldsValue({
      username: row.username,
      realName: row.realName ?? '',
      email: row.email ?? '',
      enabled: row.status === 1,
    })
  }

  async function openReviewScopes(row: UserVO) {
    setScopeUser(row)
    setScopeLoading(true)
    try {
      const res = await userApi.getReviewScopes(row.id)
      const teamRules = res.items.filter((i) => i.scopeType === 1)
      const catRules = res.items.filter((i) => i.scopeType === 2)
      setScopeTeamValues(
        teamRules.map((i) => ({
          value: i.scopeId,
          label: i.scopeName || i.scopeId,
        })),
      )
      setScopeCatValues(
        catRules.map((i) => ({
          value: i.scopeId,
          label: i.scopeName || i.scopeId,
        })),
      )
      setIncludeTeamChildren(
        teamRules.length ? teamRules.some((i) => i.includeChildren) : true,
      )
      setIncludeCatChildren(
        catRules.length ? catRules.some((i) => i.includeChildren) : true,
      )
    } catch (error) {
      message.error(
        error instanceof ApiError ? error.message : '读取审核范围失败',
      )
      setScopeTeamValues([])
      setScopeCatValues([])
      setIncludeTeamChildren(true)
      setIncludeCatChildren(true)
    } finally {
      setScopeLoading(false)
    }
  }

  async function saveReviewScopes() {
    if (!scopeUser) return
    setScopeSaving(true)
    try {
      const teamIds = normalizeTreeSelectIds(scopeTeamValues)
      const catIds = normalizeTreeSelectIds(scopeCatValues)
      await userApi.updateReviewScopes(scopeUser.id, [
        ...teamIds.map((scopeId) => ({
          scopeType: 1 as const,
          scopeId,
          includeChildren: includeTeamChildren,
        })),
        ...catIds.map((scopeId) => ({
          scopeType: 2 as const,
          scopeId,
          includeChildren: includeCatChildren,
        })),
      ])
      message.success('审核范围配置已更新')
      setScopeUser(null)
    } catch (error) {
      message.error(
        error instanceof ApiError ? error.message : '保存审核范围失败',
      )
    } finally {
      setScopeSaving(false)
    }
  }

  async function toggleStatus(row: UserVO) {
    const nextStatus = row.status === 1 ? 0 : 1
    try {
      await userApi.update(row.id, { status: nextStatus })
      message.success(nextStatus === 1 ? '已启用账号' : '已禁用账号')
      void load(page)
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : '更新状态失败')
    }
  }

  async function handleDelete(row: UserVO) {
    try {
      await userApi.remove(row.id)
      message.success('用户已删除')
      const nextPage = items.length === 1 && page > 1 ? page - 1 : page
      void load(nextPage)
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : '删除失败')
    }
  }

  return (
    <div className="kh-page">
      <Space style={{ marginBottom: 16 }}>
        <Input
          placeholder="用户名 / 姓名 / 邮箱"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onPressEnter={(e) => {
            if (e.nativeEvent.isComposing) return
            void load(1)
          }}
        />
        <Button onClick={() => void load(1)}>查询</Button>
        <Button
          type="primary"
          onClick={() => {
            createForm.resetFields()
            setCreateOpen(true)
          }}
        >
          新建用户
        </Button>
      </Space>
      <Table
        className="kh-admin-table"
        tableLayout="fixed"
        rowKey="id"
        loading={loading}
        dataSource={items}
        pagination={{
          current: page,
          pageSize: 10,
          total,
          onChange: (p) => void load(p),
        }}
        columns={[
          {
            title: '用户名',
            dataIndex: 'username',
            width: 122,
            render: (v?: string | null) => (
              <CopyableCell value={v} copyLabel="用户名" />
            ),
          },
          {
            title: '姓名',
            dataIndex: 'realName',
            width: 92,
            ellipsis: true,
            render: (v?: string | null) => v || '-',
          },
          {
            title: '邮箱',
            dataIndex: 'email',
            render: (v?: string | null) => (
              <CopyableCell value={v} copyLabel="邮箱" />
            ),
          },
          {
            title: '角色',
            dataIndex: 'roleCodes',
            width: 150,
            render: (codes: string[]) =>
              codes?.length ? (
                <Space size={[4, 4]} wrap>
                  {codes.map((c) => {
                    const label = roleNameMap.get(c) || c
                    return (
                      <Tooltip key={c} title={label !== c ? c : undefined}>
                        <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                          {label}
                        </Tag>
                      </Tooltip>
                    )
                  })}
                </Space>
              ) : (
                '-'
              ),
          },
          {
            title: '状态',
            dataIndex: 'status',
            width: 68,
            render: (s: number) => (
              <Tag
                color={s === 1 ? 'success' : 'default'}
                style={{ marginInlineEnd: 0 }}
              >
                {s === 1 ? '启用' : '禁用'}
              </Tag>
            ),
          },
          {
            title: '最近登录',
            dataIndex: 'lastLoginAt',
            width: 138,
            render: formatTime,
          },
          {
            title: '操作',
            width: 384,
            render: (_: unknown, row: UserVO) => {
              const isSelf = row.id === currentUser?.userId
              const isReviewer = row.roleCodes?.includes('ROLE_REVIEWER')
              return (
                <Space size={[8, 4]} wrap className="kh-table-actions">
                  <button
                    type="button"
                    className="kh-link-btn"
                    onClick={() => openEdit(row)}
                  >
                    编辑
                  </button>
                  {isSelf ? (
                    <Tooltip title="不能禁用当前登录账号">
                      <span style={{ color: '#bfbfbf', cursor: 'not-allowed' }}>
                        禁用
                      </span>
                    </Tooltip>
                  ) : (
                    <Popconfirm
                      title={
                        row.status === 1
                          ? `确定禁用账号「${row.username}」？`
                          : `确定启用账号「${row.username}」？`
                      }
                      okText="确定"
                      cancelText="取消"
                      onConfirm={() => void toggleStatus(row)}
                    >
                      <button type="button" className="kh-link-btn">
                        {row.status === 1 ? '禁用' : '启用'}
                      </button>
                    </Popconfirm>
                  )}
                  <button
                    type="button"
                    className="kh-link-btn"
                    onClick={() => {
                      setPwdUser(row)
                      setNewPassword('')
                    }}
                  >
                    重置密码
                  </button>
                  <button
                    type="button"
                    className="kh-link-btn"
                    onClick={() => {
                      setRoleUser(row)
                      setRoleCodes(row.roleCodes || [])
                    }}
                  >
                    分配角色
                  </button>
                  {isReviewer && (
                    <button
                      type="button"
                      className="kh-link-btn"
                      onClick={() => void openReviewScopes(row)}
                    >
                      审核范围
                    </button>
                  )}
                  <button
                    type="button"
                    className="kh-link-btn"
                    onClick={async () => {
                      setPermUser(row)
                      try {
                        const res = await userApi.getPermissions(row.id)
                        const permNameMap = buildPermNameMap(permTree)
                        setUserEffectivePermCodes(res.permissionCodes || [])
                        setUserDirectPermValues(
                          (res.directPermissionIds || []).map((id) => ({
                            value: id,
                            label: permNameMap.get(id) || id,
                          })),
                        )
                      } catch {
                        setUserEffectivePermCodes([])
                        setUserDirectPermValues([])
                      }
                    }}
                  >
                    直接授权
                  </button>
                  {isSelf ? (
                    <Tooltip title="不能删除当前登录账号">
                      <span style={{ color: '#bfbfbf', cursor: 'not-allowed' }}>
                        删除
                      </span>
                    </Tooltip>
                  ) : (
                    <Popconfirm
                      title={`确定删除用户「${row.username}」？`}
                      description="采用软删除，其历史创建的文档记录仍会保留。"
                      okText="删除"
                      okType="danger"
                      cancelText="取消"
                      onConfirm={() => void handleDelete(row)}
                    >
                      <button
                        type="button"
                        className="kh-link-btn kh-link-btn--danger"
                      >
                        删除
                      </button>
                    </Popconfirm>
                  )}
                </Space>
              )
            },
          },
        ]}
      />

      {/* 新建用户弹窗 */}
      <Modal
        title="新建用户"
        open={createOpen}
        confirmLoading={saving}
        onCancel={() => setCreateOpen(false)}
        onOk={() => createForm.submit()}
      >
        <Form
          form={createForm}
          layout="vertical"
          onFinish={async (values: {
            username: string
            password: string
            realName?: string
            email?: string
            roleCodes?: string[]
          }) => {
            setSaving(true)
            try {
              await userApi.create({
                ...values,
                username: values.username.trim(),
                realName: values.realName?.trim() || undefined,
                email: values.email?.trim() || undefined,
              })
              message.success('用户已创建')
              setCreateOpen(false)
              void load(1)
            } catch (error) {
              message.error(
                error instanceof ApiError ? error.message : '创建失败',
              )
            } finally {
              setSaving(false)
            }
          }}
        >
          <Form.Item
            name="username"
            label="用户名"
            rules={[{ required: true, message: '请输入用户名' }]}
          >
            <Input
              placeholder="用户名"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </Form.Item>
          <Form.Item
            name="password"
            label="密码"
            rules={[{ required: true, min: 6, message: '密码至少 6 位' }]}
          >
            <Input.Password placeholder="初始密码" autoComplete="new-password" />
          </Form.Item>
          <Form.Item name="realName" label="姓名">
            <Input placeholder="真实姓名" autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="email"
            label="邮箱"
            rules={[{ type: 'email', message: '请输入正确的邮箱格式' }]}
          >
            <Input type="email" placeholder="电子邮箱" autoComplete="off" />
          </Form.Item>
          <Form.Item name="roleCodes" label="角色">
            <Select
              mode="multiple"
              placeholder="选择角色"
              options={roles.map((r) => ({
                value: r.roleCode,
                label: `${r.roleName} (${r.roleCode})`,
              }))}
            />
          </Form.Item>
        </Form>
      </Modal>

      {/* 编辑用户弹窗 */}
      <Modal
        title={editingUser ? `编辑用户 - ${editingUser.username}` : '编辑用户'}
        open={Boolean(editingUser)}
        confirmLoading={saving}
        onCancel={() => setEditingUser(null)}
        onOk={() => editForm.submit()}
      >
        <Form
          form={editForm}
          layout="vertical"
          onFinish={async (values: {
            username: string
            realName?: string
            email?: string
            enabled: boolean
          }) => {
            if (!editingUser) return
            setSaving(true)
            try {
              const body: Record<string, unknown> = {
                username: values.username.trim(),
                realName: values.realName?.trim() ?? '',
                status: values.enabled ? 1 : 0,
              }
              const email = values.email?.trim()
              if (email) body.email = email
              await userApi.update(editingUser.id, body)
              message.success('用户信息已更新')
              setEditingUser(null)
              void load(page)
            } catch (error) {
              message.error(
                error instanceof ApiError ? error.message : '更新失败',
              )
            } finally {
              setSaving(false)
            }
          }}
        >
          <Form.Item
            name="username"
            label="用户名"
            rules={[{ required: true, message: '请输入用户名' }]}
          >
            <Input placeholder="用户名" />
          </Form.Item>
          <Form.Item name="realName" label="姓名">
            <Input placeholder="真实姓名" />
          </Form.Item>
          <Form.Item
            name="email"
            label="邮箱"
            rules={[{ type: 'email', message: '请输入正确的邮箱格式' }]}
          >
            <Input placeholder="电子邮箱" />
          </Form.Item>
          <Form.Item
            name="enabled"
            label="账号状态"
            valuePropName="checked"
            extra={
              editingUser?.id === currentUser?.userId
                ? '当前登录账号不允许禁用'
                : '禁用后该用户将无法登录系统'
            }
          >
            <Switch
              checkedChildren="启用"
              unCheckedChildren="禁用"
              disabled={editingUser?.id === currentUser?.userId}
            />
          </Form.Item>
        </Form>
      </Modal>

      {/* 重置密码弹窗 */}
      <Modal
        title={pwdUser ? `重置 ${pwdUser.username} 的密码` : '重置密码'}
        open={Boolean(pwdUser)}
        onCancel={() => setPwdUser(null)}
        onOk={async () => {
          if (!pwdUser) return
          if (newPassword.length < 6) {
            message.error('密码至少 6 位')
            return
          }
          try {
            await userApi.resetPassword(pwdUser.id, newPassword)
            message.success('密码已重置')
            setPwdUser(null)
          } catch (error) {
            message.error(
              error instanceof ApiError ? error.message : '重置失败',
            )
          }
        }}
      >
        <Input.Password
          placeholder="新密码至少 6 位"
          autoComplete="new-password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
        />
      </Modal>

      {/* 分配角色弹窗 */}
      <Modal
        title={`分配角色 - ${roleUser?.username}`}
        open={Boolean(roleUser)}
        onCancel={() => setRoleUser(null)}
        onOk={async () => {
          if (!roleUser) return
          if (!roleCodes.length) {
            message.error('至少选择一个角色')
            return
          }
          try {
            await userApi.assignRoles(roleUser.id, roleCodes)
            message.success('角色分配已更新')
            setRoleUser(null)
            void load()
          } catch (error) {
            message.error(
              error instanceof ApiError ? error.message : '更新失败',
            )
          }
        }}
      >
        <Select
          mode="multiple"
          style={{ width: '100%' }}
          value={roleCodes}
          onChange={setRoleCodes}
          options={roles.map((r) => ({
            value: r.roleCode,
            label: `${r.roleName} (${r.roleCode})`,
          }))}
        />
      </Modal>

      {/* 用户直接赋权弹窗（主项目独有功能） */}
      <Modal
        title={`用户直接赋权 - ${permUser?.username}`}
        width={560}
        open={Boolean(permUser)}
        onCancel={() => setPermUser(null)}
        onOk={async () => {
          if (!permUser) return
          try {
            const ids = normalizeTreeSelectIds(userDirectPermValues)
            await userApi.assignPermissions(permUser.id, ids)
            message.success('用户独立权限已更新')
            setPermUser(null)
          } catch (error) {
            message.error(
              error instanceof ApiError ? error.message : '赋权失败',
            )
          }
        }}
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          title="此处仅管理独立追加给该用户的直接权限（不改动角色本身权限）；文档审核遵循职责分离，需通过分配 ROLE_REVIEWER 角色并配置审核范围生效。"
        />
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 12, color: '#595959', marginBottom: 6 }}>
            当前生效权限（角色继承 + 直接赋权）：
          </div>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 4,
              maxHeight: 96,
              overflowY: 'auto',
              padding: 8,
              background: '#fafafa',
              borderRadius: 6,
              border: '1px solid #f0f0f0',
            }}
          >
            {userEffectivePermCodes.length ? (
              userEffectivePermCodes.map((code) => (
                <Tag
                  key={code}
                  color={code === '*' ? 'gold' : 'default'}
                  style={{ marginInlineEnd: 0 }}
                >
                  {code === '*' ? '系统运维通配 (*)' : code}
                </Tag>
              ))
            ) : (
              <span style={{ color: '#bfbfbf', fontSize: 12 }}>暂无生效权限</span>
            )}
          </div>
        </div>
        <div style={{ fontSize: 12, color: '#595959', marginBottom: 6 }}>
          独立直接赋权（父子权限互相独立）：
        </div>
        <TreeSelect
          treeData={toTreeSelect(permTree)}
          value={userDirectPermValues}
          onChange={setUserDirectPermValues}
          treeCheckable
          treeCheckStrictly
          treeDefaultExpandAll
          allowClear
          placeholder="未配置独立直接权限（可按需勾选追加）"
          style={{ width: '100%' }}
          maxTagCount={6}
        />
      </Modal>

      {/* 审核范围配置抽屉 */}
      <Drawer
        title={
          scopeUser
            ? `审核范围配置 - ${scopeUser.realName || scopeUser.username}`
            : '审核范围配置'
        }
        size={480}
        open={Boolean(scopeUser)}
        onClose={() => setScopeUser(null)}
        footer={
          <Space style={{ float: 'right' }}>
            <Button onClick={() => setScopeUser(null)}>取消</Button>
            <Button
              type="primary"
              loading={scopeSaving}
              disabled={scopeLoading}
              onClick={() => void saveReviewScopes()}
            >
              保存配置
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          <Alert
            type="info"
            showIcon
            title="负责范围说明"
            description="审核员可审核命中「负责团队」或「负责分类」的待审文档（满足其一即可）；未配置任何范围时其审核队列为空；所有角色均禁止审核自己提交的文档。"
          />

          <div>
            <Space
              style={{
                width: '100%',
                justifyContent: 'space-between',
                marginBottom: 8,
              }}
            >
              <span style={{ fontWeight: 500 }}>负责团队</span>
              <Space size={8}>
                <span style={{ color: '#595959', fontSize: 12 }}>
                  包含子团队
                </span>
                <Switch
                  size="small"
                  checked={includeTeamChildren}
                  onChange={setIncludeTeamChildren}
                  disabled={scopeLoading}
                />
              </Space>
            </Space>
            <TreeSelect
              treeData={toTeamTreeSelect(teamTree)}
              value={scopeTeamValues}
              onChange={setScopeTeamValues}
              treeCheckable
              treeCheckStrictly
              treeDefaultExpandAll
              allowClear
              disabled={scopeLoading}
              placeholder="选择该审核员负责审核的团队"
              style={{ width: '100%' }}
            />
          </div>

          <div>
            <Space
              style={{
                width: '100%',
                justifyContent: 'space-between',
                marginBottom: 8,
              }}
            >
              <span style={{ fontWeight: 500 }}>负责分类</span>
              <Space size={8}>
                <span style={{ color: '#595959', fontSize: 12 }}>
                  包含子分类
                </span>
                <Switch
                  size="small"
                  checked={includeCatChildren}
                  onChange={setIncludeCatChildren}
                  disabled={scopeLoading}
                />
              </Space>
            </Space>
            <TreeSelect
              treeData={toCategoryTreeSelect(categoryTree)}
              value={scopeCatValues}
              onChange={setScopeCatValues}
              treeCheckable
              treeCheckStrictly
              treeDefaultExpandAll
              allowClear
              disabled={scopeLoading}
              placeholder="选择该审核员负责审核的文档分类"
              style={{ width: '100%' }}
            />
          </div>
        </Space>
      </Drawer>
    </div>
  )
}
