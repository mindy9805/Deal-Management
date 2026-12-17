// 信件（.eml）：解碼內文、從轉寄區塊挖出客戶原文（INT-01；設計 R-2）。純程式，不連網路、不加套件。
// 轉寄信的寄件人、日期、主旨、內文一律用客戶原信的，因為相對日期以客戶說話那天為準（REQ-05）。
import { ReadError, decodeText, hm, tidy, ymd } from './bytes.js'
import { noiseOf } from './noise.js'

// 信件結構先用「一個位元組＝一個字」處理，內容才照各段的編碼解
const toRaw = (bytes) => {
  let s = ''
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return s
}
const toBytes = (raw) => Uint8Array.from(raw, (c) => c.charCodeAt(0))
const broken = () => new ReadError('decode', '信件內文解不開，檔案可能損壞')

function fromBase64(raw) {
  try {
    return atob(raw.replace(/\s+/g, ''))
  } catch {
    throw broken()
  }
}
const fromQuoted = (raw) => raw.replace(/=[ \t]*\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))

// 標頭裡的 =?utf-8?b?…?=。相鄰、同編碼的兩段先接起來再解，一個字可能被切在兩段中間
function headerText(raw) {
  const parts = []
  let last = 0
  const add = (charset, data) => {
    const prev = parts.at(-1)
    if (prev && prev.charset === charset) prev.data += data
    else parts.push({ charset, data })
  }
  for (const m of raw.matchAll(/=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi)) {
    const between = raw.slice(last, m.index)
    if (between.trim() || (last === 0 && between)) add('', between) // 兩段編碼之間的空白不算內容
    add(m[1].toLowerCase(), m[2].toLowerCase() === 'b' ? fromBase64(m[3]) : fromQuoted(m[3].replace(/_/g, ' ')))
    last = m.index + m[0].length
  }
  add('', raw.slice(last))
  return parts.map((p) => decodeText(toBytes(p.data), p.charset)).join('').trim()
}

// 一段信件 → 標頭與內文
function split(raw) {
  const gap = raw.match(/\r?\n\r?\n/)
  const head = gap ? raw.slice(0, gap.index) : raw
  const headers = {}
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = line.match(/^([!-9;-~]+):\s*(.*)$/)
    if (m) headers[m[1].toLowerCase()] ??= m[2]
  }
  return { headers, body: gap ? raw.slice(gap.index + gap[0].length) : '' }
}

