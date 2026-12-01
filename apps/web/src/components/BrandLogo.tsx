import { useId } from 'react'

/**
 * Knowledge Hub 品牌标 · 智汇书扉（Open Codex · 皇家智蓝版）
 *
 * 设计来源：design/brand/README.md（40×40 矢量网格）
 * - 皇家智蓝圆角徽章（#2F66C4 → #1A3E82）：呼应系统主交互蓝，兼具层次与质感
 * - 对称翻开典籍（纯白左页 + 冰蓝右页）：象征企业多格式文档沉淀与知识结构化
 * - 三元智慧星枢（青铜金核心 #F0C97A → #C89B45 + 弧线双卫星点）：
 *   表达知识图谱关联与 RAG / AI 智能问答的激活洞察
 *
 * 尺寸表现：16px 标签页、28px 顶栏、40px 问答欢迎页、64px 登录页全尺寸锐利。
 */
export function BrandLogo({
  size = 28,
  className,
}: {
  size?: number
  className?: string
}) {
  const uid = useId().replace(/:/g, '')
  const bgId = `kh-brand-bg-${uid}`
  const goldId = `kh-brand-gold-${uid}`

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden
      style={{ display: 'block', flexShrink: 0 }}
    >
      <defs>
        <linearGradient id={bgId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#2F66C4" />
          <stop offset="100%" stopColor="#1A3E82" />
        </linearGradient>
        <linearGradient id={goldId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#F0C97A" />
          <stop offset="100%" stopColor="#C89B45" />
        </linearGradient>
      </defs>

      {/* 皇家智蓝圆角底框与细微内高光描边 */}
      <rect
        x="0.75"
        y="0.75"
        width="38.5"
        height="38.5"
        rx="9.5"
        fill={`url(#${bgId})`}
        stroke="rgba(255,255,255,0.18)"
        strokeWidth="1.2"
      />

      {/* 智慧连接弧线与三元节点（知识图谱与 AI 核心） */}
      <path
        d="M12.8 13.8 Q20 8.5 27.2 13.8"
        fill="none"
        stroke="#C5DCFF"
        strokeWidth="1.8"
        strokeLinecap="round"
        opacity="0.75"
      />
      <circle cx="12.6" cy="14" r="2" fill="#C5DCFF" />
      <circle cx="27.4" cy="14" r="2" fill="#C5DCFF" />
      <circle cx="20" cy="10.8" r="3.1" fill={`url(#${goldId})`} />

      {/* 对称翻开的知识典籍双页 */}
      <path
        d="M9.4 18.6 C13.2 18.6 16.8 19.6 19.1 21.8 V30.4 C16.8 28.4 13.2 27.5 9.4 27.5 C8.9 27.5 8.6 27.1 8.6 26.6 V19.4 C8.6 18.9 8.9 18.6 9.4 18.6 Z"
        fill="#FFFFFF"
      />
      <path
        d="M30.6 18.6 C26.8 18.6 23.2 19.6 20.9 21.8 V30.4 C23.2 28.4 26.8 27.5 30.6 27.5 C31.1 27.5 31.4 27.1 31.4 26.6 V19.4 C31.4 18.9 31.1 18.6 30.6 18.6 Z"
        fill="#C5DCFF"
      />
    </svg>
  )
}
