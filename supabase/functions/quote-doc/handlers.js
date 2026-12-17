// 後端函式 quote-doc：報價單的資料與存檔（步驟 6-b；設計 A-098「技術」）。
// 三個動作：
//   view       看某一版的客戶版報價資料與版本清單（同公司的人都能看，W07 唯讀身分也能看）
//   prepare    按「寄出」的第一步：帶入單號、報價日、有效期限（6-a 的資料庫函式），回傳帶入後的報價資料
//   save_files 收瀏覽器產生的 PDF 與 docx，自己算 sha256、存進 quotes 儲存區、記進 quotes.files
// 寄信（send）在 6-c 加。規則：QUOTE-01、QUOTE-06、TECH-02、APV-01、APV-08、PERM-02、PERM-03、CORE-03、CORE-05
import { QuoteDataError } from './data.js'
import { buildCustomerQuote } from './doc.js'

const ACTIONS = new Set(['view', 'prepare', 'save_files'])
const MAX_FILE = 3 * 1024 * 1024 // 和寄信出口收的 PDF 上限一樣（_shared/mail/checks.js 的 MAX_PDF）
const FILE_KINDS = [
  { kind: 'pdf', type: 'application/pdf', magic: [0x25, 0x50, 0x44, 0x46, 0x2d], label: 'PDF' }, // %PDF-
  { kind: 'docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: [0x50, 0x4b, 0x03, 0x04], label: 'docx' }, // zip
]

const response = (status, body) => ({ status, body })
const problem = (status, error) => response(status, { ok: false, error })
const isOwner = (who, caseRow) => caseRow.owner_person_id === who.person.id && ['sales', 'manager'].includes(who.role)

// 版本清單只放畫面要的欄位，不放摘要（摘要有成本、底價，QUOTE-01）
const versionOf = (q) => ({
  id: q.id, version_no: q.version_no, status: q.status, quote_no: q.quote_no ?? null, quote_date: q.quote_date ?? null,
  valid_until: q.valid_until ?? null, sent_on: q.sent_on ?? null, files: q.files ?? null,
})

export async function handleQuoteDoc(db, token, args) {
  if (!token) return problem(401, '請先登入')
  if (!ACTIONS.has(args?.action) || typeof args.case_no !== 'string' || !args.case_no.trim()) {
    return problem(400, '請提供案件編號及支援的報價單操作')
  }
  try {
    const who = await db.whoami(token)
    if (!who?.person?.id || !who.client?.code) return problem(403, '請先登入或在頁首選身分')
    // PERM-02：只找目前身分公司的案件
    const caseRow = await db.readCase(token, args.case_no.trim(), who.client.code)
    if (!caseRow || caseRow.client_code !== who.client.code) return problem(404, '找不到這個案件')
    if (args.action !== 'view' && !isOwner(who, caseRow)) return problem(403, '只有這個案件的負責業務可以寄出報價')

    const quotes = await db.readQuotes(token, caseRow)
    const quote = args.quote_id ? quotes.find((q) => q.id === args.quote_id) : quotes[0]
    if (!quote) return problem(404, args.quote_id ? '找不到這一版報價' : '這個案件還沒有報價，請先到試算畫面試算')

    if (args.action === 'view') return await view(db, token, caseRow, quotes, quote)
    if (args.action === 'prepare') return await prepare(db, token, caseRow, quote)
    return await saveFiles(db, token, who, caseRow, quote, args)
  } catch (error) {
    if (error instanceof QuoteDataError) {
      if (error.status === 401) return problem(401, '登入已失效，請重新登入')
      // 資料庫函式擋下時的說明是寫給業務看的白話（不含規則編號），直接傳給畫面
      if (error.code === '42501') return problem(403, error.message || '目前身分沒有權限操作這個報價')
      if (['55000', '40001', '22023', '54000'].includes(error.code)) return problem(409, error.message)
    }
    console.error('quote-doc 讀取或寫入失敗', error)
    return problem(500, '報價單處理失敗，請稍後再試')
  }
}

async function documentOf(db, token, caseRow, quote) {
  const sources = await db.readSources(token, caseRow, quote)
  const document = buildCustomerQuote({
    quote, calc: sources.calc, config: sources.config, requirement: sources.requirement,
    client: sources.client, caseRow, owner: sources.owner, lockedAt: sources.lockedAt,
  })
  return { document, baseDate: sources.baseDate }
}

async function view(db, token, caseRow, quotes, quote) {
  const { document } = await documentOf(db, token, caseRow, quote)
  return response(200, { ok: true, quote: versionOf(quote), versions: quotes.map(versionOf), document })
}

// QUOTE-03、QUOTE-05（設計 R-7）：先確認報價資料產生得出來（範圍、月費、有效天數），才寫入單號；
// 資料庫函式再確認是負責業務、已核准、還沒寄出（APV-01），同一天重按沿用同一個單號。
async function prepare(db, token, caseRow, quote) {
  const before = await documentOf(db, token, caseRow, quote)
  if (!before.document.ok) return problem(409, before.document.error.reason)
  await db.prepare(token, quote.id)
  const fresh = (await db.readQuotes(token, caseRow)).find((q) => q.id === quote.id)
  const { document } = await documentOf(db, token, caseRow, fresh)
  if (!document.ok) return problem(409, document.error.reason)
  return response(200, { ok: true, quote: versionOf(fresh), document })
}

// QUOTE-06、TECH-02、APV-08（設計 R-8、INV-1）：檔案由瀏覽器依帶入單號後的報價資料產生，後端只檢查與存檔。
// 檢查：負責業務、已核准、今天已帶入單號；PDF 開頭是 %PDF-、docx 是 zip、都不超過 3MB。
// 雜湊值自己算；兩個檔都存好才記進資料庫，所以資料庫記的雜湊值一定是儲存區裡的檔。
// 這一版已經記過同一個單號的檔（例如寄信失敗後重按寄出）：沿用已存的檔，不覆蓋。docx 每次產生的位元組不同
// （docx 套件寫入產生時間），覆蓋後若記錄失敗，資料庫的雜湊值就會對不上儲存區的檔（INV-1；A-103 審查）。
async function saveFiles(db, token, who, caseRow, quote, args) {
  if (quote.status === 'sent') return problem(409, '這一版已經寄出了，檔案不能再換')
  if (quote.status !== 'approved') return problem(409, '這一版還沒有核准完成，不能產生寄出用的報價單')
  const { baseDate } = await documentOf(db, token, caseRow, quote)
  if (!quote.quote_no || !quote.valid_until || quote.quote_date !== baseDate) {
    return problem(409, '請先按寄出，帶入今天的單號、報價日與有效期限')
  }

  const pathOf = (kind) => `${caseRow.client_code}/${caseRow.case_no}/v${quote.version_no}/${quote.quote_no}.${kind}`
  if (FILE_KINDS.every((spec) => quote.files?.[spec.kind]?.path === pathOf(spec.kind))) {
    return response(200, { ok: true, quote_id: quote.id, files: quote.files, reused: true })
  }

  const files = []
  for (const spec of FILE_KINDS) {
    const bytes = args[spec.kind]
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) return problem(400, `缺少報價單的 ${spec.label} 檔`)
    if (bytes.length > MAX_FILE) return problem(400, `報價單的 ${spec.label} 檔超過 3MB`)
    if (!spec.magic.every((b, i) => bytes[i] === b)) return problem(400, `上傳的不是 ${spec.label} 檔`)
    files.push({ ...spec, bytes, path: pathOf(spec.kind) })
  }

  const record = {}
  for (const file of files) {
    await db.upload(file.path, file.bytes, file.type)
    record[file.kind] = { path: file.path, sha256: await sha256(file.bytes) }
  }
  const saved = await db.recordFiles({ p_actor: who.person.id, p_quote_id: quote.id, p_files: record })
  return response(200, { ok: true, quote_id: saved.quote_id, files: saved.files })
}

async function sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('')
}