const param = (value, name) => value.match(new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i'))?.slice(1).find((v) => v !== undefined)

// 找純文字那一段；附件與網頁版不取。沒有就回 null
function plainText(raw, depth = 0) {
  const { headers, body } = split(raw)
  const type = headers['content-type'] ?? 'text/plain'
  if (/^attachment/i.test(headers['content-disposition'] ?? '')) return null
  if (/^multipart\//i.test(type)) {
    const boundary = param(type, 'boundary')
    if (!boundary || depth > 8) return null
    // 只認這一層自己的分隔線；裡面可能還有另一層多段
    for (const piece of `\n${body}`.split(`\n--${boundary}`).slice(1)) {
      if (piece.startsWith('--')) break // 結尾記號
      const text = plainText(piece.replace(/^[ \t]*\r?\n/, ''), depth + 1)
      if (text !== null) return text
    }
    return null
  }
  if (!/^text\/plain/i.test(type)) return null
  const encoding = (headers['content-transfer-encoding'] ?? '').trim().toLowerCase()
  const data = encoding === 'base64' ? fromBase64(body) : encoding === 'quoted-printable' ? fromQuoted(body) : body
  return decodeText(toBytes(data), param(type, 'charset'))
}

// 「王先生 <a@b>」或「a@b」→ { name, email }
function address(full) {
  const text = full.slice(0, 1000) // 寄件人不會更長；太長的會讓比對很慢
  const email = (text.match(/<([^<>\s]+@[^<>\s]+)>/) ?? text.match(/([^\s<>"'（(]+@[^\s<>"'）),;]+)/))?.[1]
  if (!email) return null
  const name = text.split(/[<[]/)[0].replace(/["']/g, '').trim()
  return { name: name && !name.includes('@') ? name : null, email: email.toLowerCase() }
}

export function isOwn(email, ownDomain) {
  const host = email.split('@').pop().toLowerCase()
  const own = ownDomain.replace(/^@/, '').toLowerCase()
  return host === own || host.endsWith(`.${own}`)
}

// 信頭的日期（一定帶時區）→ 台灣時間
function headerDate(value) {
  const t = /[+-]\d{4}|\b(GMT|UT|UTC)\b/.test(value) ? Date.parse(value.replace(/\([^)]*\)/g, '').trim()) : NaN
  if (Number.isNaN(t)) return null
  const iso = new Date(t + 8 * 3600e3).toISOString()
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

// 轉寄區塊裡的日期（沒寫時區，就是轉寄的同事看到的台灣時間）
function blockDate(value) {
  const zh = value.match(/(\d{4})\s*[年/-]\s*(\d{1,2})\s*[月/-]\s*(\d{1,2})/)
  const en = value.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/)
  const clock = value.match(/(上午|下午|晚上|中午|凌晨)?\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?/i)
  const date = zh ? ymd(zh[1], zh[2], zh[3]) : en ? ymd(en[3], MONTHS.indexOf(en[1].toLowerCase()) + 1, en[2]) : null
  if (!date || !clock) return null
  const half = clock[1] ?? clock[4]?.toUpperCase()
  const pm = ['下午', '晚上', '中午', 'PM'].includes(half)
  const time = hm(half ? (Number(clock[2]) % 12) + (pm ? 12 : 0) : clock[2], clock[3])
  return time && { date, time }
}

const BLOCK = /^[ \t]*-{2,}[ \t]*(?:轉寄的?郵件|Forwarded message)[ \t]*-{2,}[ \t]*$/gim
const FIELD = { 寄件者: 'from', 寄件人: 'from', from: 'from', 日期: 'date', 寄件日期: 'date', date: 'date', sent: 'date', 主旨: 'subject', subject: 'subject' }

// 內文裡每一個轉寄區塊：寄件人、日期、主旨、後面的內文、前面的話
// 只看前 20 個區塊、每個區塊的標頭只看前 4000 字，怪檔案才不會用光 CPU 時間（TECH-03）
function forwards(text) {
  return [...text.matchAll(BLOCK)].slice(0, 20).flatMap((m) => {
    const rest = text.slice(m.index + m[0].length).replace(/^\n+/, '')
    const end = rest.slice(0, 4000).search(/\n\n/)
    const fields = {}
    for (const line of (end < 0 ? rest : rest.slice(0, end)).split('\n')) {
      const f = line.match(/^\s*([^:：]{2,8})[:：]\s*(.*)$/)
      const key = f && FIELD[f[1].trim().toLowerCase()]
      if (key) fields[key] ??= f[2].trim()
    }
    const from = address(fields.from ?? '')
    return from ? [{ from, date: fields.date ?? '', subject: fields.subject ?? '', body: end < 0 ? '' : tidy(rest.slice(end)), note: tidy(text.slice(0, m.index)) }] : []
  })
}

// 所有收件人的信箱：判斷這封信是寄給哪家的（INT-06）
const recipients = (headers) => [...new Set(`${headers.to ?? ''},${headers.cc ?? ''}`.toLowerCase().split(/[\s<>"',;:()]+/).filter((v) => /.@./.test(v)))]

// 回傳 { ok, kind, date, time, content, noise }，或 { ok: false, error: { code, message } }。noise 見 noise.js
export function parseEmail(bytes, { ownDomain }) {
  try {
    const raw = toRaw(bytes)
    const { headers } = split(raw)
    const sender = address(headerText(headers.from ?? ''))
    if (!sender) throw new ReadError('not_email', '這不是一封完整的信（找不到寄件人）')
    const outerSubject = headerText(headers.subject ?? '')
    const sent = headerDate(headers.date ?? '')
    // 電子報不看內文：只有網頁版的也要能略過，不算讀取失敗（INT-02）
    if (noiseOf(headers, []) === 'newsletter') {
      return { ok: true, kind: 'email', date: sent?.date ?? null, time: sent?.time ?? null, content: { text: '', from: sender, subject: outerSubject }, noise: 'newsletter' }
    }
    const body = plainText(raw)
    const text = body === null ? '' : tidy(body)
    if (!text) throw new ReadError('no_text', '信裡沒有純文字內容')

    const own = isOwn(sender.email, ownDomain)
    const original = forwards(text).find((f) => !isOwn(f.from.email, ownDomain)) // 同事之間可能轉了好幾次
    const when = original ? blockDate(original.date) : sent
    if (!when) throw new ReadError('date', original ? '讀不到客戶原信的日期' : '讀不到信件的日期')
    if (original && !original.body) throw new ReadError('no_text', '轉寄信裡沒有客戶原文')
    const subject = original ? original.subject : outerSubject
    return {
      ok: true, kind: 'email', ...when, noise: noiseOf(headers, [outerSubject, subject]),
      content: {
        text: original ? original.body : text,
        from: original ? original.from : own ? null : sender,
        subject,
        to: recipients(headers),
        sent_at: sent && `${sent.date} ${sent.time}`, // 這個檔案寄出的時間；轉寄信是轉寄的時間，重複時留較早的（INT-02）
        forward_note: original?.note || null,
        forwarded_by: original || own ? sender : null,
        missing_original: own && !original, // 找不到客戶原文：之後進待指定歸戶
      },
    }
  } catch (e) {
    if (e instanceof ReadError) return { ok: false, error: { code: e.code, message: e.message } }
    throw e
  }
}
