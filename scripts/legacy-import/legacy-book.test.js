// 既有案件匯入：讀檔與檢查（e-2a；STG-05、STG-02、STG-04、INT-05、CORE-03、NFR-01）。執行：node --test scripts/
// 前半用 _private/設定檔/ 的真檔案（只在組員電腦、不進 repo，TECH-03）；找不到就跳過。不印出檔案內容。
// 後半用假資料（範例公司）測錯誤與警告。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readXlsx, toBook } from '../../tests/helpers/read-xlsx.js'
import { APPROVAL_REASON, HEADERS, SHEET, excelDate, parseLegacyBook } from './legacy-book.js'

// ---- 真檔案 ----
const dir = fileURLToPath(new URL('../../_private/設定檔/', import.meta.url))
const TRACKER = '案件追蹤表_0915-1013.xlsx'
const ROSTER = '試用客戶設定.xlsx'
const skip = [TRACKER, ROSTER].some((f) => !existsSync(join(dir, f))) ? '沒有 _private/設定檔/（只在組員電腦）' : false

const ROLE = { 業務: 'sales', 業務主管: 'manager', 總經理: 'gm' }
function loadRoster() {
  const book = toBook(readXlsx(join(dir, ROSTER)))
  const clients = book['客戶'].filter((r) => r.row > 2 && r.values[0]).map((r) => ({ code: r.values[0], name: r.values[1] }))
  const people = book['人員']
    .filter((r) => r.row > 2 && r.values[0])
    .map((r) => ({ client_code: r.values[0], name: r.values[1], system_role: ROLE[r.values[2]] }))
  return { clients, people }
}
function loadReal() {
  return parseLegacyBook(toBook(readXlsx(join(dir, TRACKER))), { fileName: TRACKER, ...loadRoster() })
}
// 測試裡不寫追蹤表的公司名、人名、案件編號、報價單號（素材與客戶資料，TECH-03）；
// 只比對件數、日期，以及 PRD 驗證案例本身寫的數字（STG-02「預算不足」、AC-05 金額）。

test('真檔：15 筆都讀得進來，沒有錯誤也沒有警告；三家各 5 筆', { skip }, () => {
  const r = loadReal()
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.warnings, [])
  assert.equal(r.ok, true)
  assert.equal(r.cases.length, 15)
  const { clients } = loadRoster()
  assert.equal(clients.length, 3)
  for (const { code } of clients) assert.equal(r.cases.filter((c) => c.client_code === code).length, 5)
  assert.equal(new Set(r.cases.map((c) => c.case_no)).size, 15, '案件編號不重複')
})

test('真檔：每筆記下來源檔名與列號（第 3～17 列，STG-05）', { skip }, () => {
  const r = loadReal()
  assert.deepEqual(
    r.cases.map((c) => c.source_row),
    Array.from({ length: 15 }, (_, i) => i + 3),
  )
  assert.ok(r.cases.every((c) => c.source_file === TRACKER))
})

test('真檔：日期都換成 YYYY-MM-DD，落在資料期間 9/1～10/13（NFR-01）；每筆都有負責業務', { skip }, () => {
  for (const c of loadReal().cases) {
    for (const d of [c.created_on, c.last_updated_on]) assert.ok(d >= '2026-09-01' && d <= '2026-10-13', d)
    assert.ok(c.created_on <= c.last_updated_on)
    assert.ok(c.owner_name)
  }
})

test('真檔：只有一筆拆出未成交原因，是提案階段結案的「預算不足」（STG-02 驗證案例；Q6）', { skip }, () => {
  const closed = loadReal().cases.filter((c) => c.close_reason !== null)
  assert.equal(closed.length, 1)
  assert.equal(closed[0].stage, '提案')
  assert.equal(closed[0].status, '未成交結案')
  assert.equal(closed[0].close_reason, '預算不足')
  assert.equal(closed[0].note, '未成交原因：預算不足') // 備註原文也保留
})

