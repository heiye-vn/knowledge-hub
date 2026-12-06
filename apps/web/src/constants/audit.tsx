import type { ReactNode } from 'react'
import {
  AuditOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  FileAddOutlined,
  InboxOutlined,
  RollbackOutlined,
  SwapOutlined,
} from '@ant-design/icons'

export interface AuditActionMeta {
  label: string
  color: string
  icon: ReactNode
}

/** 操作类型 → 中文标签 + 颜色 + 图标（首页与审计日志管理页共用） */
export const AUDIT_ACTION_META: Record<string, AuditActionMeta> = {
  create: { label: '创建文档', color: 'blue', icon: <FileAddOutlined /> },
  update: { label: '更新文档', color: 'green', icon: <EditOutlined /> },
  delete: { label: '删除文档', color: 'red', icon: <DeleteOutlined /> },
  publish: { label: '发布文档', color: 'geekblue', icon: <CloudUploadOutlined /> },
  'submit-review': {
    label: '提交审核',
    color: 'orange',
    icon: <AuditOutlined />,
  },
  'withdraw-review': {
    label: '撤回提审',
    color: 'default',
    icon: <RollbackOutlined />,
  },
  'save-draft': {
    label: '下架回草稿',
    color: 'orange',
    icon: <RollbackOutlined />,
  },
  transfer: {
    label: '转移文档归属',
    color: 'purple',
    icon: <SwapOutlined />,
  },
  archive: { label: '归档文档', color: 'default', icon: <InboxOutlined /> },
  approve: { label: '审核通过', color: 'green', icon: <CheckCircleOutlined /> },
  reject: { label: '审核驳回', color: 'red', icon: <CloseCircleOutlined /> },
  admin_view_private: {
    label: '特权查阅私有文档',
    color: 'gold',
    icon: <EyeOutlined />,
  },
}

export const AUDIT_ACTION_OPTIONS = Object.entries(AUDIT_ACTION_META).map(
  ([value, meta]) => ({
    value,
    label: meta.label,
  }),
)

export function getAuditActionMeta(action: string): AuditActionMeta {
  return (
    AUDIT_ACTION_META[action] ?? {
      label: action,
      color: 'default',
      icon: null,
    }
  )
}
