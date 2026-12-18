// FUP-03～FUP-07、RPT-03：週報要的追問分類。和 W01 今日待辦用同一套判斷。案件與人名都是虛構的。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { followupTodos } from './classify.js'
import { readFollowupTodos } from './report-todos.js'
import { buildReport } from '../weekly-report/rules.js'

const BASE = '2026-10-14'
const holidayRows = Array.from({ length: 24 }, (_, i) => {
  const date = `2026-10-${String(i + 1).padStart(2, '0')}`
  const off = [0, 6].includes(new Date(date).getUTCDay()) || date === '2026-10-09'
  return { date, is_holiday: off ? 2 : 0 }
})

const kase = (id, extra = {}) => ({
  id, client_code: 'T1', case_no: id, customer_name: `${id} 客戶`, owner_person_id: 'p1', contact_email: 'a@example.test',
  note: null, status: '進行中', stage: '提案', created_on: '2026-10-02', last_updated_on: '2026-10-08', is_imported: true,
  industry_config_id: null, ...extra,
})
const round = (case_id, seq, sent_on, extra = {}) => ({
  id: `${case_id}-f${seq}`, case_id, seq, kind: 'followup', sent_on, due_date: null, replied_on: null,
  reply_version_no: null, requirement_version_id: null, is_imported: true, missing: [], ...extra,
})

const data = () => ({
  cases: [
    kase('C-over', { note: '【自動回覆 10/7】r.eml\n我於 10/6–10/16 休假，急事請洽店內電話。' }),
    kase('C-today'),
    kase('C-wait'),
    kase('C-reply'),
    kase('C-phone', { contact_email: null }),
    kase('C-closed', { status: '已成交' }),
  ],
  // 故意把舊的一輪放後面：週報是照 id 讀的，判斷不能靠資料順序
  followups: [
    round('C-over', 2, '2026-10-06'), round('C-over', 1, '2026-09-21', { replied_on: '2026-09-22' }),
    round('C-today', 1, '2026-10-08'), round('C-wait', 1, '2026-10-13'),
    round('C-reply', 1, '2026-10-05', { replied_on: '2026-10-07' }),
    round('C-closed', 1, '2026-10-01'),
  ],
  requirements: [{ id: 'r1', case_id: 'C-phone', version_no: 1, lead_status: 'missing', missing: [], industry_config_id: null }],
  configs: [
    { id: 'old', config_name: '另一份', status: 'active', reminders: [{ code: 'followup_workdays', value: 1 }] },
    { id: 'cfg', config_name: '範例設定', status: 'active', reminders: [{ code: 'followup_workdays', value: '3' }] },
  ],
  activeName: '範例設定',
  official: new Map(holidayRows.map((row) => [row.date, row.is_holiday])),
  custom: new Set(),
})

const EXPECTED = [
  { case_id: 'C-over', category: '追問逾期', date: '2026-10-12', note: '窗口休假到 10/16，建議打店內電話。' },
  { case_id: 'C-phone', category: '電話補件', date: '2026-10-02', note: null },
  { case_id: 'C-reply', category: '已回覆待更新', date: '2026-10-07', note: null },
  { case_id: 'C-today', category: '今天到期', date: '2026-10-14', note: null },
]
const byId = (rows) => [...rows].sort((a, b) => a.case_id.localeCompare(b.case_id))

test('FUP-03～FUP-07：四類分類各自帶日期與註記；等待中與已結案不列', () => {
  assert.deepEqual(byId(followupTodos(data(), BASE)), EXPECTED)
})

test('NFR-01：資料順序打亂，結果相同', () => {
  const shuffled = data()
  shuffled.cases.reverse()
  shuffled.followups.reverse()
  assert.deepEqual(followupTodos(shuffled, BASE), followupTodos(data(), BASE))
})

test('FUP-04、FUP-05：公司自訂假日往後順延；還沒寄出的草稿不算一輪', () => {
  const d = data()
  d.custom = new Set(['2026-10-13'])
  d.followups.push(round('C-over', 3, null, { is_imported: false }))
  assert.deepEqual(byId(followupTodos(d, BASE)), EXPECTED.filter((row) => row.case_id !== 'C-today'))
})

test('RPT-03、AC-04：分類直接交給週報，⑤ 列出逾期並帶休假註記', () => {
  const report = buildReport({
    client_code: 'T1', people: [{ id: 'p1', client_code: 'T1', name: '範例業務' }], cases: data().cases,
    quotes: [], approvals: [], audit_logs: [], mail_logs: [], materials: [], calc_results: [], industry_configs: [],
    followup_todos: followupTodos(data(), BASE), holidays_last_date: '2026-12-31',
  }, BASE)
  assert.equal(report.overdue_followups.connected, true)
  assert.deepEqual(report.overdue_followups.items.map((x) => [x.case_no, x.date, x.note]), [['C-over', '2026-10-12', '窗口休假到 10/16，建議打店內電話。']])
})

test('PERM-02：讀資料的每個查詢都只限這一家，超過一頁接著讀，結果和純函式一致', async () => {
  const d = data()
  // 前面塞滿一整頁別的追問，真正要看的落在第二頁
  const filler = Array.from({ length: 1000 }, (_, i) => round(`none-${i}`, 1, '2026-10-13'))
  const tables = {
    cases: d.cases, followups: [...filler, ...d.followups], requirement_versions: d.requirements,
    industry_configs: d.configs, holidays: holidayRows, client_holidays: [],
    clients: [{ config_file: '範例設定.xlsx' }],
  }
  const calls = []
  const list = async (table, params) => {
    calls.push({ table, params })
    const offset = Number(params.offset ?? 0)
    const names = params.select.split(',').map((column) => column.split(':')[0])
    return tables[table].slice(offset, offset + Number(params.limit ?? 1000))
      .map((row) => Object.fromEntries(names.map((name) => [name, row[name]])))
  }
  const rows = await readFollowupTodos(list, 'T1', BASE)
  assert.deepEqual(byId(rows), EXPECTED)
  assert.equal(calls.find((call) => call.table === 'followups').params.sent_on, 'not.is.null')
  for (const { table, params } of calls) {
    assert.ok(params.order, `${table} 分頁要固定排序（NFR-01）`)
    if (table === 'holidays') continue // 官方假日三家共用
    assert.equal(table === 'clients' ? params.code : params.client_code, 'eq.T1', table)
  }
})
