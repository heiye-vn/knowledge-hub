import { describe, expect, it } from 'vitest'
import { parseUserAgent } from './audit-ua'

describe('parseUserAgent', () => {
  it('空值返回 null', () => {
    expect(parseUserAgent(null)).toBeNull()
    expect(parseUserAgent('')).toBeNull()
    expect(parseUserAgent('   ')).toBeNull()
  })

  it('识别桌面端常见操作系统与浏览器', () => {
    expect(
      parseUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toEqual({
      os: 'Windows',
      browser: 'Edge 131',
      summary: 'Windows / Edge 131',
    })

    expect(
      parseUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      ),
    ).toEqual({
      os: 'macOS',
      browser: 'Chrome 130',
      summary: 'macOS / Chrome 130',
    })

    expect(
      parseUserAgent(
        'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
      ),
    ).toEqual({
      os: 'Linux',
      browser: 'Firefox 128',
      summary: 'Linux / Firefox 128',
    })
  })

  it('识别命令行与接口调试客户端', () => {
    expect(parseUserAgent('curl/8.4.0')?.summary).toBe('curl 8.4.0')
    expect(parseUserAgent('Apifox/2.6.0')?.summary).toBe('Apifox 2.6.0')
  })
})
