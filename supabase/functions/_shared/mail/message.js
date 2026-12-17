// 唯一寄信出口：測試信箱模式、把信組成 Gmail 要的格式（m-a，T-2）。純計算，不連網路。
// 規則：DEMO-01、NFR-04、FUP-02、FUP-03、RPT-04、QUOTE-06
// 收件人只有一個來源：測試信箱。原本要寄給誰只寫在內文開頭（INV-2）。
import { oneMailbox } from './checks.js'

// 原收件人與原副本，由種類決定（R-2）
export function recipientsFor(kind, d) {
  const people = (list) => list.map(({ name, email }) => ({ name, email }))
  if (kind === 'weekly_report' || kind === 'test') return { to: people(d.managers), cc: people(d.gms), none: '沒有在職的業務主管' }
  const email = String(d.caseRow.contact_email ?? '').trim()
  return { to: email ? [{ name: d.caseRow.contact_name, email }] : [], cc: d.owner ? people([d.owner]) : [], none: '沒有登記窗口信箱' }
}

const oneLine = (s) => String(s ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim()
const show = (list, none) => list.map((p) => `${oneLine(p.name)} <${oneLine(p.email)}>`.trim()).join('、') || none

// 測試信箱模式：主旨前加「[測試]」、內文開頭註明原收件人與原副本（DEMO-01）
export function testModeText({ subject, text }, original) {
  return {
    subject: `[測試] ${subject}`,
    text: ['【測試信箱模式】這封信實際寄到組內測試信箱。', `原收件人：${show(original.to, original.none)}`, `原副本：${show(original.cc, '無')}`, '', ...text.split(/\r\n|\r|\n/)].join('\n'),
  }
}

// ── 編碼（MIME）──

const utf8 = (s) => new TextEncoder().encode(s)
function base64(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
const wrapped = (bytes) => base64(bytes).replace(/.{76}(?=.)/g, '$&\r\n')

// 中文主旨：分成幾段，每行不超過標準長度，不把一個字切成兩半（RFC 2047）。第一段短一點，留位置給 Subject:
function encodeHeader(s) {
  const words = ['']
  for (const ch of s) {
    if (utf8(words.at(-1) + ch).length > (words.length === 1 ? 36 : 45)) words.push('')
    words[words.length - 1] += ch
  }
  return words.map((w) => `=?UTF-8?B?${base64(utf8(w))}?=`).join('\r\n ')
}

function fileNameParams(name) {
  const safe = oneLine(name).replace(/["\\/:*?<>|]/g, ' ').replace(/ +/g, ' ').trim()
  if (/^[A-Za-z0-9 ._-]+$/.test(safe)) return `filename="${safe}"`
  const pct = encodeURIComponent(safe).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `filename="quote.pdf";\r\n filename*=UTF-8''${pct}`
}

// 組成一封信。box 是測試信箱；沒有原副本就不放 Cc
export function buildMessage(mail, original, box, pdf = null) {
  const { subject, text } = testModeText(mail, original)
  const body = ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrapped(utf8(text.replaceAll('\n', '\r\n')))]
  const head = [`To: ${box}`, ...(original.cc.length ? [`Cc: ${box}`] : []), `Subject: ${encodeHeader(subject)}`, 'MIME-Version: 1.0']
  if (!pdf) return { subject, text, raw: [...head, ...body].join('\r\n') }
  const line = `dm-${crypto.randomUUID()}` // 每封都不同，內文沒辦法假裝成分隔線
  return {
    subject,
    text,
    raw: [
      ...head, `Content-Type: multipart/mixed; boundary="${line}"`, '',
      `--${line}`, ...body,
      `--${line}`, 'Content-Type: application/pdf', 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; ${fileNameParams(pdf.fileName)}`, '', wrapped(pdf.bytes),
      `--${line}--`, '',
    ].join('\r\n'),
  }
}

// ── 寄出前最後檢查：把成品拆開，看實際會寄給誰（INV-2）──

const OTHER_HEADERS = /^(bcc|reply-to|sender|from|return-path|errors-to|.*-to|resent-.*)$/

export function recipientsOf(raw) {
  const found = { to: [], cc: [], other: [] }
  const head = raw.split(/\r?\n\r?\n/, 1)[0].replace(/\r?\n[ \t]+/g, ' ')
  for (const line of head.split(/\r?\n/)) {
    const i = line.indexOf(':')
    const name = line.slice(0, i).trim().toLowerCase()
    const key = name === 'to' || name === 'cc' ? name : OTHER_HEADERS.test(name) ? 'other' : null
    if (!key) continue
    const value = line.slice(i + 1).trim()
    found[key].push(...(value.match(/[^\s<>,;:"()]+@[^\s<>,;:"()]+/g) ?? (value ? [value] : [])))
  }
  return found
}

// 只有測試信箱，而且剛好一個收件人、最多一個副本，才放行
export function onlyTo(raw, box) {
  if (!oneMailbox(box)) return false
  const { to, cc, other } = recipientsOf(raw)
  return to.length === 1 && cc.length <= 1 && other.length === 0 && [...to, ...cc].every((a) => a === box)
}
