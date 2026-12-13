import { CheckOutlined, CopyOutlined } from '@ant-design/icons'
import { Tooltip, message } from 'antd'
import { useEffect, useRef, useState } from 'react'

interface CopyableCellProps {
  /** 待展示和复制的原始值；为空时渲染占位符且不显示复制按钮 */
  value?: string | null
  /** 空值占位符，默认 '-' */
  empty?: string
  /** 字段名称，用于无障碍标签与复制成功提示，例如「邮箱」「用户名」 */
  copyLabel?: string
  /** 是否使用等宽字体展示（适合编码类字段） */
  mono?: boolean
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // 非安全上下文或权限受限时回退到隐藏 textarea
    }
  }
  if (typeof document === 'undefined') return false
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  textarea.style.pointerEvents = 'none'
  document.body.appendChild(textarea)
  textarea.select()
  try {
    return document.execCommand('copy')
  } finally {
    textarea.remove()
  }
}

/**
 * 表格可复制单元格：
 * - 默认保持纯文本简洁视觉，悬停单元格或聚焦时显现复制按钮；
 * - 文本超宽时单行省略，悬停文字可看完整内容，点击复制始终复制完整原始值。
 */
export default function CopyableCell({
  value,
  empty = '-',
  copyLabel,
  mono = false,
}: CopyableCellProps) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
    }
  }, [])

  const text = value?.trim()
  if (!text) {
    return <span>{empty}</span>
  }

  async function handleCopy(e: React.MouseEvent<HTMLButtonElement>) {
    e.stopPropagation()
    const ok = await copyTextToClipboard(text!)
    if (!ok) {
      message.error('复制失败，请手动选中复制')
      return
    }
    setCopied(true)
    message.success(copyLabel ? `已复制${copyLabel}` : '已复制')
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
    }
    timerRef.current = window.setTimeout(() => {
      setCopied(false)
      timerRef.current = null
    }, 1500)
  }

  const actionTitle = copied
    ? '已复制'
    : copyLabel
      ? `复制${copyLabel}`
      : '复制'

  return (
    <span className="kh-copy-cell">
      <Tooltip placement="topLeft" title={text}>
        <span
          className={
            mono ? 'kh-copy-cell__text kh-copy-cell__text--mono' : 'kh-copy-cell__text'
          }
        >
          {text}
        </span>
      </Tooltip>
      <Tooltip title={actionTitle}>
        <button
          type="button"
          className={
            copied
              ? 'kh-copy-cell__btn kh-copy-cell__btn--copied'
              : 'kh-copy-cell__btn'
          }
          aria-label={actionTitle}
          onClick={(e) => void handleCopy(e)}
        >
          {copied ? <CheckOutlined /> : <CopyOutlined />}
        </button>
      </Tooltip>
    </span>
  )
}
