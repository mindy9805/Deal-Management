// 用案件追蹤表的 15 筆既有案件跑週報（步驟 7-a；設計 A-120 AC-1、AC-2；PRD AC-05、RPT-06、STG-04、STG-05）。執行：node --test
// 讀 _private/設定檔/ 的追蹤表與試用客戶設定，用 scripts/legacy-import/legacy-book.js 轉成資料（和 e-2 匯入同一支）。
// _private/ 只在組員電腦，沒有就跳過；CI 也跳過（同 calc/private-cases.test.js）。
// 測試裡不寫追蹤表的公司名、人名、案件編號（TECH-03）；只比對 PRD AC-05 本身寫的數字。
// 預期數字照驗收對照表 AC-05，不得修改；對不上就停下來列出中間值（CLAUDE.md）。
// AC-04 的報價部分（快到期、已過期、違規列進 ⑦）是 7-b；追問部分等 Mindy 4-b（設計 R-6、T-5）。
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readXlsx, toBook } from '../../../tests/helpers/read-xlsx.js'
import { parseLegacyBook } from '../../../scripts/legacy-import/legacy-book.js'
import { buildReport, reportText } from './rules.js'

const dir = fileURLToPath(new URL('../../../_private/設定檔/', import.meta.url))
const TRACKER = '案件追蹤表_0915-1013.xlsx'
const ROSTER = '試用客戶設定.xlsx'
const skip = process.env.CI === 'true'
  ? 'CI 不執行素材案件'
  : [TRACKER, ROSTER].some((f) => !existsSync(join(dir, f))) && '沒有 _private/設定檔/（只在組員電腦）'

const BASE = '2026-10-14' // 教學情境的基準日（CORE-05）
const ROLE = { 業務: 'sales', 業務主管: 'manager', 總經理: 'gm' }

// 追蹤表 → 週報規則的資料（等同 e-2 匯入後再由 data.js 讀出來；id 用案件編號、人名組成）
function loadData() {
  const book = toBook(readXlsx(join(dir, ROSTER)))
  const clients = book['客戶'].filter((r) => r.row > 2 && r.values[0]).map((r) => ({ code: r.values[0], name: r.values[1] }))
  const roster = book['人員'].filter((r) => r.row > 2 && r.values[0])
    .map((r) => ({ client_code: r.values[0], name: r.values[1], system_role: ROLE[r.values[2]] }))
  const parsed = parseLegacyBook(toBook(readXlsx(join(dir, TRACKER))), { fileName: TRACKER, clients, people: roster })
  assert.equal(parsed.ok, true, '追蹤表沒通過匯入檢查')
  const people = roster.map((p) => ({ ...p, id: `${p.client_code}:${p.name}` }))
  const cases = parsed.cases.map((c) => ({
    id: c.case_no, client_code: c.client_code, case_no: c.case_no, customer_name: c.customer_name,
    owner_person_id: `${c.client_code}:${c.owner_name}`, stage: c.stage, status: c.status,
    created_on: c.created_on, last_updated_on: c.last_updated_on, is_imported: true,
  }))
  const withQuote = parsed.cases.filter((c) => c.quote)
  const quotes = withQuote.map((c) => ({
    id: `q:${c.case_no}`, client_code: c.client_code, case_id: c.case_no, version_no: 1, status: 'sent',
    price_net: c.quote.price_net, sent_on: c.quote.sent_on, valid_until: null, quote_no: c.quote.quote_no,
    is_imported: true, imported_approval_text: c.quote.imported_approval_text,
  }))
  const approvals = withQuote.flatMap((c) => c.approvals.map((a) => ({
    client_code: c.client_code, quote_id: `q:${c.case_no}`, step: a.step, decision: 'approved', is_imported: true,
  })))
  return {
    clients,
    data: { people, cases, quotes, approvals, audit_logs: [], mail_logs: [], materials: [], calc_results: [], followup_todos: null, holidays_last_date: null },
  }
}

test('AC-1 區間：基準日 10/14 → 10/8–10/14（RPT-01、CORE-05）', { skip }, () => {
  const { clients, data } = loadData()
  for (const { code } of clients) {
    const r = buildReport({ ...data, client_code: code }, BASE)
    assert.deepEqual(r.range, { start: '2026-10-08', end: '2026-10-14', label: '10/8–10/14' })
    assert.match(reportText(r), /^主管週報 10\/8–10\/14/)
  }
})

test('AC-2（PRD AC-05）本週寄出報價：三家各一份，合計 2 份、1,031,000 元；845,000 元那份標違規（RPT-06、STG-04、RPT-04）', { skip }, () => {
  const { clients, data } = loadData()
  assert.equal(clients.length, 3)
  const reports = clients.map(({ code }) => buildReport({ ...data, client_code: code }, BASE))
  const sent = reports.map((r) => r.sent_quotes)

  // 每家一份：每份只有那一家的案件（RPT-04、PERM-02）
  reports.forEach((r, i) => {
    const mine = new Set(data.cases.filter((c) => c.client_code === clients[i].code).map((c) => c.case_no))
    for (const it of r.sent_quotes.items) assert.ok(mine.has(it.case_no), '週報出現別家的案件')
  })

  // 每家：一家 0 份、一家 1 份 186,000、一家 1 份 845,000（設計 AC-2）
  assert.deepEqual(sent.map((s) => [s.count, s.total_net]).sort((a, b) => a[1] - b[1]), [[0, 0], [1, 186000], [1, 845000]])
  // 三家合計（PRD AC-05：2 份、1,031,000 元）
  assert.equal(sent.reduce((n, s) => n + s.count, 0), 2)
  assert.equal(sent.reduce((n, s) => n + s.total_net, 0), 1031000)
  // 未核准就寄出的照算並標違規；另一份不是違規（RPT-06、STG-04）
  const items = sent.flatMap((s) => s.items)
  assert.deepEqual(items.map((i) => [i.price_net, i.violation]).sort((a, b) => a[0] - b[0]), [[186000, false], [845000, true]])
  for (const i of items) assert.ok(i.sent_on >= '2026-10-08' && i.sent_on <= '2026-10-14')
  // 信件文字上的金額（三家各自的那一行）
  const texts = reports.map(reportText)
  assert.ok(texts.some((t) => /③ 本週寄出報價：1 份，未稅合計 845,000 元/.test(t)))
  assert.ok(texts.some((t) => /③ 本週寄出報價：1 份，未稅合計 186,000 元/.test(t)))
  assert.ok(texts.some((t) => /③ 本週寄出報價：0 份，未稅合計 0 元/.test(t)))
})

test('既有案件的週報：新進 0 件（匯入的不算新進，STG-05）；同一份資料跑兩次結果一樣（NFR-01）', { skip }, () => {
  const { clients, data } = loadData()
  for (const { code } of clients) {
    const r = buildReport({ ...data, client_code: code }, BASE)
    assert.equal(r.new_cases.count, 0)
    assert.equal(r.overdue_followups.text, '追問分類尚未接上')
    assert.deepEqual(buildReport({ ...data, client_code: code }, BASE), r)
  }
})

test('AC-04 追問部分：逾期、今天到期、已回覆待更新（等 Mindy 4-b 的追問分類，設計 R-6、T-5）', { skip, todo: '等 Mindy 4-b' }, () => {})
