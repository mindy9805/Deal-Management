// 既有案件匯入：把案件追蹤表的每一列轉成「案件＋追問＋報價＋核准」（e-2a）。
// 規則：STG-05（照追蹤表匯入、核准標「匯入，無明細」、記來源檔名與列號）、STG-02（未成交原因）、
//       STG-04（未送核不補核准）、INT-05（匯入的是既有案件）、CORE-03（金額照原值，不計算）、NFR-01（日期不經過時區）。
// 純函式：不讀檔、不連資料庫。讀檔與寫入在 run.js（e-2c'）。
// 到期日（FUP-04）與有效期限（QUOTE-03）不在這裡算，寫入時呼叫正常流程的同一個函式（e-2f）。
//
// 輸入 book：{ 分頁名稱: [{ row, values: [A 欄, B 欄, …] }] }（和 tests/helpers/read-xlsx.js 的 toBook、SheetJS 一樣）
// 輸入 clients：[{ code, name }]；people：[{ client_code, name, system_role }]（從資料庫讀，和人員名單一致）
// 輸出：{ ok, errors, warnings, cases }。有任何錯誤時 ok 為 false、cases 為空：整份不匯（組內決定 Q5）。

export const SHEET = '案件追蹤'
export const HEADER_ROW = 2

// 追蹤表 A～R 欄的欄名；第 2 列要完全一樣，不一樣就是格式錯誤
export const HEADERS = [
  '案件編號', '試用客戶', '客戶名稱', '窗口姓名', '窗口信箱', '負責業務', '階段', '狀態', '建立日', '最後更新日',
  '追問寄出日', '追問回覆日', '報價單號', '報價寄出日', '報價金額（未稅）', '毛利率', '核准狀態', '備註',
]
const COL = Object.fromEntries(HEADERS.map((h, i) => [h, i]))

// 系統選項（和資料庫 cases 的檢查一致；STG-01、STG-02）
const STAGES = ['可行性評估', '提案', '範圍確認', '議價', '簽約']
const STATUSES = ['進行中', '待補資料', '已成交', '未成交結案']

// 追蹤表「核准狀態」→ 要補的核准紀錄（STG-05；組內決定 Q8）。未送核不補，違規偵測才抓得到（STG-04、APV-01）
const APPROVAL_STEPS = {
  全部核准: ['manager', 'gm'],
  業務主管已核准: ['manager'],
  未送核: [],
}
// 核准人、時間不詳，不掛任何人的名字（APV-08）
export const APPROVAL_REASON = '匯入，無明細'

// 只認這個固定開頭（組內決定 Q6）
const CLOSE_REASON_PREFIX = '未成交原因：'

const letter = (i) => String.fromCharCode(65 + i)
const text = (v) => (v === null || v === undefined ? '' : String(v).trim())

