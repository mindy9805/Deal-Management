// 回信對回案件、能不能回填（步驟 9 R-1、R-4、R-5、R-9；EXT-01、INT-03、INT-10、SEC-03、DEMO-01）。純程式。

// 追問信主旨的固定字句（followup-manage/rules.js）
export const FOLLOWUP_PHRASES = ['想再跟您確認幾件事', '再請協助確認待補資料']
const CLOSED = ['已成交', '未成交結案']
export const isClosed = (caseRow) => CLOSED.includes(caseRow.status)

// 完整的案件編號：前後不能還接著英數或連字號
export function hasCaseNo(subject, caseNo) {
  const at = String(subject ?? '').indexOf(caseNo)
  if (!caseNo || at < 0) return false
  const before = subject[at - 1] ?? ''
  const after = subject[at + caseNo.length] ?? ''
  return !/[A-Za-z0-9-]/.test(before) && !/[A-Za-z0-9-]/.test(after)
}

// threads：這家公司追問信的郵件串 → 案件；otherThreads：別種信、別家公司的郵件串（主旨比對不能用它）
export function findCase(mail, { threads, otherThreads, cases }) {
  const byThread = threads.get(mail.threadId)
  if (byThread) return cases.find((c) => c.id === byThread) ?? null
  if (otherThreads.has(mail.threadId)) return null
  if (!FOLLOWUP_PHRASES.some((p) => String(mail.subject ?? '').includes(p))) return null
  const named = cases.filter((c) => hasCaseNo(mail.subject, c.case_no))
  return named.length === 1 ? named[0] : null // 主旨帶兩個案件編號就不猜
}

// 這封要怎麼處理。noise 是 parseEmail 的 'auto_reply'／'newsletter'
export function classify({ caseRow, sender, body, noise, testMailbox }) {
  const from = String(sender ?? '').toLowerCase()
  if (/^(mailer-daemon|postmaster)@/.test(from)) return { status: 'ignored', reason: '退信通知' }
  if (isClosed(caseRow)) return { status: 'ignored', reason: '案件已結案' } // STG-02：結案後連備註都不寫
  if (noise === 'auto_reply') return { status: 'auto_reply', reason: '自動回覆，不算客戶已回覆' }
  if (noise === 'newsletter') return { status: 'ignored', reason: '電子報' }
  const allowed = [caseRow.contact_email, testMailbox].filter(Boolean).map((e) => e.toLowerCase())
  if (!from || !allowed.includes(from)) return { status: 'needs_confirm', reason: '寄件人不是案件窗口信箱，請到寄信帳號看信確認' }
  if (!body) return { status: 'needs_confirm', reason: '去掉引用的舊內容後沒有新的文字，請到寄信帳號看信' }
  return { status: 'saved', reason: null }
}

// 回信日期（相對日期換算與「已回覆日期」用）：實際收信日，不早於追問寄出日、不晚於基準日（CORE-05）
export function replyDate(received, sentOn, baseDate) {
  const later = sentOn && received < sentOn ? sentOn : received
  return later > baseDate ? baseDate : later
}

// SEC-03：Gmail 判定寄件網域是冒用的。只認最上面那一行 Gmail 自己加的驗證結果（寄件者偽造的會排在下面）
export function spoofed(bytes) {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 32_000)).split(/\r?\n\r?\n/)[0]
  const first = head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/).find((line) => /^Authentication-Results:\s*mx\.google\.com/i.test(line))
  return /\bdmarc=fail\b/i.test(first ?? '')
}

export function taipei(ms) {
  const iso = new Date(ms + 8 * 3600e3).toISOString()
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) }
}
