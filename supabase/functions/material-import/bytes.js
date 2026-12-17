// 位元組 → 文字（INT-01、INT-08）。解不開就丟出 ReadError，不留亂碼。純程式，不連網路、不加套件。

// 這份素材讀不進來的原因：code 給程式看，message 給人看
export class ReadError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const ALIAS = { cp950: 'big5', ms950: 'big5', utf8: 'utf-8' }

function decode(bytes, charset) {
  const text = new TextDecoder(charset, { fatal: true }).decode(bytes)
  if (text.includes('\u0000')) throw new Error('不是文字')
  return text
}

// charset 沒寫（或寫 us-ascii）時，依序試 UTF-8、Big5
export function decodeText(bytes, charset) {
  const name = (charset ?? '').trim().toLowerCase()
  const tries = !name || name === 'us-ascii' ? ['utf-8', 'big5'] : [ALIAS[name] ?? name]
  for (const t of tries) {
    try {
      return decode(bytes, t)
    } catch {
      // 試下一種編碼
    }
  }
  throw new ReadError('decode', '文字編碼讀不出來，檔案可能損壞')
}

// 換行統一、去掉頭尾空白，同一份內容不會因為換行不同而變成兩樣（NFR-01）
// 逐行去尾端空白，不用正規式：超長空白會讓正規式慢到用光 CPU 時間（TECH-03）
export const tidy = (text) => text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').trim()

const pad = (n) => String(n).padStart(2, '0')

// 年月日 → 'YYYY-MM-DD'；沒有這一天（例 2/30）回 null
export function ymd(y, m, d) {
  const t = new Date(Date.UTC(+y, +m - 1, +d))
  return t.getUTCFullYear() === +y && t.getUTCMonth() === +m - 1 && t.getUTCDate() === +d ? `${y}-${pad(m)}-${pad(d)}` : null
}
export const hm = (h, m) => (+h < 24 && +m < 60 ? `${pad(h)}:${pad(m)}` : null)