// Excel 日期序號 → 'YYYY-MM-DD'。用 UTC 算整數天數，不受電腦時區影響（NFR-01）。
// 空白 → null；看不懂（文字、帶時間的序號）→ undefined，由呼叫端列錯誤。
export function excelDate(v) {
  const s = text(v)
  if (s === '') return null
  if (/^\d+$/.test(s)) {
    const n = Number(s)
    if (n < 1) return undefined
    return new Date(Date.UTC(1899, 11, 30) + n * 86400000).toISOString().slice(0, 10)
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00Z`)
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : undefined
  }
  return undefined
}

export function parseLegacyBook(book, { fileName, clients, people }) {
  const errors = []
  const warnings = []
  const err = (row, field, reason) => errors.push({ sheet: SHEET, row, field, reason })
  const warn = (row, field, reason) => warnings.push({ sheet: SHEET, row, field, reason })
  const fail = () => ({ ok: false, errors, warnings, cases: [] })

  const rows = book[SHEET]
  if (!rows) {
    err(null, null, `找不到「${SHEET}」分頁`)
    return fail()
  }

  // 第 2 列的欄名要完全對上
  const header = rows.find((r) => r.row === HEADER_ROW)
  HEADERS.forEach((name, i) => {
    const got = text(header?.values[i])
    if (got !== name) err(HEADER_ROW, letter(i), `欄名應為「${name}」，檔案裡是「${got}」`)
  })
  if (errors.length) return fail()

  const clientByName = new Map(clients.map((c) => [c.name, c.code]))
  const seen = new Set()
  const cases = []

  for (const { row, values } of rows.filter((r) => r.row > HEADER_ROW)) {
    const v = (name) => text(values[COL[name]])
    if (HEADERS.every((name) => v(name) === '')) continue // 空白列

    const before = errors.length
    const required = (name) => {
      if (v(name) === '') err(row, name, '不能空白')
      return v(name)
    }
    const date = (name) => {
      const d = excelDate(values[COL[name]])
      if (d === undefined) err(row, name, `看不懂的日期「${v(name)}」`)
      return d ?? null
    }

    const caseNo = required('案件編號')
    if (caseNo && seen.has(caseNo)) {
      // 同一份檔案裡重複：只留第一列，不算錯誤（組內決定 Q3、Q5）
      warn(row, '案件編號', `案件編號 ${caseNo} 在前面的列已經出現，這一列略過`)
      continue
    }
    seen.add(caseNo)

    const clientName = required('試用客戶')
    const clientCode = clientByName.get(clientName)
    if (clientName && !clientCode) err(row, '試用客戶', `「${clientName}」不在試用客戶設定裡`)

    const customer = required('客戶名稱')
    const ownerName = required('負責業務')
    if (ownerName && clientCode) {
      const p = people.find((x) => x.client_code === clientCode && x.name === ownerName)
      if (!p) err(row, '負責業務', `「${ownerName}」不在${clientName}的人員名單裡`)
      else if (p.system_role !== 'sales') err(row, '負責業務', `「${ownerName}」在人員名單裡不是業務`)
    }

    const stage = required('階段')
    if (stage && !STAGES.includes(stage)) err(row, '階段', `「${stage}」不是系統的階段（${STAGES.join('、')}）`)
    const status = required('狀態')
    if (status && !STATUSES.includes(status)) err(row, '狀態', `「${status}」不是系統的狀態（${STATUSES.join('、')}）`)

    const createdOn = date('建立日')
    const lastUpdatedOn = date('最後更新日')

    // 追問：有寄出日才有追問；回覆日不能單獨出現
    const fuSent = date('追問寄出日')
    const fuReplied = date('追問回覆日')
    if (fuReplied && !fuSent) err(row, '追問寄出日', '有追問回覆日，但沒有追問寄出日')
    const followup = fuSent ? { sent_on: fuSent, replied_on: fuReplied, status: fuReplied ? 'replied' : 'sent' } : null

    // 報價：單號、寄出日、金額要一起有；核准狀態跟著報價
    const quoteNo = v('報價單號')
    const quoteSent = date('報價寄出日')
    const amountText = v('報價金額（未稅）')
    const marginText = v('毛利率')
    const approvalText = v('核准狀態')
    let quote = null
    let approvals = []
    const hasQuote = quoteNo !== '' || quoteSent !== null || amountText !== ''
    if (hasQuote) {
      if (quoteNo === '') err(row, '報價單號', '有報價資料，但沒有報價單號')
      if (quoteSent === null && v('報價寄出日') === '') err(row, '報價寄出日', '有報價單號，但沒有報價寄出日')
      let price = null
      if (amountText === '') err(row, '報價金額（未稅）', '有報價單號，但沒有報價金額')
      else {
        price = Number(amountText)
        if (!Number.isInteger(price) || price < 0) err(row, '報價金額（未稅）', `金額要是整數元：「${amountText}」`)
      }
      let margin = null
      if (marginText !== '') {
        margin = Number(marginText)
        if (!Number.isFinite(margin)) err(row, '毛利率', `看不懂的毛利率「${marginText}」`)
      }
      if (!(approvalText in APPROVAL_STEPS)) {
        err(row, '核准狀態', `核准狀態要是「${Object.keys(APPROVAL_STEPS).join('、')}」其中之一，檔案裡是「${approvalText}」`)
      } else {
        approvals = APPROVAL_STEPS[approvalText].map((step) => ({ step, reason: APPROVAL_REASON }))
      }
      // 金額、毛利率照原值存，不四捨五入、不計算（CORE-03、APV-02）
      quote = { quote_no: quoteNo, sent_on: quoteSent, quote_date: quoteSent, price_net: price, margin, imported_approval_text: approvalText }
    } else if (approvalText !== '') {
      err(row, '核准狀態', '沒有報價單號，核准狀態要空白')
    }

    // 未成交原因：只認固定開頭；備註原文照存（組內決定 Q6、STG-02）
    const note = v('備註')
    const closeReason = note.startsWith(CLOSE_REASON_PREFIX) ? note.slice(CLOSE_REASON_PREFIX.length).trim() || null : null
    if (status === '未成交結案' && !closeReason) {
      warn(row, '備註', `未成交結案，但備註沒有以「${CLOSE_REASON_PREFIX}」開頭，未成交原因會是空的`)
    }

    if (errors.length > before) continue
    cases.push({
      source_file: fileName, // 來源檔名與列號：寫進異動紀錄供稽核（STG-05），不拿來判斷重複
      source_row: row,
      case_no: caseNo,
      client_code: clientCode,
      customer_name: customer,
      contact_name: v('窗口姓名') || null,
      contact_email: v('窗口信箱').toLowerCase() || null,
      owner_name: ownerName,
      stage,
      status,
      close_reason: closeReason,
      created_on: createdOn,
      last_updated_on: lastUpdatedOn,
      note: note || null,
      followup,
      quote,
      approvals,
    })
  }

  errors.sort((a, b) => (a.row ?? 0) - (b.row ?? 0))
  if (errors.length) return fail()
  return { ok: true, errors, warnings, cases }
}
