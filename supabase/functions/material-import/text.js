// 錄音逐字稿與業務筆記：讀出文字、日期、誰記的（INT-01；設計 R-3）。純程式，不連網路。
import { ReadError, decodeText, hm, tidy, ymd } from './bytes.js'

const NO_DATE = '讀不到日期。請把日期寫進檔名（例：筆記_姓名_1007），再上傳一次'

// 沒有年份的月日：取「不晚於基準日的最近一次」（CORE-05），不會跑到未來
function latest(month, day, baseDate) {
  const year = Number(baseDate.slice(0, 4))
  for (let y = year; y > year - 9; y--) {
    const date = ymd(y, month, day)
    if (date && date <= baseDate) return date
  }
  return null
}

function noteDate(text, fileName, baseDate) {
  const name = fileName.match(/_(\d{2})(\d{2})(?=\.[^.]*$|$)/)
  if (name) return latest(name[1], name[2], baseDate)
  // 只看前兩行：再後面的日期可能是活動日、完工日
  for (const line of text.split('\n').filter((l) => l.trim()).slice(0, 2)) {
    const full = line.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/)
    if (full) return ymd(full[1], full[2], full[3])
    const short = line.match(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])/)
    if (short) return latest(short[1], short[2], baseDate)
  }
  return null
}

// 回傳 { ok, kind, date, time, content: { text, author } }，或 { ok: false, error: { code, message } }
export function parseText(bytes, { fileName, baseDate }) {
  try {
    const text = tidy(decodeText(bytes))
    if (!text) throw new ReadError('no_text', '檔案裡沒有文字')
    const head = text.match(/^錄音日期[:：](.*)$/m)
    let result
    if (head) {
      const d = head[1].match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:\s+(\d{1,2})[:：](\d{2}))?/)
      const author = text.match(/^錄音者[:：]\s*([^（(\n]+)/m)?.[1].trim()
      result = { kind: 'recording', date: d && ymd(d[1], d[2], d[3]), time: d?.[4] ? hm(d[4], d[5]) : null, author }
    } else {
      result = { kind: 'note', date: noteDate(text, fileName, baseDate), time: null, author: fileName.match(/^筆記_([^_]+)_/)?.[1] }
    }
    if (!result.date) throw new ReadError('date', NO_DATE)
    return { ok: true, kind: result.kind, date: result.date, time: result.time, content: { text, author: result.author ?? null } }
  } catch (e) {
    if (e instanceof ReadError) return { ok: false, error: { code: e.code, message: e.message } }
    throw e
  }
}
