export interface ParsedUserAgent {
  os: string
  browser: string
  /** 面向表格的紧凑摘要，如「Windows / Chrome 131」 */
  summary: string
}

/** 解析常见 User-Agent 为操作系统与浏览器摘要（零外部依赖） */
export function parseUserAgent(ua?: string | null): ParsedUserAgent | null {
  if (!ua?.trim()) return null
  const text = ua.trim()

  let os = ''
  if (/Windows NT 10\.0/i.test(text)) os = 'Windows'
  else if (/Windows NT 6\.3/i.test(text)) os = 'Windows 8.1'
  else if (/Windows NT 6\.1/i.test(text)) os = 'Windows 7'
  else if (/Windows/i.test(text)) os = 'Windows'
  else if (/iPhone|iPad|iPod/i.test(text)) os = 'iOS'
  else if (/Android/i.test(text)) os = 'Android'
  else if (/Mac OS X|Macintosh/i.test(text)) os = 'macOS'
  else if (/Linux/i.test(text)) os = 'Linux'

  let browser = ''
  const edge = text.match(/Edg(?:A|iOS)?\/(\d+)/i)
  const chrome = text.match(/(?:Chrome|CriOS)\/(\d+)/i)
  const firefox = text.match(/(?:Firefox|FxiOS)\/(\d+)/i)
  const safari = text.match(/Version\/(\d+).*Safari/i)
  const apifox = text.match(/Apifox\/([\d.]+)/i)
  const postman = text.match(/PostmanRuntime\/([\d.]+)/i)
  const curl = text.match(/curl\/([\d.]+)/i)

  if (edge) browser = `Edge ${edge[1]}`
  else if (chrome) browser = `Chrome ${chrome[1]}`
  else if (firefox) browser = `Firefox ${firefox[1]}`
  else if (safari) browser = `Safari ${safari[1]}`
  else if (apifox) browser = `Apifox ${apifox[1]}`
  else if (postman) browser = `Postman ${postman[1]}`
  else if (curl) browser = `curl ${curl[1]}`
  else if (/node|undici|axios/i.test(text)) browser = 'API 客户端'

  if (!os && !browser) {
    return { os: '未知系统', browser: '未知客户端', summary: text.slice(0, 48) }
  }
  if (!os) return { os: '未知系统', browser, summary: browser }
  if (!browser) return { os, browser: '未知客户端', summary: os }
  return { os, browser, summary: `${os} / ${browser}` }
}
