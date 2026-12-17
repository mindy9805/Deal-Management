// 唯一寄信出口：寄前檢查（m-a，T-1）。純計算，不連網路、不讀資料庫。
// 規則：FUP-02、FUP-03、FUP-08、SEC-03、SEC-04、NFR-05、QUOTE-01、QUOTE-03、QUOTE-06、APV-01、APV-08、INT-10、RPT-04、DEMO-01
// 檢查全部做完一次列出來，不是遇到第一個就停。訊息直接顯示在畫面上，所以用白話、不寫出別家是誰（INV-4）。

export const CASE_KINDS = ['followup', 'overdue', 'quote'] // 寄給客戶的信
const KINDS = [...CASE_KINDS, 'weekly_report', 'test']
const FIELDS = ['kind', 'refId', 'token', 'cronSecret', 'subject', 'text']
const MAX_PDF = 3 * 1024 * 1024 // 3MB（推論）：後端函式記憶體 256MB、每次 2 秒 CPU（TECH-03）

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const MAILBOX = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/
// 主旨會變成信件標頭：任何控制字元（含換行）都可能夾帶別的標頭
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u

const clean = (v) => String(v ?? '').trim().toLowerCase()
const filled = (v) => typeof v === 'string' && v.trim() !== ''

// 剛好一個合法信箱才回傳，否則 null。不自動修剪：設定有多餘的字，就當作沒設定好（DEMO-01）
export function oneMailbox(v) {
  return typeof v === 'string' && !CONTROL.test(v) && MAILBOX.test(v) ? v : null
}

// ── 第 1 步：只收規定的欄位（INV-3）──

export function checkInput(mail) {
  const bad = (message) => ({ ok: false, message })
  if (!mail || typeof mail !== 'object' || Array.isArray(mail)) return bad('沒有信件內容')
  const extra = Object.keys(mail).filter((k) => !FIELDS.includes(k))
  if (extra.length) return bad('傳了不能傳的欄位。收件人、副本、附件都由寄信出口自己查（見 docs/寄信出口.md）')
  if (!KINDS.includes(mail.kind)) return bad('信件種類不對')
  if (mail.kind === 'test' ? mail.refId !== undefined : !UUID.test(mail.refId ?? '')) return bad('refId 不對：要是追問、報價或週報那一筆的 id；測試信不用傳')
  if ((mail.token === undefined) === (mail.cronSecret === undefined)) return bad('token 和 cronSecret 要剛好傳一個')
  if (!filled(mail.subject) || CONTROL.test(mail.subject)) return bad('主旨要是一行文字')
  if (!filled(mail.text)) return bad('內文是空的')
  return { ok: true }
}

// ── 他案資料與內部數字的比對（SEC-04、QUOTE-01）──

// 全形半形、大小寫、空白統一後再比；中文字中間的空白拿掉
const plain = (s) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').replace(/(?<=[㐀-鿿]) (?=[㐀-鿿])/g, '').trim()

// 去掉「股份有限公司」「有限公司」的名稱（INT-04）
export const shortForm = (name) => String(name ?? '').replace(/(股份)?有限公司$/, '')

const WORD = /[a-z0-9]/
// 在一行裡找一個詞的所有位置；頭尾是英數字時，前後不能再接英數字（避免 Art 命中 party）
function* places(line, word) {
  for (let i = line.indexOf(word); i >= 0; i = line.indexOf(word, i + 1)) {
    const end = i + word.length
    if (WORD.test(word[0]) && WORD.test(line[i - 1] ?? '')) continue
    if (WORD.test(word.at(-1)) && WORD.test(line[end] ?? '')) continue
    yield [i, end]
  }
}

// 這一行有沒有別人的名稱。包在自己名稱裡的不算：本案「甲乙國際」、別家「甲乙」；反過來就算
function hasOther(line, own, others) {
  const mine = own.flatMap((w) => [...places(line, w)])
  return others.some((w) => [...places(line, w)].some(([s, e]) => !mine.some(([a, b]) => a <= s && e <= b)))
}

