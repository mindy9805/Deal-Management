// 後端函式 quote-doc：報價單的資料、掃描、送核、存檔與寄出（步驟 6-b、6-c；設計 A-098「技術」、A-104 的變更）。
// 五個動作：
//   view       看某一版的客戶版報價資料與版本清單（同公司的人都能看，W07 唯讀身分也能看）；
//              負責業務另外拿到寄前掃描結果與報價信預覽（6-c）
//   submit     送核：先掃描，通過才呼叫既有的 submit_quote（6-c，R-12）
//   prepare    按「寄出」的第一步：先掃描，再帶入單號、報價日、有效期限（6-a 的資料庫函式），回傳帶入後的報價資料
//   save_files 收瀏覽器產生的 PDF 與 docx，自己算 sha256、存進 quotes 儲存區、記進 quotes.files
//   send       再掃描一次 → 經唯一寄信出口寄出 → 記下已寄出、寄出日與寄信紀錄（6-c，R-9）
// 規則：QUOTE-01、QUOTE-06、TECH-02、APV-01、APV-05、APV-08、FLOW-03、FUP-08、SEC-04、PERM-02、PERM-03、CORE-03、CORE-05、NFR-04
import { QuoteDataError } from './data.js'
import { buildCustomerQuote, quoteMailOf, scanLines } from './doc.js'

const ACTIONS = new Set(['view', 'submit', 'prepare', 'save_files', 'send'])
// 寄前掃描只看這兩類：內部資料、其他案件的資料（QUOTE-01、SEC-04）。其他問題（還沒核准、沒有窗口信箱）由按鈕狀態與寄信時處理
const SCAN_CODES = new Set(['internal_data', 'other_case_data'])
const SCAN_SUBJECT = '報價單內容'
// 這一版已有寄送中或已寄出的寄信紀錄（寄信出口的 R-7）：單號、報價日與檔案都不能再換，客戶收到的就是那一份（INV-1、APV-08）
const PENDING = new Set(['already_sent', 'send_unknown'])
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
  id: q.id, version_no: q.version_no, status: q.status, approval_level: q.approval_level ?? null, quote_no: q.quote_no ?? null, quote_date: q.quote_date ?? null,
  valid_until: q.valid_until ?? null, sent_on: q.sent_on ?? null, files: q.files ?? null,
})

