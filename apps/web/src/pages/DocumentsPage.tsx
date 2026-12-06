import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  LockOutlined,
  RollbackOutlined,
  SafetyCertificateOutlined,
  SwapOutlined,
} from '@ant-design/icons'
import {
  Alert,
  Button,
  Checkbox,
  Dropdown,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd'
import type { MenuProps } from 'antd'
import { categoryApi, documentApi, teamApi, userApi } from '../api'
import { ApiError } from '../api/client'
import type { DocumentItem, UserVO } from '../types'
import { useAuth } from '../auth'
import {
  DOC_STATUS,
  DOC_STATUS_LIST,
  can,
  canEditDocumentContent,
  canManageDocumentLifecycle,
  flattenCategories,
  flattenTeams,
  formatTime,
  getVisibilityMeta,
  isAdmin,
} from '../utils'
import { FileTypeIcon, fileTypeLabel } from '../components/FileTypeIcon'
import { KhIcon } from '../components/icons'
import {
  DocumentImportBar,
  DocumentImportsSidebar,
  useImportJobs,
} from '../components/DocumentImports'
import { CreateDocumentModal } from '../components/CreateDocumentModal'
import { UploadDocumentModal } from '../components/UploadDocumentModal'
import { DocumentStatusGuide } from '../components/DocumentStatusGuide'

type FilterOverrides = {
  title?: string
  status?: number
  categoryId?: string
  teamId?: string
  mineOnly?: boolean
  adminView?: boolean
}

function DocumentsWorkspace() {
  const user = useAuth()
  const admin = isAdmin(user)
  const [title, setTitle] = useState('')
  const [status, setStatus] = useState<number | undefined>()
  const [categoryId, setCategoryId] = useState<string>()
  const [teamId, setTeamId] = useState<string>()
  const [categories, setCategories] = useState<{ value: string; label: string }[]>([])
  const [teams, setTeams] = useState<{ value: string; label: string }[]>([])
  const [mineOnly, setMineOnly] = useState(false)
  const [adminView, setAdminView] = useState(false)
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [items, setItems] = useState<DocumentItem[]>([])
  const [loading, setLoading] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [uploadOpen, setUploadOpen] = useState(false)

  // 管理员离职交接：转移文档归属弹窗状态
  const [transferDoc, setTransferDoc] = useState<DocumentItem | null>(null)
  const [transferUsers, setTransferUsers] = useState<UserVO[]>([])
  const [transferUsersLoading, setTransferUsersLoading] = useState(false)
  const [transferTargetId, setTransferTargetId] = useState<string>()
  const [transferReason, setTransferReason] = useState('')
  const [transferSubmitting, setTransferSubmitting] = useState(false)

  const pageSize = 10
  const canCreate = can(user, 'document:create')

  const load = useCallback(
    async (nextPage: number, overrides: FilterOverrides = {}) => {
      const nextTitle = 'title' in overrides ? (overrides.title ?? '') : title
      const nextStatus = 'status' in overrides ? overrides.status : status
      const nextCategoryId =
        'categoryId' in overrides ? overrides.categoryId : categoryId
      const nextTeamId = 'teamId' in overrides ? overrides.teamId : teamId
      const nextMineOnly =
        'mineOnly' in overrides ? Boolean(overrides.mineOnly) : mineOnly
      const nextAdminView =
        'adminView' in overrides ? Boolean(overrides.adminView) : adminView

      setLoading(true)
      try {
        const res = await documentApi.list({
          page: nextPage,
          pageSize,
          title: nextTitle.trim() || undefined,
          status: nextStatus,
          categoryId: nextCategoryId,
          teamId: nextTeamId,
          authorId: nextMineOnly ? user?.userId : undefined,
          adminView: admin && nextAdminView ? true : undefined,
        })
        setItems(res.items)
        setTotal(res.total)
        setPage(nextPage)
      } catch (error) {
        message.error(error instanceof ApiError ? error.message : '加载失败')
      } finally {
        setLoading(false)
      }
    },
    [title, status, categoryId, teamId, mineOnly, adminView, admin, user?.userId],
  )

  const loadTeamOptions = useCallback(
    (useAllTeams: boolean) => {
      const teamReq =
        admin && useAllTeams
          ? teamApi
              .tree()
              .then((tree) =>
                flattenTeams(tree).map((t) => ({ value: t.id, label: t.name })),
              )
          : teamApi
              .mine()
              .then((rows) =>
                rows.map((t) => ({ value: t.id, label: t.teamName })),
              )
      teamReq.then(setTeams).catch(() => setTeams([]))
    },
    [admin],
  )

  // 有后台导入任务完成时自动刷新第 1 页文档列表
  const handleImportCompleted = useCallback(() => {
    void load(1)
  }, [load])

  const importJobs = useImportJobs(canCreate, handleImportCompleted)

  useEffect(() => {
    categoryApi
      .tree()
      .then((tree) =>
        setCategories(
          flattenCategories(tree).map((item) => ({
            value: item.id,
            label: item.label,
          })),
        ),
      )
      .catch(() => setCategories([]))
    loadTeamOptions(false)
    void load(1)
    // 仅在首次挂载时拉取分类、团队与默认列表；后续查询由筛选变更或用户点击触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleToggleAdminView = (checked: boolean) => {
    setAdminView(checked)
    setTeamId(undefined)
    if (checked && mineOnly) {
      setMineOnly(false)
    }
    loadTeamOptions(checked)
    void load(1, {
      adminView: checked,
      teamId: undefined,
      mineOnly: checked ? false : mineOnly,
    })
  }

  const handleDeleteRow = async (docId: string) => {
    try {
      await documentApi.remove(docId)
      message.success('已删除')
      const nextPage = items.length === 1 && page > 1 ? page - 1 : page
      void load(nextPage)
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : '删除失败')
    }
  }

  const handleSaveDraftRow = async (docId: string) => {
    try {
      await documentApi.saveDraft(docId)
      message.success('已下架为草稿')
      void load(page)
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : '操作失败')
    }
  }

  const handleArchiveRow = async (docId: string) => {
    try {
      await documentApi.archive(docId)
      message.success('已归档')
      void load(page)
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : '归档失败')
    }
  }

  const confirmArchiveRow = (row: DocumentItem) => {
    Modal.confirm({
      title: `确认归档《${row.title}》？`,
      content: '归档为只读终态，将从搜索、AI 问答与知识图谱索引移除且不可重新发布，操作将写入审计日志。',
      okText: '归档',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => handleArchiveRow(row.id),
    })
  }

  const confirmDeleteRow = (row: DocumentItem) => {
    Modal.confirm({
      title:
        row.status === 1
          ? `确认删除已发布文档《${row.title}》？`
          : `确认删除《${row.title}》？`,
      content:
        row.status === 1
          ? '删除后将立即从搜索、AI 问答与知识图谱索引移除，操作将写入审计日志。'
          : '删除后将从文档列表中移除，操作将写入审计日志。',
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => handleDeleteRow(row.id),
    })
  }

  const loadTransferUsers = async (keyword?: string) => {
    setTransferUsersLoading(true)
    try {
      const res = await userApi.page({
        page: 1,
        pageSize: 50,
        status: 1,
        keyword: keyword?.trim() || undefined,
      })
      setTransferUsers(res.items)
    } catch (error) {
      message.error(
        error instanceof ApiError ? error.message : '加载可选用户失败',
      )
    } finally {
      setTransferUsersLoading(false)
    }
  }

  const openTransferModal = (row: DocumentItem) => {
    setTransferDoc(row)
    setTransferTargetId(undefined)
    setTransferReason('')
    void loadTransferUsers()
  }

  const handleConfirmTransfer = async () => {
    if (!transferDoc) return
    if (!transferTargetId) {
      message.warning('请选择接收归属的目标用户')
      return
    }
    setTransferSubmitting(true)
    try {
      const res = await documentApi.transferOwnership(transferDoc.id, {
        targetAuthorId: transferTargetId,
        reason: transferReason.trim() || undefined,
      })
      message.success(`已将《${res.title}》归属转移给 ${res.authorName}`)
      setTransferDoc(null)
      void load(page)
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : '转移归属失败')
    } finally {
      setTransferSubmitting(false)
    }
  }

  const transferUserOptions = transferUsers
    .filter((u) => u.id !== transferDoc?.authorId && u.status === 1)
    .map((u) => ({
      value: u.id,
      label: u.realName?.trim()
        ? `${u.realName.trim()}（${u.username}）`
        : u.username,
    }))

  return (
    <div className={`kh-docs-layout${canCreate ? ' has-aside' : ''}`}>
      <section className="kh-docs-main" aria-label="文档管理">
        <div
          className={`kh-access-hint kh-access-hint--between${adminView ? ' warning' : ''}`}
        >
          <span>
            {adminView ? (
              <>
                <SafetyCertificateOutlined style={{ marginInlineEnd: 6 }} />
                <strong>管理员全库治理视图</strong>
                ：当前展示全库文档元数据，仅用于合规下架、归档、删除与离职归属转移；他人非可见文档已严格隔离正文，所有治理动作均记入审计日志。
              </>
            ) : (
              '列表只展示你能看的文档：公开、所在团队，以及自己写的（与搜索、AI 问答、知识图谱口径一致）。正文编辑与发布仅文档作者可用。'
            )}
          </span>
          <Space size={14} wrap className="kh-docs-hint-tools">
            {admin ? (
              <Tooltip title="开启后展示全库文档元数据用于合规治理；他人私有文档禁止打开正文、版本与源文件">
                <span className="kh-admin-view-toggle">
                  <SafetyCertificateOutlined />
                  <span>全库管理视角</span>
                  <Switch
                    size="small"
                    checked={adminView}
                    onChange={handleToggleAdminView}
                    aria-label="全库管理视角"
                  />
                </span>
              </Tooltip>
            ) : null}
            <DocumentStatusGuide showLabel placement="bottomRight" />
          </Space>
        </div>
        {canCreate ? (
          <DocumentImportBar
            controller={importJobs}
            onUploadClick={() => setUploadOpen(true)}
            onCreateClick={() => setCreateOpen(true)}
          />
        ) : null}
        <Space style={{ marginBottom: 16 }} wrap>
          <Input
            allowClear
            placeholder="标题搜索"
            style={{ width: 200 }}
            value={title}
            onChange={(e) => {
              const next = e.target.value
              setTitle(next)
              if (next === '' && title !== '') {
                void load(1, { title: '' })
              }
            }}
            onPressEnter={(e) => {
              if (e.nativeEvent.isComposing) return
              void load(1)
            }}
          />
          <Select
            allowClear
            placeholder="分类"
            style={{ width: 150 }}
            value={categoryId}
            onChange={(val) => {
              setCategoryId(val)
              void load(1, { categoryId: val })
            }}
            options={categories}
          />
          <Select
            allowClear
            placeholder="所属团队"
            style={{ width: 150 }}
            value={teamId}
            onChange={(val) => {
              setTeamId(val)
              void load(1, { teamId: val })
            }}
            options={teams}
          />
          <Select
            allowClear
            placeholder="状态"
            style={{ width: 120 }}
            value={status}
            onChange={(val) => {
              setStatus(val)
              void load(1, { status: val })
            }}
            options={DOC_STATUS_LIST.map((item) => ({
              value: item.code,
              label: item.label,
            }))}
          />
          <Checkbox
            checked={mineOnly}
            onChange={(e) => {
              const checked = e.target.checked
              setMineOnly(checked)
              void load(1, { mineOnly: checked })
            }}
          >
            仅我的
          </Checkbox>
          <Button onClick={() => void load(1)}>查询</Button>
        </Space>
        <Table
          rowKey="id"
          loading={loading}
          dataSource={items}
          scroll={{ x: 'max-content' }}
          pagination={{
            current: page,
            pageSize,
            total,
            onChange: (p) => void load(p),
          }}
          columns={[
            {
              title: '标题',
              dataIndex: 'title',
              ellipsis: true,
              render: (value: string, row: DocumentItem) => {
                const metadataOnly = row.contentReadable === false
                if (metadataOnly) {
                  return (
                    <div className="kh-doc-title-locked">
                      <FileTypeIcon
                        name={row.fileName || row.title}
                        extension={row.fileExtension}
                      />
                      <span className="kh-doc-title-locked-text" title={value}>
                        {value}
                      </span>
                      <Tooltip title="职责分离隔离：该文档为他人非可见内容，管理员仅可治理元数据与生命周期，不可查阅正文、历史版本或源文件">
                        <Tag
                          color="gold"
                          icon={<LockOutlined />}
                          style={{ marginInlineEnd: 0, flexShrink: 0 }}
                        >
                          仅元数据治理
                        </Tag>
                      </Tooltip>
                    </div>
                  )
                }
                return (
                  <Link
                    to={`/documents/${row.id}`}
                    className="kh-doc-title-link"
                  >
                    <FileTypeIcon
                      name={row.fileName || row.title}
                      extension={row.fileExtension}
                    />
                    <span>{value}</span>
                  </Link>
                )
              },
            },
            {
              title: '文件类型',
              dataIndex: 'title',
              width: 78,
              render: (_: string, row: DocumentItem) =>
                fileTypeLabel(row.fileName || row.title, row.fileExtension),
            },
            {
              title: '分类',
              dataIndex: 'categoryName',
              width: 96,
              ellipsis: true,
              render: (value?: string | null) => value || '-',
            },
            {
              title: '作者',
              dataIndex: 'authorName',
              width: 96,
              ellipsis: true,
              render: (value?: string | null) => value || '-',
            },
            {
              title: (
                <span className="kh-status-col-head">
                  状态
                  <DocumentStatusGuide placement="bottom" />
                </span>
              ),
              dataIndex: 'status',
              width: 88,
              render: (s: number) => {
                const meta = DOC_STATUS[s]
                return (
                  <Tooltip title={meta?.description}>
                    <Tag
                      color={meta?.color}
                      variant={meta?.variant}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {meta?.label}
                    </Tag>
                  </Tooltip>
                )
              },
            },
            {
              title: '可见性',
              width: 96,
              render: (_: unknown, row: DocumentItem) => {
                const vis = getVisibilityMeta(row)
                const text =
                  vis.scope === 'team' && row.teamName ? row.teamName : vis.label
                const tip =
                  vis.scope === 'public'
                    ? '所有登录用户可见'
                    : vis.scope === 'team'
                      ? `仅「${row.teamName || '所属团队'}」成员可见`
                      : '仅作者本人可见'
                return (
                  <Tooltip title={tip}>
                    <Tag
                      color={vis.color}
                      style={{
                        marginInlineEnd: 0,
                        maxWidth: 84,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        verticalAlign: 'bottom',
                      }}
                    >
                      {text}
                    </Tag>
                  </Tooltip>
                )
              },
            },
            {
              title: '更新时间',
              dataIndex: 'updatedAt',
              width: 140,
              render: formatTime,
            },
            {
              title: '操作',
              width: adminView ? 176 : 186,
              fixed: 'right',
              render: (_: unknown, row: DocumentItem) => {
                const editable =
                  can(user, 'document:edit') && canEditDocumentContent(row, user)
                const manageable =
                  can(user, 'document:edit') &&
                  canManageDocumentLifecycle(row, user)
                const canDelete =
                  can(user, 'document:delete') &&
                  canManageDocumentLifecycle(row, user)
                const canTransfer = admin && adminView

                const transferAction = canTransfer ? (
                  <Tooltip title="转移文档归属（离职交接）">
                    <button
                      type="button"
                      className="kh-table-action-link"
                      onClick={() => openTransferModal(row)}
                    >
                      <SwapOutlined /> 转移
                    </button>
                  </Tooltip>
                ) : null

                const deleteAction = canDelete ? (
                  <Popconfirm
                    title={
                      row.status === 1
                        ? '确认删除该已发布文档？'
                        : row.status === 2
                          ? '确认删除该归档文档？'
                          : '确认删除该草稿文档？'
                    }
                    description={
                      row.status === 1
                        ? '删除后将立即从搜索、AI 问答与知识图谱索引移除，操作将写入审计日志。'
                        : '删除后将从文档列表中移除，操作将写入审计日志。'
                    }
                    okText="删除"
                    okType="danger"
                    cancelText="取消"
                    onConfirm={() => handleDeleteRow(row.id)}
                  >
                    <button
                      type="button"
                      className="kh-table-action-link kh-table-action-link--danger"
                    >
                      <DeleteOutlined /> 删除
                    </button>
                  </Popconfirm>
                ) : null

                if (row.status === 0) {
                  if (!editable && !canDelete && !canTransfer) {
                    return <span style={{ color: '#bfbfbf' }}>-</span>
                  }
                  if (editable && canTransfer) {
                    const moreItems: MenuProps['items'] = [
                      {
                        key: 'transfer',
                        icon: <SwapOutlined />,
                        label: '转移归属',
                        onClick: () => openTransferModal(row),
                      },
                      ...(canDelete
                        ? [
                            {
                              key: 'delete',
                              icon: <DeleteOutlined />,
                              label: '删除文档',
                              danger: true,
                              onClick: () => confirmDeleteRow(row),
                            },
                          ]
                        : []),
                    ]
                    return (
                      <Space size={10} className="kh-table-actions">
                        <Link
                          className="kh-table-action-link"
                          to={`/documents/${row.id}/edit`}
                        >
                          <EditOutlined /> 编辑
                        </Link>
                        <button
                          type="button"
                          className="kh-table-action-link"
                          onClick={async () => {
                            try {
                              await documentApi.publish(row.id)
                              message.success('已提交发布')
                              void load(page)
                            } catch (error) {
                              message.error(
                                error instanceof ApiError
                                  ? error.message
                                  : '发布失败',
                              )
                            }
                          }}
                        >
                          <KhIcon name="publish" size={14} /> 发布
                        </button>
                        <Dropdown menu={{ items: moreItems }} trigger={['click']}>
                          <button type="button" className="kh-table-action-link">
                            更多 <DownOutlined style={{ fontSize: 10 }} />
                          </button>
                        </Dropdown>
                      </Space>
                    )
                  }
                  return (
                    <Space size={10} className="kh-table-actions">
                      {editable ? (
                        <>
                          <Tooltip title="编辑草稿">
                            <Link
                              className="kh-table-action-link"
                              to={`/documents/${row.id}/edit`}
                            >
                              <EditOutlined /> 编辑
                            </Link>
                          </Tooltip>
                          <Tooltip title="提交发布（触发 RAG 索引重建）">
                            <button
                              type="button"
                              className="kh-table-action-link"
                              onClick={async () => {
                                try {
                                  await documentApi.publish(row.id)
                                  message.success('已提交发布')
                                  void load(page)
                                } catch (error) {
                                  message.error(
                                    error instanceof ApiError
                                      ? error.message
                                      : '发布失败',
                                  )
                                }
                              }}
                            >
                              <KhIcon name="publish" size={14} /> 发布
                            </button>
                          </Tooltip>
                        </>
                      ) : null}
                      {transferAction}
                      {deleteAction}
                    </Space>
                  )
                }

                if (row.status === 1) {
                  if (!manageable && !canTransfer && !canDelete) {
                    return <span style={{ color: '#bfbfbf' }}>-</span>
                  }
                  if (adminView) {
                    const governanceItems: MenuProps['items'] = [
                      ...(manageable
                        ? [
                            {
                              key: 'archive',
                              icon: <KhIcon name="archive" size={14} />,
                              label: '归档封存',
                              onClick: () => confirmArchiveRow(row),
                            },
                          ]
                        : []),
                      ...(canTransfer
                        ? [
                            {
                              key: 'transfer',
                              icon: <SwapOutlined />,
                              label: '转移归属',
                              onClick: () => openTransferModal(row),
                            },
                          ]
                        : []),
                      ...(canDelete
                        ? [
                            {
                              key: 'delete',
                              icon: <DeleteOutlined />,
                              label: '删除文档',
                              danger: true,
                              onClick: () => confirmDeleteRow(row),
                            },
                          ]
                        : []),
                    ]
                    return (
                      <Space size={10} className="kh-table-actions">
                        {manageable ? (
                          <Popconfirm
                            title="确认下架为草稿？"
                            description="下架后将暂时从搜索与 AI 问答中移除，操作将写入审计日志。"
                            okText="下架"
                            cancelText="取消"
                            onConfirm={() => handleSaveDraftRow(row.id)}
                          >
                            <Tooltip title="合规下架回草稿并清理检索索引">
                              <button
                                type="button"
                                className="kh-table-action-link"
                              >
                                <RollbackOutlined /> 下架
                              </button>
                            </Tooltip>
                          </Popconfirm>
                        ) : null}
                        {governanceItems.length ? (
                          <Dropdown
                            menu={{ items: governanceItems }}
                            trigger={['click']}
                          >
                            <button
                              type="button"
                              className="kh-table-action-link"
                            >
                              治理 <DownOutlined style={{ fontSize: 10 }} />
                            </button>
                          </Dropdown>
                        ) : null}
                      </Space>
                    )
                  }
                  return (
                    <Space size={10} className="kh-table-actions">
                      {manageable ? (
                        <>
                          <Popconfirm
                            title="确认下架为草稿？"
                            description="下架后将暂时从搜索与 AI 问答中移除，修改完成后可重新发布。"
                            okText="下架"
                            cancelText="取消"
                            onConfirm={() => handleSaveDraftRow(row.id)}
                          >
                            <Tooltip
                              title={
                                editable
                                  ? '已发布文档需先下架为草稿才能修改内容'
                                  : '合规下架回草稿并清理检索索引'
                              }
                            >
                              <button
                                type="button"
                                className="kh-table-action-link"
                              >
                                <RollbackOutlined />{' '}
                                {editable ? '下架编辑' : '下架'}
                              </button>
                            </Tooltip>
                          </Popconfirm>
                          <Popconfirm
                            title="确认归档该文档？"
                            description="归档为只读终态，将从搜索与 AI 问答索引移除且不可重新发布。"
                            okText="归档"
                            okType="danger"
                            cancelText="取消"
                            onConfirm={() => handleArchiveRow(row.id)}
                          >
                            <button
                              type="button"
                              className="kh-table-action-link"
                            >
                              <KhIcon name="archive" size={14} /> 归档
                            </button>
                          </Popconfirm>
                        </>
                      ) : null}
                    </Space>
                  )
                }

                if (row.status === 3) {
                  if (!manageable && !canTransfer) {
                    return <span style={{ color: '#bfbfbf' }}>-</span>
                  }
                  return (
                    <Space size={10} className="kh-table-actions">
                      {manageable ? (
                        <Popconfirm
                          title="确认撤回提审？"
                          description="撤回后将关闭当前待审任务并退回草稿，可继续编辑或删除。"
                          okText="撤回"
                          cancelText="取消"
                          onConfirm={async () => {
                            try {
                              await documentApi.withdrawReview(row.id)
                              message.success('已撤回至草稿')
                              void load(page)
                            } catch (error) {
                              message.error(
                                error instanceof ApiError
                                  ? error.message
                                  : '撤回失败',
                              )
                            }
                          }}
                        >
                          <button
                            type="button"
                            className="kh-table-action-link"
                          >
                            <RollbackOutlined /> 撤回提审
                          </button>
                        </Popconfirm>
                      ) : null}
                      {transferAction}
                    </Space>
                  )
                }

                if (row.status === 2) {
                  if (!canDelete && !canTransfer) {
                    return <span style={{ color: '#bfbfbf' }}>-</span>
                  }
                  return (
                    <Space size={10} className="kh-table-actions">
                      {transferAction}
                      {deleteAction}
                    </Space>
                  )
                }

                return <span style={{ color: '#bfbfbf' }}>-</span>
              },
            },
          ]}
        />
        {canCreate ? (
          <>
            <UploadDocumentModal
              open={uploadOpen}
              controller={importJobs}
              categories={categories}
              onCancel={() => setUploadOpen(false)}
            />
            <CreateDocumentModal
              open={createOpen}
              categories={categories}
              onCancel={() => setCreateOpen(false)}
              onCreated={() => {
                setCreateOpen(false)
                void load(1)
              }}
            />
          </>
        ) : null}
        <Modal
          title="转移文档归属（离职交接）"
          open={Boolean(transferDoc)}
          okText="确认转移"
          cancelText="取消"
          confirmLoading={transferSubmitting}
          onCancel={() => setTransferDoc(null)}
          onOk={() => void handleConfirmTransfer()}
        >
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
            title="归属转移不暴露文档正文；若文档已发布，系统将自动同步搜索、AI 问答与知识图谱权限，并写入审计日志。"
          />
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            <div>
              <Typography.Text type="secondary">目标文档：</Typography.Text>
              <Typography.Text strong>{transferDoc?.title}</Typography.Text>
            </div>
            <div>
              <Typography.Text type="secondary">当前作者：</Typography.Text>
              <span>{transferDoc?.authorName || '-'}</span>
            </div>
            <div>
              <div style={{ marginBottom: 6, fontWeight: 500 }}>
                新归属作者（仅显示启用账号）
              </div>
              <Select
                showSearch
                filterOption={false}
                placeholder="搜索姓名或用户名选择接收人"
                style={{ width: '100%' }}
                loading={transferUsersLoading}
                value={transferTargetId}
                onSearch={(kw) => void loadTransferUsers(kw)}
                onChange={setTransferTargetId}
                options={transferUserOptions}
              />
            </div>
            <div>
              <div style={{ marginBottom: 6, fontWeight: 500 }}>
                转移原因（可选，写入审计日志）
              </div>
              <Input
                maxLength={200}
                placeholder="例如：员工离职知识资产交接"
                value={transferReason}
                onChange={(e) => setTransferReason(e.target.value)}
              />
            </div>
          </Space>
        </Modal>
      </section>

      {canCreate ? <DocumentImportsSidebar controller={importJobs} /> : null}
    </div>
  )
}

/** 按账号 ID 挂载，确保切换账号后导入任务队列与筛选状态彻底隔离 */
export default function DocumentsPage() {
  const user = useAuth()
  return <DocumentsWorkspace key={user?.userId ?? 'guest'} />
}