// 一行裡的金額：84,924、84924、8.5 萬。電話、單號、編號、信箱裡的數字不算
function amountsIn(line) {
  const text = line
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, '') // 千分位
    .replace(/(^|[^a-z])(ntd|twd|nt)(?=[\s$]*\d)/g, '$1 ') // NT$84,924、NTD84924
    .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+/g, ' ')
    .replace(/[a-z0-9]+(-[a-z0-9]+)+/g, (t) => (/[a-z]|(^|-)0/.test(t) ? ' ' : t.replaceAll('-', ' ')))
    .replace(/\d*[a-z]+[a-z0-9]*/g, ' ')
  return [...text.matchAll(/(\d+)(\.\d+)?\s*(萬)?/g)].map(([, digits, dec = '', wan]) => {
    if (digits.length > 1 && digits.startsWith('0')) return null // 電話
    return wan ? { wan: Number(digits + dec), places: Math.max(0, dec.length - 1) } : Number(dec) ? null : { value: Number(digits) } // 有小數的不是金額（金額都是整數元）
  }).filter(Boolean)
}
// 「8.5 萬」寫到小數第幾位，就四捨五入到那一位再比；「8 萬」只等於剛好 80,000
const sameAmount = (found, amount) => found.value !== undefined ? found.value === amount
  : found.places ? Math.abs(amount / 10000 - found.wan) <= 0.5 / 10 ** found.places + 1e-9 : amount === found.wan * 10000
const hasAmount = (found, amounts, skip) => found.some((f) => amounts.some((a) => sameAmount(f, a)) && !skip.some((a) => sameAmount(f, a)))

// 主旨（第 0 行）與內文每一行
const eachLine = (subject, text) => [{ where: '主旨', raw: subject }, ...text.split(/\r\n|\r|\n/).map((raw, i) => ({ where: `內文第 ${i + 1} 行`, raw }))]
  .map((l) => ({ ...l, line: plain(l.raw) }))

export function findOtherCaseData(subject, text, d) {
  const words = (list) => [...new Set(list.filter(filled).map(plain))]
  const own = words([...d.ownNames, ...d.ownCaseNos])
  const names = words(d.otherNames)
  const aliases = words(d.otherAliases)
  // 兩個字以下的別名與簡稱只比主旨，免得擋掉「早安」這類問候（Q-059-2）；客戶的全名再短都比
  const longAliases = aliases.filter((w) => [...w].length > 2)
  const caseNos = words(d.otherCaseNos)
  const amounts = d.otherAmounts.filter((a) => a >= 10000) // 5 位數以上才比
  const problems = []
  for (const { where, line } of eachLine(subject, text)) {
    const add = (what) => problems.push({ code: 'other_case_data', message: `${where}出現其他案件的${what}（SEC-04）` })
    if (hasOther(line, own, [...names, ...(where === '主旨' ? aliases : longAliases)])) add('客戶名稱')
    if (hasOther(line, own, caseNos)) add('案件編號')
    if (hasAmount(amountsIn(line), amounts, d.ownAmounts)) add('金額')
  }
  return problems
}

const INTERNAL_WORDS = ['成本', '管理費', '毛利', '底價', '議價', '核准層級'] // QUOTE-01

function findInternalData(subject, text, d) {
  const amounts = d.internalAmounts.filter((a) => a >= 1000)
  const problems = []
  for (const { where, line } of eachLine(subject, text)) {
    const word = INTERNAL_WORDS.find((w) => line.includes(w))
    if (word) problems.push({ code: 'internal_data', message: `${where}出現內部資料「${word}」，不能給客戶看（QUOTE-01）` })
    else if (hasAmount(amountsIn(line), amounts, d.allowedAmounts)) problems.push({ code: 'internal_data', message: `${where}出現試算的內部金額，不能給客戶看（QUOTE-01）` })
  }
  return problems
}

// ── 附件：只有報價信有，路徑與雜湊值以資料庫為準（QUOTE-06、APV-08）──

