import { useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Col,
  Form,
  Input,
  Modal,
  Row,
  Select,
  Switch,
  Upload,
  message,
} from 'antd'
import { DeleteOutlined, InboxOutlined } from '@ant-design/icons'
import { teamApi } from '../api'
import { useAuth } from '../auth'
import { UPLOAD_ACCEPT, validateUploadFile } from '../document-imports'
import { flattenTeams, formatFileSize, isAdmin } from '../utils'
import type { ImportJobsController } from './DocumentImports'
import { FileTypeIcon } from './FileTypeIcon'

type SelectOption = {
  value: string
  label: string
}

type UploadDocFormValues = {
  categoryId?: string
  teamId?: string
  tags?: string
  isPublic: boolean
  remark?: string
}

/**
 * 上传文档弹窗：
 * 与「在线新建文档」保持一致的元数据体验，支持在上传前配置分类、所属团队、标签、公开可见与备注。
 * 单文件选择后隐藏拖拽上传区并展示已选文件卡片，删除已选文件后恢复上传区。
 */
export function UploadDocumentModal({
  open,
  controller,
  categories,
  onCancel,
}: {
  open: boolean
  controller: ImportJobsController
  categories: SelectOption[]
  onCancel: () => void
}) {
  const user = useAuth()
  const [form] = Form.useForm<UploadDocFormValues>()
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [teamOptions, setTeamOptions] = useState<SelectOption[]>([])
  const [teamsLoaded, setTeamsLoaded] = useState(false)
  const submitting = controller.state.submitting

  // 打开弹窗时按需加载团队列表：管理员看全量团队树，普通用户看自己所在团队（与 CreateDocumentModal 对齐）
  useEffect(() => {
    if (!open || teamsLoaded) return
    let cancelled = false
    const req: Promise<SelectOption[]> = isAdmin(user)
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
    req
      .then((options) => {
        if (!cancelled) {
          setTeamOptions(options)
          setTeamsLoaded(true)
        }
      })
      .catch(() => {
        if (!cancelled) setTeamOptions([])
      })
    return () => {
      cancelled = true
    }
  }, [open, teamsLoaded, user])

  function resetAndClose() {
    form.resetFields()
    setSelectedFile(null)
    setFileError(null)
    onCancel()
  }

  function handleClose() {
    if (submitting) return
    resetAndClose()
  }

  function handleRemoveFile() {
    if (submitting) return
    setSelectedFile(null)
    setFileError(null)
  }

  async function handleSubmit() {
    if (!selectedFile) {
      setFileError('请先选择要上传的文件')
      return
    }

    const invalid = validateUploadFile(selectedFile)
    if (invalid) {
      setFileError(`${selectedFile.name}：${invalid}`)
      return
    }

    let values: UploadDocFormValues
    try {
      values = await form.validateFields()
    } catch {
      return
    }

    setFileError(null)
    const metadata: Record<string, string> = {
      isPublic: String(Boolean(values.isPublic)),
    }
    if (values.categoryId) metadata.categoryId = values.categoryId
    if (values.teamId) metadata.teamId = values.teamId
    if (values.tags?.trim()) metadata.tags = values.tags.trim()
    if (values.remark?.trim()) metadata.remark = values.remark.trim()

    await controller.jobs.upload(selectedFile, metadata)
    const uploadError = controller.jobs.getSnapshot().uploadError
    if (uploadError) {
      setFileError(uploadError)
      return
    }

    message.success(`已提交《${selectedFile.name}》，后台解析中`)
    resetAndClose()
  }

  return (
    <Modal
      open={open}
      title="上传文档（后台自动解析）"
      width={720}
      centered
      mask={{ closable: !submitting }}
      closable={!submitting}
      okText="开始上传"
      cancelText="取消"
      confirmLoading={submitting}
      onCancel={handleClose}
      onOk={() => void handleSubmit()}
      styles={{
        body: {
          maxHeight: 'calc(100vh - 220px)',
          overflowY: 'auto',
          paddingTop: 8,
        },
      }}
    >
      <p className="kh-access-hint" style={{ marginBottom: 14 }}>
        解析完成后自动生成草稿。公开：所有登录用户可见；指定团队：发布后团队成员可见；都不选：仅自己可见。
      </p>

      <div style={{ marginBottom: 16 }}>
        {selectedFile ? (
          <div className="kh-upload-selected-file">
            <div className="kh-upload-selected-file-main">
              <FileTypeIcon name={selectedFile.name} size={28} />
              <div className="kh-upload-selected-file-meta">
                <span
                  className="kh-upload-selected-file-name"
                  title={selectedFile.name}
                >
                  {selectedFile.name}
                </span>
                <span className="kh-upload-selected-file-size">
                  {formatFileSize(selectedFile.size)}
                </span>
              </div>
            </div>
            <Button
              type="text"
              danger
              size="small"
              icon={<DeleteOutlined />}
              disabled={submitting}
              onClick={handleRemoveFile}
              aria-label="删除已选文件"
            >
              删除
            </Button>
          </div>
        ) : (
          <Upload.Dragger
            accept={UPLOAD_ACCEPT}
            maxCount={1}
            showUploadList={false}
            disabled={submitting}
            beforeUpload={(file) => {
              const invalid = validateUploadFile(file)
              if (invalid) {
                setFileError(`${file.name}：${invalid}`)
                return Upload.LIST_IGNORE
              }
              setSelectedFile(file)
              setFileError(null)
              return false
            }}
          >
            <p className="ant-upload-drag-icon" style={{ marginBottom: 8 }}>
              <InboxOutlined />
            </p>
            <p
              className="ant-upload-text"
              style={{ fontSize: 14, marginBottom: 4 }}
            >
              点击或拖拽文件到此区域上传
            </p>
            <p className="ant-upload-hint" style={{ fontSize: 12 }}>
              支持 PDF / DOCX / PPTX / XLSX / TXT / MD 与 PNG / JPG / JPEG / WEBP，单个不超过 50MB
            </p>
          </Upload.Dragger>
        )}
        {fileError ? (
          <Alert
            type="error"
            showIcon
            title={fileError}
            style={{ marginTop: 10 }}
          />
        ) : null}
      </div>

      <Form
        form={form}
        layout="vertical"
        initialValues={{ isPublic: false }}
      >
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item name="categoryId" label="分类">
              <Select allowClear placeholder="选择分类" options={categories} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item
              name="teamId"
              label="所属团队"
              extra={
                teamOptions.length
                  ? '发布后，该团队成员可见（即使未公开）'
                  : '尚未加入团队，仅可设为公开或仅自己可见'
              }
            >
              <Select
                allowClear
                placeholder="不指定则仅自己可见（未公开时）"
                options={teamOptions}
                disabled={!teamOptions.length}
              />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={16}>
          <Col span={16}>
            <Form.Item name="tags" label="标签">
              <Input placeholder="英文或中文逗号分隔，如 财务,报销,SOP" />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item
              name="isPublic"
              label="公开可见"
              valuePropName="checked"
              extra="发布后对所有登录用户可见"
            >
              <Switch />
            </Form.Item>
          </Col>
        </Row>

        <Form.Item name="remark" label="备注" style={{ marginBottom: 0 }}>
          <Input maxLength={200} placeholder="可选，记录文档来源或版本说明" />
        </Form.Item>
      </Form>
    </Modal>
  )
}