// mail：唯一寄信出口的 { previewMail, sendMail }（_shared/mail/index.js；測試換成假的）。報價信只經過它寄（NFR-04）
export async function handleQuoteDoc(db, token, args, mail) {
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
    if (args.action !== 'view' && !isOwner(who, caseRow)) {
      return problem(403, args.action === 'submit' ? '只有這個案件的負責業務可以送核' : '只有這個案件的負責業務可以寄出報價')
    }

    const quotes = await db.readQuotes(token, caseRow)
    const quote = args.quote_id ? quotes.find((q) => q.id === args.quote_id) : quotes[0]
    if (!quote) return problem(404, args.quote_id ? '找不到這一版報價' : '這個案件還沒有報價，請先到試算畫面試算')

    const ctx = { db, token, who, caseRow, mail }
    if (args.action === 'view') return await view(ctx, quotes, quote)
    if (args.action === 'submit') return await submit(ctx, quote)
    if (args.action === 'prepare') return await prepare(ctx, quote)
    if (args.action === 'send') return await send(ctx, quote)
    return await saveFiles(ctx, quote, args)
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

// QUOTE-01、SEC-04（設計 R-6；A-104）：寄前掃描。報價單每一欄與報價信本身，都交給寄信出口的 previewMail，
// 用和寄信時完全相同的規則查內部用詞、本案內部金額、他案的客戶名稱、編號與金額。
// previewMail 只讓負責業務用（PERM-03），所以只有負責業務呼叫這裡。掃描沒做完不算通過。
async function scanOf({ token, mail }, quote, document) {
  if (!document.ok) return { ok: false, items: [{ code: 'document', message: `報價資料產生不了：${document.error.reason}` }] }
  const lines = scanLines(document.data)
  const letter = quoteMailOf(document.data)
  const ask = (subject, text) => mail.previewMail({ kind: 'quote', token, refId: quote.id, subject, text })
  const [onDoc, onMail] = await Promise.all([ask(SCAN_SUBJECT, lines.map((l) => l.text).join('\n')), ask(letter.subject, letter.text)])
  const unfinished = [onDoc, onMail].find((r) => !Array.isArray(r?.problems))
  if (unfinished) {
    return { ok: false, items: [{ code: 'scan_unfinished', message: `掃描沒有完成：${unfinished?.message ?? '寄信出口沒有回應'}` }], preview: null }
  }
  // 訊息裡的「內文第 N 行」換成報價單的哪一欄；報價信的問題前面註明「報價信的」
  const onDocItems = onDoc.problems.filter((p) => SCAN_CODES.has(p.code)).map((p) => ({
    code: p.code,
    message: p.message.replace(/^內文第 (\d+) 行/, (all, n) => (lines[n - 1] ? `報價單的「${lines[n - 1].label}」` : all)),
  }))
  const onMailItems = onMail.problems.filter((p) => SCAN_CODES.has(p.code)).map((p) => ({ code: p.code, message: `報價信的${p.message}` }))
  const items = [...onDocItems, ...onMailItems]
  return { ok: items.length === 0, items, preview: onMail }
}

// 檔案的存放位置：<公司代碼>/<案件編號>/v<版本>/<單號>.<副檔名>（QUOTE-06）
const filePath = (caseRow, quote, kind) => `${caseRow.client_code}/${caseRow.case_no}/v${quote.version_no}/${quote.quote_no}.${kind}`

// 寄信出口預覽回的「已經寄過」「結果不明」（設計 R-9；A-104 結果審查 #1）
const pendingOf = (preview) => (PENDING.has(preview?.code) ? preview.code : null)
async function pendingMail({ token, mail }, quote) {
  return pendingOf(await mail.previewMail({ kind: 'quote', token, refId: quote.id, subject: SCAN_SUBJECT, text: SCAN_SUBJECT }))
}
const pendingProblem = (code) => (code === 'already_sent'
  ? response(409, { ok: false, code, error: '這一版的報價信已經寄出了，只差寄出紀錄。請按「補完寄出紀錄」，不要重新產生單號與檔案' })
  : response(409, { ok: false, code, unknown: true, error: '這封報價信上次的結果還不確定。先不要再寄，請系統管理員查寄件備份' }))

const scanFailed = (scan) => response(409, { ok: false, error: `寄前掃描沒有通過：${scan.items.map((p) => p.message).join('；')}`, scan: publicScan(scan) })
const publicScan = (scan) => ({ ok: scan.ok, items: scan.items })

// R-9：確認框要的內容（收件人、副本、測試信箱模式的主旨與內文）來自寄信出口的預覽
const mailPreviewOf = (p) => (p ? {
  ok: p.ok, code: p.code ?? null, message: p.message ?? null, to: p.to ?? [], cc: p.cc ?? [], subject: p.subject ?? null, text: p.text ?? null, sentOn: p.sentOn ?? null,
} : null)

// STG-05、設計 R-13：匯入的舊報價（匯入、而且沒有試算結果）只有單號、日期與未稅金額，沒有項目明細也沒有產業設定，
// 組不出報價單預覽，也不需要：不是錯誤。匯入案件之後改價開的新版本有試算結果，不算。
const isImportedOnly = (quote) => quote.is_imported === true && !quote.calc_result_id

async function viewImported({ db, token, who, caseRow }, quotes, quote) {
  const owner = await db.readOwner(token, caseRow)
  return response(200, {
    ok: true,
    case: { case_no: caseRow.case_no, customer_name: caseRow.customer_name ?? null, stage: caseRow.stage ?? null, owner_name: owner?.name ?? null },
    can_act: isOwner(who, caseRow), // 照舊：是不是負責業務（PERM-03）；匯入的舊報價已寄出，沒有送核、寄出可做，所以不跑掃描、不預覽報價信
    quote: versionOf(quote),
    versions: quotes.map(versionOf),
    document: { ok: false, imported: true },
    scan: null,
    mail: null,
  })
}

async function view({ db, token, who, caseRow, mail }, quotes, quote) {
  if (isImportedOnly(quote)) return viewImported({ db, token, who, caseRow }, quotes, quote)
  const { document } = await documentOf(db, token, caseRow, quote)
  const canAct = isOwner(who, caseRow)
  const scan = canAct ? await scanOf({ token, mail }, quote, document) : null
  return response(200, {
    ok: true,
    case: { case_no: caseRow.case_no, customer_name: caseRow.customer_name ?? null, stage: caseRow.stage ?? null, owner_name: document.ok ? document.data.owner.name : null },
    can_act: canAct,
    quote: versionOf(quote),
    versions: quotes.map(versionOf),
    document,
    scan: scan ? publicScan(scan) : null,
    mail: scan ? mailPreviewOf(scan.preview) : null,
  })
}

// APV-01、APV-05（設計 R-12）：掃描通過才送核；資格（負責業務、草稿或退回）由既有的 submit_quote 檢查
async function submit(ctx, quote) {
  const { document } = await documentOf(ctx.db, ctx.token, ctx.caseRow, quote)
  const scan = await scanOf(ctx, quote, document)
  if (!scan.ok) return scanFailed(scan)
  await ctx.db.submit(ctx.token, quote.id)
  const fresh = (await ctx.db.readQuotes(ctx.token, ctx.caseRow)).find((q) => q.id === quote.id)
  return response(200, { ok: true, quote: versionOf(fresh) })
}

// QUOTE-03、QUOTE-05（設計 R-7）：先確認報價資料產生得出來（範圍、月費、有效天數），而且寄前掃描通過（R-6），才寫入單號；
// 資料庫函式再確認是負責業務、已核准、還沒寄出（APV-01），同一天重按沿用同一個單號。
async function prepare(ctx, quote) {
  const { db, token, caseRow } = ctx
  const before = await documentOf(db, token, caseRow, quote)
  if (!before.document.ok) return problem(409, before.document.error.reason)
  const scan = await scanOf(ctx, quote, before.document)
  const pending = pendingOf(scan.preview)
  if (pending) return pendingProblem(pending) // 信已寄出或結果不明：不換單號與報價日（INV-1）
  if (!scan.ok) return scanFailed(scan)
  await db.prepare(token, quote.id)
  const fresh = (await db.readQuotes(token, caseRow)).find((q) => q.id === quote.id)
  const { document } = await documentOf(db, token, caseRow, fresh)
  if (!document.ok) return problem(409, document.error.reason)
  return response(200, { ok: true, quote: versionOf(fresh), document })
}

// QUOTE-06、FLOW-03、APV-01、APV-08（設計 R-9、INV-1）：寄出。
//   1. 這一版已核准、今天已帶入單號、PDF 已存檔（save_files）。
//   2. 用帶入單號後的鎖定資料再掃描一次（R-6），組出主旨與內文（不放金額）。
//   3. 經唯一寄信出口 sendMail 寄出（NFR-04）：收件人、副本、附件都由它自己查，PDF 雜湊值它會重算比對。
//   4. ok 或 already_sent（上次寄出了、記錄沒寫完）：用寄信紀錄記下已寄出與寄出日（finish_quote_send）。
//      不確定有沒有寄出（unknown）：不記錄，畫面鎖住不讓再寄；其他失敗：不記寄出日（FUP-08）。
async function send(ctx, quote) {
  const { db, token, who, caseRow, mail } = ctx
  if (quote.status === 'sent') return problem(409, '這一版已經寄出了')
  if (quote.status !== 'approved') return problem(409, '這一版還沒有核准完成，不能寄出')
  // 上次寄出了、記錄沒寫完（already_sent）：只補紀錄，不再檢查今天的報價日——單號、日期與檔案就是客戶收到的那一份（A-104 審查 #1）
  const pending = await pendingMail(ctx, quote)
  if (pending === 'send_unknown') return pendingProblem(pending)
  const resume = pending === 'already_sent'
  const { document, baseDate } = await documentOf(db, token, caseRow, quote)
  if (!resume) {
    // 附件要是這個單號存的 PDF（A-104 審查 #3）
    if (!quote.quote_no || !quote.valid_until || quote.quote_date !== baseDate || quote.files?.pdf?.path !== filePath(caseRow, quote, 'pdf')) {
      return problem(409, '單號、報價日或報價單檔案還沒準備好，請重新按寄出')
    }
    if (!document.ok) return problem(409, document.error.reason)
    const scan = await scanOf(ctx, quote, document)
    if (!scan.ok) return scanFailed(scan)
  }

  const letter = document.ok ? quoteMailOf(document.data) : { subject: `報價單 ${quote.quote_no ?? ''}`.trim(), text: SCAN_SUBJECT }
  const result = await mail.sendMail({ kind: 'quote', token, refId: quote.id, subject: letter.subject, text: letter.text })
  const done = result.ok || result.code === 'already_sent'
  if (!done || !result.mailLogId || !result.sentOn) {
    if (result.code === 'already_sent') return problem(409, '這封報價信已經寄過了，但找不到寄信紀錄，請找系統管理員確認')
    return response(409, { ok: false, error: result.message ?? '報價信沒有寄出，請稍後再試', code: result.code ?? null, unknown: result.unknown === true })
  }
  try {
    await db.finish({ p_actor: who.person.id, p_quote_id: quote.id, p_mail_log_id: result.mailLogId, p_sent_on: result.sentOn })
  } catch (error) {
    // 信已經寄出，只是記錄沒寫完：照實說，避免業務以為沒寄而用別的方式再寄（A-104 審查 #4）
    console.error('quote-doc: finish failed', error?.status ?? '', error?.code ?? '')
    return response(409, {
      ok: false, sent: true, code: 'record_failed',
      error: '報價信已經寄出，但系統的寄出紀錄沒有寫完。請重新整理後按「補完寄出紀錄」，不要用別的方式再寄；還是不行請找系統管理員',
    })
  }
  const fresh = (await db.readQuotes(token, caseRow)).find((q) => q.id === quote.id)
  return response(200, { ok: true, quote: versionOf(fresh), already_sent: result.code === 'already_sent' })
}

// QUOTE-06、TECH-02、APV-08（設計 R-8、INV-1）：檔案由瀏覽器依帶入單號後的報價資料產生，後端只檢查與存檔。
// 檢查：負責業務、已核准、今天已帶入單號；PDF 開頭是 %PDF-、docx 是 zip、都不超過 3MB。
// 雜湊值自己算；兩個檔都存好才記進資料庫，所以資料庫記的雜湊值一定是儲存區裡的檔。
// 這一版已經記過同一個單號的檔（例如寄信失敗後重按寄出）：沿用已存的檔，不覆蓋。docx 每次產生的位元組不同
// （docx 套件寫入產生時間），覆蓋後若記錄失敗，資料庫的雜湊值就會對不上儲存區的檔（INV-1；A-103 審查）。
async function saveFiles(ctx, quote, args) {
  const { db, token, who, caseRow } = ctx
  if (quote.status === 'sent') return problem(409, '這一版已經寄出了，檔案不能再換')
  if (quote.status !== 'approved') return problem(409, '這一版還沒有核准完成，不能產生寄出用的報價單')
  const { baseDate } = await documentOf(db, token, caseRow, quote)
  if (!quote.quote_no || !quote.valid_until || quote.quote_date !== baseDate) {
    return problem(409, '請先按寄出，帶入今天的單號、報價日與有效期限')
  }

  const pathOf = (kind) => filePath(caseRow, quote, kind)
  if (FILE_KINDS.every((spec) => quote.files?.[spec.kind]?.path === pathOf(spec.kind))) {
    return response(200, { ok: true, quote_id: quote.id, files: quote.files, reused: true })
  }
  // 信已寄出或結果不明：不換成新的檔（A-104 審查 #1、INV-1）
  const pending = await pendingMail(ctx, quote)
  if (pending) return pendingProblem(pending)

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