function attachmentOk(a, folder) {
  if (!a?.bytes || a.bytes.length > MAX_PDF) return false
  const parts = String(a.path).split('/')
  if (!a.path.startsWith(`${folder}/`) || /[\\%]/.test(a.path) || CONTROL.test(a.path) || parts.some((p) => p === '' || p === '.' || p === '..')) return false
  if (new TextDecoder('latin1').decode(a.bytes.subarray(0, 5)) !== '%PDF-') return false
  return a.actualSha256 === clean(a.sha256)
}

// ── 第 4 步：全部檢查（權限已經在前一步確認過）──

export function checkMail(mail, d) {
  const { kind, subject, text } = mail
  const isCase = CASE_KINDS.includes(kind)

  // 重複寄（R-7）：已經寄過或結果不明時，其他問題都不重要，只回這一個
  const resend = kind === 'weekly_report' && !d.system // 業務主管按「重寄」
  if (d.log?.status === 'sending') return [{ code: 'send_unknown', message: '這封信正在寄，或上次的結果還不確定。先不要再寄，請 Mindy 查寄件備份（FUP-08）' }]
  const refSent = kind === 'quote' ? ['sent'] : isCase ? ['sent', 'replied'] : []
  if (!resend && (d.log?.status === 'sent' || refSent.includes(d.ref?.status))) return [{ code: 'already_sent', message: '這封信已經寄過了' }]

  const problems = []
  const add = (code, message) => problems.push({ code, message })

  if (kind !== 'quote' && isCase && d.ref.kind !== kind) add('bad_input', '信件種類和這一筆追問不符')

  if (isCase) {
    if (!d.owner?.active || !oneMailbox(d.owner.email)) add('no_owner', '還沒有在職的負責業務，請業務主管先指派（FUP-02）')
    const contact = clean(d.caseRow.contact_email)
    // 有已確認的需求單才比；待確認版本裡的新信箱不採用，要業務確認（SEC-03）
    const differs = d.confirmedContact !== undefined && clean(d.confirmedContact) !== contact
    if (differs || (contact && !oneMailbox(contact))) add('recipient_mismatch', '案件登記的窗口信箱，和已確認的需求單不一樣或格式不對。請先確認窗口（FUP-02、SEC-03）')
    else if (kind === 'quote' && !contact) add('no_contact', '這個案件沒有窗口信箱，報價單不能寄（FUP-02）')
    if (kind !== 'quote' && !subject.includes(d.caseRow.case_no)) add('subject_missing_case_no', `主旨要有案件編號 ${d.caseRow.case_no}（INT-10）`)
  } else if (!d.managers.length) add('no_manager', '這家公司沒有在職的業務主管，不知道要寄給誰（RPT-04）')

  problems.push(...findOtherCaseData(subject, text, d))
  if (isCase) problems.push(...findInternalData(subject, text, d))

  if (kind === 'quote') {
    const q = d.ref
    if (q.status !== 'approved') add('quote_not_approved', '報價還沒有核准完成，不能寄（APV-01）')
    else if (!d.preview) { // 預覽時 PDF 還沒產生（APV-08：按寄出時才帶入報價日與單號）
      const ready = filled(q.quote_no) && q.valid_until && q.quote_date === d.settings?.base_date && q.files?.pdf?.path && q.files.pdf.sha256
      if (!ready) add('quote_not_ready', '單號、報價日、有效期限或 PDF 還沒準備好，或報價日不是今天（QUOTE-03、APV-08）')
      else if (!attachmentOk(d.attachment, `${d.clientCode}/${d.caseRow.case_no}`)) add('attachment_invalid', '報價單 PDF 不對：位置、內容或大小不符合，請重新產生（APV-08）')
    }
  }

  if (!oneMailbox(d.settings?.test_mailbox)) add('test_mailbox_invalid', '測試信箱沒設定好（要剛好一個信箱），請找 Mindy（DEMO-01）')
  if (d.settings?.test_mode !== true) add('test_mode_off', '測試信箱模式沒有開著，所以不寄，請找 Mindy（DEMO-01）')
  return problems
}