test('真檔：5 筆有追問，寄出日 10/5～10/8，其中 1 筆已回覆（STG-05；FUP-04 驗證案例的寄出日）', { skip }, () => {
  const f = loadReal().cases.filter((c) => c.followup).map((c) => c.followup)
  assert.deepEqual(f.map((x) => x.sent_on).sort(), ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-08'])
  const replied = f.filter((x) => x.status === 'replied')
  assert.equal(replied.length, 1)
  assert.ok(replied[0].replied_on > replied[0].sent_on)
  assert.ok(f.filter((x) => x.status === 'sent').every((x) => x.replied_on === null))
})

test('真檔：10 筆有報價；報價日＝寄出日（QUOTE-03），金額是整數、毛利率照原值（CORE-03）', { skip }, () => {
  const q = loadReal().cases.filter((c) => c.quote).map((c) => c.quote)
  assert.equal(q.length, 10)
  for (const x of q) {
    assert.equal(x.quote_date, x.sent_on)
    assert.ok(Number.isInteger(x.price_net) && x.price_net > 0)
    assert.ok(x.margin > 0 && x.margin < 1)
    assert.ok(x.quote_no)
  }
})

test('真檔：10/8～10/14 寄出的報價 2 份，共 1,031,000 元未稅（AC-05 的資料來源）', { skip }, () => {
  const sent = loadReal()
    .cases.filter((c) => c.quote && c.quote.sent_on >= '2026-10-08' && c.quote.sent_on <= '2026-10-14')
    .map((c) => c.quote.price_net)
  assert.deepEqual(sent.sort((a, b) => a - b), [186000, 845000])
  assert.equal(sent[0] + sent[1], 1031000)
})

test('真檔：核准紀錄——全部核准 5 筆各 2 筆、業務主管已核准 4 筆各 1 筆，都標「匯入，無明細」（STG-05、APV-08）', { skip }, () => {
  const q = loadReal().cases.filter((c) => c.quote)
  const all = q.filter((c) => c.quote.imported_approval_text === '全部核准')
  const mgr = q.filter((c) => c.quote.imported_approval_text === '業務主管已核准')
  assert.equal(all.length, 5)
  assert.equal(mgr.length, 4)
  for (const c of all) assert.deepEqual(c.approvals, [{ step: 'manager', reason: APPROVAL_REASON }, { step: 'gm', reason: APPROVAL_REASON }])
  for (const c of mgr) assert.deepEqual(c.approvals, [{ step: 'manager', reason: APPROVAL_REASON }])
  assert.equal(APPROVAL_REASON, '匯入，無明細')
})

test('真檔：唯一一筆「未送核」：10/8 寄出 845,000 元，不補核准紀錄（STG-04 驗證案例、APV-01）', { skip }, () => {
  const v = loadReal().cases.filter((c) => c.quote?.imported_approval_text === '未送核')
  assert.equal(v.length, 1)
  assert.equal(v[0].quote.sent_on, '2026-10-08')
  assert.equal(v[0].quote.price_net, 845000)
  assert.deepEqual(v[0].approvals, [])
})

test('真檔：沒有報價的案件沒有核准紀錄', { skip }, () => {
  for (const c of loadReal().cases.filter((x) => !x.quote)) assert.deepEqual(c.approvals, [])
})

// ---- 假資料（範例公司）----
const ROSTER_FAKE = {
  clients: [
    { code: 'T1', name: '範例公司一' },
    { code: 'T2', name: '範例公司二' },
  ],
  people: [
    { client_code: 'T1', name: '範例業務甲', system_role: 'sales' },
    { client_code: 'T1', name: '範例主管乙', system_role: 'manager' },
    { client_code: 'T2', name: '範例業務丙', system_role: 'sales' },
  ],
}

// 一列資料：照 A～R 欄的順序
function rowOf(fields) {
  const base = {
    case_no: 'T1-2610-001',
    client: '範例公司一',
    customer: '範例客戶',
    contact: '範例窗口',
    email: 'Contact@Example.test',
    owner: '範例業務甲',
    stage: '提案',
    status: '進行中',
    created: 46296,
    updated: 46303,
    fu_sent: null,
    fu_replied: null,
    quote_no: 'Q-T1-01',
    quote_sent: 46303,
    amount: 100000,
    margin: 0.25,
    approval: '全部核准',
    note: '',
  }
  const v = { ...base, ...fields }
  return [v.case_no, v.client, v.customer, v.contact, v.email, v.owner, v.stage, v.status, v.created, v.updated,
    v.fu_sent, v.fu_replied, v.quote_no, v.quote_sent, v.amount, v.margin, v.approval, v.note]
}
function bookOf(rows, headers = HEADERS) {
  return {
    [SHEET]: [
      { row: 1, values: ['教學用範例資料'] },
      { row: 2, values: headers },
      ...rows.map((values, i) => ({ row: i + 3, values })),
    ],
  }
}
const parse = (rows, headers) => parseLegacyBook(bookOf(rows, headers), { fileName: '範例追蹤表.xlsx', ...ROSTER_FAKE })

test('日期序號換算：46303 → 2026-10-08，字串序號、ISO 日期也接受；不經過時區（NFR-01）', () => {
  assert.equal(excelDate(46303), '2026-10-08')
  assert.equal(excelDate('46267'), '2026-09-02')
  assert.equal(excelDate('2026-10-14'), '2026-10-14')
  assert.equal(excelDate(''), null)
  assert.equal(excelDate(null), null)
  assert.equal(excelDate('下週'), undefined) // 看不懂 → undefined，由呼叫端列錯誤
  assert.equal(excelDate(46303.5), undefined) // 有時間的不收
})

test('假資料：一筆正常的列 → 案件＋報價＋兩筆核准；信箱存小寫', () => {
  const r = parse([rowOf({})])
  assert.equal(r.ok, true)
  const c = r.cases[0]
  assert.equal(c.client_code, 'T1')
  assert.equal(c.contact_email, 'contact@example.test')
  assert.equal(c.followup, null)
  assert.equal(c.approvals.length, 2)
  assert.equal(c.source_file, '範例追蹤表.xlsx')
  assert.equal(c.source_row, 3)
})

test('假資料：分頁不見、欄名不對 → 格式錯誤，整份不匯（Q5）', () => {
  const noSheet = parseLegacyBook({ 別的分頁: [] }, { fileName: 'x.xlsx', ...ROSTER_FAKE })
  assert.equal(noSheet.ok, false)
  assert.equal(noSheet.errors[0].sheet, SHEET)

  const headers = [...HEADERS]
  headers[6] = '進度'
  const r = parse([rowOf({})], headers)
  assert.equal(r.ok, false)
  assert.deepEqual(r.errors.map((e) => [e.row, e.field]), [[2, 'G']])
  assert.deepEqual(r.cases, [])
})

test('假資料：階段、狀態不在系統選項 → 錯誤，指出列號與欄位（STG-01、STG-02）', () => {
  const r = parse([rowOf({ stage: '洽談' }), rowOf({ case_no: 'T1-2610-002', status: '暫停' })])
  assert.equal(r.ok, false)
  assert.deepEqual(r.errors.map((e) => [e.row, e.field]), [[3, '階段'], [4, '狀態']])
})

test('假資料：試用客戶、負責業務對不上 → 錯誤，不猜', () => {
  const r = parse([
    rowOf({ client: '不存在的公司' }),
    rowOf({ case_no: 'T1-2610-002', owner: '不存在的人' }),
    rowOf({ case_no: 'T1-2610-003', owner: '範例業務丙' }), // 別家的業務
    rowOf({ case_no: 'T1-2610-004', owner: '範例主管乙' }), // 不是業務
  ])
  assert.deepEqual(r.errors.map((e) => [e.row, e.field]), [[3, '試用客戶'], [4, '負責業務'], [5, '負責業務'], [6, '負責業務']])
})

test('假資料：必填空白、日期看不懂、金額不是整數 → 錯誤', () => {
  const r = parse([
    rowOf({ customer: '' }),
    rowOf({ case_no: 'T1-2610-002', created: '下週' }),
    rowOf({ case_no: 'T1-2610-003', amount: 1000.5 }),
    rowOf({ case_no: 'T1-2610-004', margin: '兩成' }),
  ])
  assert.deepEqual(r.errors.map((e) => [e.row, e.field]), [[3, '客戶名稱'], [4, '建立日'], [5, '報價金額（未稅）'], [6, '毛利率']])
})

test('假資料：報價欄位要一起有；核准狀態只收四種寫法', () => {
  const r = parse([
    rowOf({ quote_sent: null }), // 有單號沒寄出日
    rowOf({ case_no: 'T1-2610-002', quote_no: '', quote_sent: null, amount: null, margin: null }), // 沒報價卻有核准狀態
    rowOf({ case_no: 'T1-2610-003', approval: '總經理已核准' }),
  ])
  assert.deepEqual(r.errors.map((e) => [e.row, e.field]), [[3, '報價寄出日'], [4, '核准狀態'], [5, '核准狀態']])
})

test('假資料：有追問回覆日卻沒有寄出日 → 錯誤', () => {
  const r = parse([rowOf({ fu_replied: 46303 })])
  assert.deepEqual(r.errors.map((e) => [e.row, e.field]), [[3, '追問寄出日']])
})

test('假資料：未成交結案但備註沒有「未成交原因：」→ 警告，照常匯入（Q6）', () => {
  const r = parse([rowOf({ status: '未成交結案', note: '客戶不回了' })])
  assert.equal(r.ok, true)
  assert.equal(r.cases.length, 1)
  assert.equal(r.cases[0].close_reason, null)
  assert.deepEqual(r.warnings.map((w) => [w.row, w.field]), [[3, '備註']])
})

test('假資料：同一份檔案裡案件編號重複 → 後面那列略過並警告，不算錯誤（Q3、Q5）', () => {
  const r = parse([rowOf({}), rowOf({ customer: '另一個範例客戶' })])
  assert.equal(r.ok, true)
  assert.equal(r.cases.length, 1)
  assert.equal(r.cases[0].customer_name, '範例客戶')
  assert.deepEqual(r.warnings.map((w) => [w.row, w.field]), [[4, '案件編號']])
})

test('假資料：空白列略過，不算錯', () => {
  const r = parseLegacyBook(
    { [SHEET]: [{ row: 1, values: ['說明'] }, { row: 2, values: HEADERS }, { row: 3, values: rowOf({}) }, { row: 4, values: [null, '', null] }] },
    { fileName: 'x.xlsx', ...ROSTER_FAKE },
  )
  assert.equal(r.ok, true)
  assert.equal(r.cases.length, 1)
})
