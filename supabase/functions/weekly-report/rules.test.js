// 週報規則（步驟 7-a；設計 A-120 R-1、R-3、R-6、AC-1、AC-5、AC-8、AC-9、AC-13）。執行：node --test
// 規則：RPT-01（區間）、RPT-02、18.5（內容與順序）、RPT-03（業務要去做什麼的分組與排序）、RPT-05、RPT-06、RPT-07、
//       STG-05（匯入的不算新進）、STG-06（人工操作件數）、FUP-09（假日表涵蓋到哪天）、INT-07、PERM-02、NFR-01、CORE-05。
// 全部用假資料（範例公司）；素材的公司名、人名、案件編號不進 repo（TECH-03）。
// 報價快到期、已過期與 ⑦ 的違規列（QUOTE-03、QUOTE-04、STG-04）是 7-b，這裡不測。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TODO_ORDER, buildReport, classify, groupTodos, rangeLabel, reportRange, reportText } from './rules.js'

const BASE = '2026-10-14'

// ---- 假資料：T1 是要產出週報的那家，T2 是別家（AC-9） ----
const people = [
  { id: 'p-a', client_code: 'T1', name: '範例業務乙', system_role: 'sales' },
  { id: 'p-b', client_code: 'T1', name: '範例業務甲', system_role: 'sales' },
  { id: 'p-m', client_code: 'T1', name: '範例主管', system_role: 'manager' },
  { id: 'p-x', client_code: 'T2', name: '別家業務', system_role: 'sales' },
]
const kase = (o) => ({
  client_code: 'T1', owner_person_id: 'p-a', stage: '提案', status: '進行中',
  created_on: '2026-09-20', last_updated_on: '2026-10-01', is_imported: false, ...o,
})
const quote = (o) => ({
  client_code: 'T1', version_no: 1, status: 'sent', price_net: 100000, sent_on: null, valid_until: null,
  quote_no: null, is_imported: false, ...o,
})

function baseData(over = {}) {
  return {
    client_code: 'T1',
    people,
    cases: [
      kase({ id: 'c1', case_no: 'T1-2610-001', customer_name: '範例食品', created_on: '2026-10-08', stage: '可行性評估', status: '待補資料', owner_person_id: null }),
      kase({ id: 'c2', case_no: 'T1-2610-002', customer_name: '虛構科技', created_on: '2026-10-14', stage: '可行性評估' }),
      kase({ id: 'c3', case_no: 'T1-2610-003', customer_name: '測試旅宿', created_on: '2026-10-07', stage: '提案' }), // 區間前一天
      kase({ id: 'c4', case_no: 'T1-2609-001', customer_name: '示範書店', created_on: '2026-10-09', is_imported: true, stage: '提案' }), // 匯入的不算新進
      kase({ id: 'c5', case_no: 'T1-2609-002', customer_name: '樣本診所', stage: '簽約', status: '已成交', is_imported: true, last_updated_on: '2026-10-08' }),
      kase({ id: 'c6', case_no: 'T1-2609-003', customer_name: '假想物流', stage: '提案', status: '未成交結案', is_imported: true, last_updated_on: '2026-10-07' }),
      kase({ id: 'c7', case_no: 'T1-2609-004', customer_name: '模擬建設', stage: '議價', owner_person_id: 'p-b' }),
      kase({ id: 'x1', client_code: 'T2', case_no: 'T2-2610-001', customer_name: '別家客戶', created_on: '2026-10-10', owner_person_id: 'p-x' }),
    ],
    quotes: [
      quote({ id: 'q1', case_id: 'c3', sent_on: '2026-10-08', price_net: 186000, quote_no: 'Q-1' }),
      quote({ id: 'q2', case_id: 'c4', sent_on: '2026-10-08', price_net: 845000, is_imported: true, quote_no: 'Q-2' }), // 沒有核准紀錄 → 違規
      quote({ id: 'q3', case_id: 'c7', sent_on: '2026-10-07', price_net: 500000, quote_no: 'Q-3' }), // 區間前一天
      quote({ id: 'q4', case_id: 'c7', version_no: 2, status: 'submitted', price_net: 480000 }), // 等待核准
      quote({ id: 'q5', case_id: 'c2', status: 'approved', price_net: 90000 }), // 核完、還沒寄：不是等待核准
      quote({ id: 'q6', case_id: 'c2', version_no: 2, status: 'draft', price_net: 95000 }), // 還沒送核
      quote({ id: 'qx', client_code: 'T2', case_id: 'x1', sent_on: '2026-10-09', price_net: 777000 }),
      quote({ id: 'qx2', client_code: 'T2', case_id: 'x1', version_no: 2, status: 'submitted', price_net: 1 }),
    ],
    approvals: [
      { client_code: 'T1', quote_id: 'q1', step: 'manager', decision: 'approved', is_imported: false },
      { client_code: 'T1', quote_id: 'q3', step: 'manager', decision: 'approved', is_imported: false },
      { client_code: 'T1', quote_id: 'q5', step: 'manager', decision: 'approved', is_imported: false },
      // 別家的核准紀錄掛到本家報價的 id，也不能讓本家報價變成「有核准」（PERM-02）
      { client_code: 'T2', quote_id: 'q2', step: 'manager', decision: 'approved', is_imported: false },
    ],
    audit_logs: [],
    mail_logs: [],
    materials: [],
    calc_results: [],
    followup_todos: null,
    holidays_last_date: '2026-12-31',
    ...over,
  }
}

// ---- AC-1 區間（RPT-01、CORE-05） ----
test('AC-1 區間：基準日往前 6 天到基準日，共 7 天（RPT-01）', () => {
  assert.deepEqual(reportRange('2026-10-14'), { start: '2026-10-08', end: '2026-10-14' })
  assert.deepEqual(reportRange('2026-10-07'), { start: '2026-10-01', end: '2026-10-07' })
  assert.deepEqual(reportRange('2026-03-02'), { start: '2026-02-24', end: '2026-03-02' }) // 跨月
  assert.deepEqual(reportRange('2027-01-03'), { start: '2026-12-28', end: '2027-01-03' }) // 跨年
  assert.equal(rangeLabel(reportRange('2026-10-14')), '10/8–10/14')
  assert.throws(() => reportRange('2026/10/14'))
  assert.throws(() => reportRange('2026-02-30'))
})

test('週報記下這一家、基準日與區間（RPT-01、RPT-04）', () => {
  const r = buildReport(baseData(), BASE)
  assert.equal(r.client_code, 'T1')
  assert.equal(r.base_date, BASE)
  assert.deepEqual(r.range, { start: '2026-10-08', end: '2026-10-14', label: '10/8–10/14' })
  assert.throws(() => buildReport({ ...baseData(), client_code: '' }, BASE), /client_code/)
})

// ---- ① 新進案件（18.5、STG-05、INT-07） ----
test('① 新進案件：不是匯入、建立日落在區間內；依案件編號排（STG-05、18.5）', () => {
  const r = buildReport(baseData(), BASE)
  assert.equal(r.new_cases.count, 2)
  assert.deepEqual(r.new_cases.items, [
    { case_no: 'T1-2610-001', customer: '範例食品' },
    { case_no: 'T1-2610-002', customer: '虛構科技' },
  ])
})

test('AC-8 區間內沒有新案：① 是 0 件，其他項目照算（INT-07）', () => {
  const d = baseData()
  d.cases = d.cases.filter((c) => !['c1', 'c2'].includes(c.id))
  d.quotes = d.quotes.filter((q) => !['q5', 'q6'].includes(q.id))
  const r = buildReport(d, BASE)
  assert.deepEqual(r.new_cases, { count: 0, items: [] })
  assert.equal(r.sent_quotes.count, 2)
  assert.equal(r.stages.counts.find((s) => s.stage === '提案').count, 2)
  assert.match(reportText(r), /① 新進案件：0 件/)
})

// ---- ② 各階段件數（RPT-05） ----
test('② 各階段件數：只算進行中、待補資料，五個階段都列、0 也列（RPT-05）', () => {
  const r = buildReport(baseData(), BASE)
  assert.deepEqual(r.stages.counts, [
    { stage: '可行性評估', count: 2 }, // 待補資料的新案算在可行性評估
    { stage: '提案', count: 2 },
    { stage: '範圍確認', count: 0 },
    { stage: '議價', count: 1 },
    { stage: '簽約', count: 0 },
  ])
})

test('② 本週成交、本週未成交結案：匯入的用最後更新日（STG-05）', () => {
  const r = buildReport(baseData(), BASE)
  assert.equal(r.stages.won_this_week, 1) // 10/8 已成交
  assert.equal(r.stages.lost_this_week, 0) // 10/7 未成交結案，在區間外
})

test('AC-13 系統裡的動作：異動紀錄的台北日期和基準日取較早那天（Q-120-6、CORE-05）', () => {
  const d = baseData()
  d.cases.push(
    // 12/18 在系統裡標記簽約 → 算基準日當天 → 本週成交
    kase({ id: 'c8', case_no: 'T1-2609-005', customer_name: '虛擬顧問', stage: '簽約', status: '已成交', is_imported: true, last_updated_on: '2026-09-30' }),
    // UTC 10/7 16:30 是台北 10/8 00:30 → 在區間內
    kase({ id: 'c9', case_no: 'T1-2610-009', customer_name: '範例家具', status: '未成交結案', stage: '提案' }),
    // 台北 10/7 23:59 → 區間外
    kase({ id: 'c10', case_no: 'T1-2610-010', customer_name: '範例茶行', status: '未成交結案', stage: '提案' }),
    // 曾經標成交、後來狀態又不是已成交（現況為準）→ 不算
    kase({ id: 'c11', case_no: 'T1-2610-011', customer_name: '範例花店', status: '進行中', stage: '議價' }),
  )
  d.audit_logs = [
    { client_code: 'T1', entity: 'cases', case_id: 'c8', action: 'status', from_value: '進行中', to_value: '已成交', at: '2026-12-18T03:00:00+00:00' },
    { client_code: 'T1', entity: 'cases', case_id: 'c9', action: 'status', from_value: '進行中', to_value: '未成交結案', at: '2026-10-07T16:30:00Z' },
    { client_code: 'T1', entity: 'cases', case_id: 'c10', action: 'status', from_value: '進行中', to_value: '未成交結案', at: '2026-10-07T15:59:00Z' },
    { client_code: 'T1', entity: 'cases', case_id: 'c11', action: 'status', from_value: '進行中', to_value: '已成交', at: '2026-10-10T02:00:00Z' },
    // 別家的紀錄不算（AC-9）
    { client_code: 'T2', entity: 'cases', case_id: 'x1', action: 'status', from_value: '進行中', to_value: '已成交', at: '2026-10-10T02:00:00Z' },
    // 不是案件本身的狀態紀錄（例如報價、需求單）不算
    { client_code: 'T1', entity: 'quotes', case_id: 'c10', action: 'status', from_value: 'x', to_value: '未成交結案', at: '2026-10-10T02:00:00Z' },
  ]
  const r = buildReport(d, BASE)
  assert.equal(r.stages.won_this_week, 2) // c5（匯入 10/8）＋ c8（系統 12/18 → 10/14）
  assert.equal(r.stages.lost_this_week, 1) // c9
})

// ---- ③ 本週寄出報價（RPT-06） ----
test('③ 本週寄出報價：寄出日在區間內的每個版本、未稅合計；沒有核准紀錄的照算並標違規（RPT-06、STG-04）', () => {
  const r = buildReport(baseData(), BASE)
  assert.equal(r.sent_quotes.count, 2)
  assert.equal(r.sent_quotes.total_net, 1031000)
  assert.deepEqual(r.sent_quotes.items, [
    { case_no: 'T1-2609-001', customer: '示範書店', version_no: 1, quote_no: 'Q-2', sent_on: '2026-10-08', price_net: 845000, violation: true },
    { case_no: 'T1-2610-003', customer: '測試旅宿', version_no: 1, quote_no: 'Q-1', sent_on: '2026-10-08', price_net: 186000, violation: false },
  ])
})

test('③ 寄送失敗的沒有寄出日，不算（FUP-08）；同一案寄出兩個版本算兩份', () => {
  const d = baseData()
  d.quotes.push(
    quote({ id: 'q7', case_id: 'c7', version_no: 3, status: 'approved', sent_on: null, price_net: 470000 }),
    quote({ id: 'q8', case_id: 'c3', version_no: 2, sent_on: '2026-10-14', price_net: 180000 }),
  )
  d.approvals.push({ client_code: 'T1', quote_id: 'q8', step: 'manager', decision: 'approved', is_imported: false })
  const r = buildReport(d, BASE)
  assert.equal(r.sent_quotes.count, 3)
  assert.equal(r.sent_quotes.total_net, 1211000)
  assert.deepEqual(r.sent_quotes.items.map((i) => [i.case_no, i.version_no]), [['T1-2609-001', 1], ['T1-2610-003', 1], ['T1-2610-003', 2]])
})

test('③ 匯入的「匯入，無明細」核准紀錄算有核准；被退回的不算（STG-05、STG-04）', () => {
  const d = baseData()
  d.approvals.push({ client_code: 'T1', quote_id: 'q2', step: 'manager', decision: 'approved', is_imported: true })
  assert.equal(buildReport(d, BASE).sent_quotes.items.find((i) => i.quote_no === 'Q-2').violation, false)
  const e = baseData()
  e.approvals = e.approvals.map((a) => (a.quote_id === 'q1' ? { ...a, decision: 'rejected' } : a))
  assert.equal(buildReport(e, BASE).sent_quotes.items.find((i) => i.quote_no === 'Q-1').violation, true)
})

// ---- ④ 等待核准（RPT-07） ----
test('④ 等待核准：已送核、還沒核完的版本；核完或還沒送核的不算（RPT-07）', () => {
  const r = buildReport(baseData(), BASE)
  assert.deepEqual(r.awaiting_approval, {
    count: 1,
    items: [{ case_no: 'T1-2609-004', customer: '模擬建設', version_no: 2, price_net: 480000 }],
  })
})

// ---- ⑤ 已逾期的追問（Mindy 4-b 提供分類；設計 R-6） ----
test('⑤ 追問分類還沒接上：顯示「追問分類尚未接上」，⑦ 不列追問類（設計 R-6）', () => {
  const r = buildReport(baseData(), BASE)
  assert.deepEqual(r.overdue_followups, { connected: false, count: 0, items: [], text: '追問分類尚未接上' })
  const cats = r.todos.flatMap((g) => g.rows.map((x) => x.label))
  for (const c of ['追問逾期', '今天到期', '已回覆待更新', '電話補件']) assert.ok(!cats.includes(c))
  assert.match(reportText(r), /⑤ 已逾期的追問：追問分類尚未接上/)
})

test('⑤ 接上追問分類：逾期的列 ⑤（含休假註記）；四類都放進 ⑦（FUP-04、FUP-06、設計 R-6）', () => {
  const d = baseData({
    followup_todos: [
      { case_id: 'c7', category: '追問逾期', date: '2026-10-12', note: '窗口休假到 10/16，建議改打電話' },
      { case_id: 'c3', category: '追問逾期', date: '2026-10-13', note: null },
      { case_id: 'c4', category: '今天到期', date: '2026-10-14', note: null },
      { case_id: 'c2', category: '已回覆待更新', date: '2026-10-07', note: null },
      { case_id: 'c1', category: '電話補件', date: '2026-10-10', note: null },
      { case_id: 'x1', category: '追問逾期', date: '2026-10-12', note: null }, // 別家的，不能出現
    ],
  })
  const r = buildReport(d, BASE)
  assert.equal(r.overdue_followups.connected, true)
  assert.equal(r.overdue_followups.count, 2)
  assert.deepEqual(r.overdue_followups.items, [
    { case_no: 'T1-2609-004', customer: '模擬建設', owner: '範例業務甲', date: '2026-10-12', note: '窗口休假到 10/16，建議改打電話' },
    { case_no: 'T1-2610-003', customer: '測試旅宿', owner: '範例業務乙', date: '2026-10-13', note: null },
  ])
  const rows = r.todos.flatMap((g) => g.rows.map((x) => [g.owner, x.label, x.case_no]))
  assert.deepEqual(rows, [
    ['範例業務乙', '追問逾期', 'T1-2610-003'],
    ['範例業務乙', '今天到期', 'T1-2609-001'],
    ['範例業務乙', '已回覆待更新', 'T1-2610-002'],
    ['範例業務乙', '報價未送核', 'T1-2610-002'], // 假資料的草稿報價（RPT-07）
    ['範例業務甲', '追問逾期', 'T1-2609-004'],
    ['待指派', '待指派新案', 'T1-2610-001'], // 假資料沒指派的新案（RPT-03）
    ['待指派', '電話補件', 'T1-2610-001'],
  ])
  assert.throws(() => buildReport(baseData({ followup_todos: [{ case_id: 'c1', category: '催款', date: BASE, note: null }] }), BASE), /催款/)
  // 追問分類少了日期：整份週報產出失敗並說明，不猜日期
  assert.throws(() => buildReport(baseData({ followup_todos: [{ case_id: 'c7', category: '追問逾期', date: null, note: null }] }), BASE), /YYYY-MM-DD/)
})

// ---- ⑦ 業務要去做什麼（RPT-03） ----
test('AC-5 ⑦ 七類完整排序：依負責業務分段、段內依急迫程度、同類依日期再依案件編號；待指派在最後（RPT-03）', () => {
  assert.deepEqual(TODO_ORDER, ['違規', '追問逾期', '今天到期', '已過期報價', '快到期', '已回覆待更新', '補件與各種失敗'])
  const row = (owner, category, case_no, date, label = category) => ({ owner_id: owner && `id-${owner}`, owner, category, label, case_no, customer: '範例', date, todo: '', note: null })
  const input = [
    row(null, '補件與各種失敗', null, '2026-10-14', '讀取失敗'),
    row('範例業務乙', '補件與各種失敗', 'T1-2', '2026-10-10', '電話補件'),
    row('範例業務乙', '已回覆待更新', 'T1-3', '2026-10-07'),
    row('範例業務乙', '快到期', 'T1-5', '2026-10-16'),
    row('範例業務乙', '快到期', 'T1-4', '2026-10-15'),
    row('範例業務乙', '已過期報價', 'T1-6', '2026-10-12'),
    row('範例業務乙', '今天到期', 'T1-7', '2026-10-14'),
    row('範例業務乙', '追問逾期', 'T1-9', '2026-10-13'),
    row('範例業務乙', '追問逾期', 'T1-8', '2026-10-13'),
    row('範例業務乙', '違規', 'T1-1', '2026-10-08'),
    row('範例業務甲', '快到期', 'T1-10', '2026-10-16'),
    row(null, '違規', 'T1-11', '2026-10-08'),
  ]
  const g = groupTodos(input)
  assert.deepEqual(g.map((x) => x.owner), ['範例業務乙', '範例業務甲', '待指派'])
  assert.deepEqual(g[0].rows.map((x) => [x.category, x.case_no]), [
    ['違規', 'T1-1'],
    ['追問逾期', 'T1-8'],
    ['追問逾期', 'T1-9'],
    ['今天到期', 'T1-7'],
    ['已過期報價', 'T1-6'],
    ['快到期', 'T1-4'],
    ['快到期', 'T1-5'],
    ['已回覆待更新', 'T1-3'],
    ['補件與各種失敗', 'T1-2'],
  ])
  assert.deepEqual(g[2].rows.map((x) => [x.category, x.case_no]), [['違規', 'T1-11'], ['補件與各種失敗', null]])
  // 輸入順序打亂，結果一樣（NFR-01）
  assert.deepEqual(groupTodos([...input].reverse()), g)
  // 沒有待指派的列就不顯示那一段
  assert.deepEqual(groupTodos(input.filter((x) => x.owner)).map((x) => x.owner), ['範例業務乙', '範例業務甲'])
  assert.throws(() => groupTodos([row('範例業務乙', '其他', 'T1-1', BASE)]), /其他/)
  const { owner_id: _drop, ...noId } = row('範例業務乙', '違規', 'T1-1', BASE)
  assert.throws(() => groupTodos([noId]), /owner_id/)
  // 同一案、同一類、同一天，只差註記：順序也固定（NFR-01）
  const twins = [{ ...row('範例業務乙', '追問逾期', 'T1-8', BASE), note: '第 2 封' }, { ...row('範例業務乙', '追問逾期', 'T1-8', BASE), note: '第 1 封' }]
  assert.deepEqual(groupTodos(twins)[0].rows.map((x) => x.note), ['第 1 封', '第 2 封'])
  assert.deepEqual(groupTodos([...twins].reverse()), groupTodos(twins))
})

test('⑦ 用人員 id 分段：同名的兩位業務各自一段；負責業務不在名單裡不會被當成待指派（RPT-03）', () => {
  const d = baseData({
    people: [...people, { id: 'p-a2', client_code: 'T1', name: '範例業務乙', system_role: 'sales' }],
    calc_results: [
      { id: 'r1', client_code: 'T1', case_id: 'c3', status: 'failed', error: { reason: 'a' }, created_at: '2026-10-10T01:00:00Z' },
      { id: 'r2', client_code: 'T1', case_id: 'c7', status: 'failed', error: { reason: 'b' }, created_at: '2026-10-10T01:00:00Z' },
      { id: 'r3', client_code: 'T1', case_id: 'c12', status: 'failed', error: { reason: 'c' }, created_at: '2026-10-10T01:00:00Z' },
      { id: 'r4', client_code: 'T1', case_id: 'c13', status: 'failed', error: { reason: 'd' }, created_at: '2026-10-10T01:00:00Z' },
    ],
  })
  d.cases.push(
    kase({ id: 'c12', case_no: 'T1-2610-012', customer_name: '範例文具', owner_person_id: 'p-a2' }),
    kase({ id: 'c13', case_no: 'T1-2610-013', customer_name: '範例眼鏡', owner_person_id: 'p-gone' }),
  )
  const g = buildReport(d, BASE).todos
  assert.deepEqual(g.map((x) => [x.owner_id, x.owner, x.rows.map((y) => y.case_no)]), [
    ['p-a', '範例業務乙', ['T1-2610-003', 'T1-2610-002']], // 第二列是假資料的草稿報價（RPT-07）
    ['p-a2', '範例業務乙', ['T1-2610-012']],
    ['p-b', '範例業務甲', ['T1-2609-004']],
    ['p-gone', '（不在人員名單）', ['T1-2610-013']],
    [null, '待指派', ['T1-2610-001']], // 假資料沒指派的新案（RPT-03）
  ])
})

test('⑦ 補件與各種失敗：寄送失敗、讀取失敗、試算失敗（FUP-08、INT-08、CALC-09）', () => {
  const d = baseData({
    mail_logs: [
      // 報價信在 Gmail 寄失敗，之後沒有再寄成功 → 列（之後再按一次被寄前檢查擋下，不影響）
      { client_code: 'T1', case_id: 'c7', kind: 'quote', status: 'failed', error_code: 'gmail_auth', error: 'Gmail 授權失效', sent_at: '2026-10-13T02:00:00Z' },
      { client_code: 'T1', case_id: 'c7', kind: 'quote', status: 'failed', error_code: 'quote_not_ready', error: '報價沒有單號', sent_at: '2026-10-13T03:00:00Z' },
      // 寄前就擋下（信沒有送出去）→ 不是寄送失敗，不列（docs/寄信出口.md、FUP-08）
      { client_code: 'T1', case_id: 'c2', kind: 'quote', status: 'failed', error_code: 'no_contact', error: '沒有窗口信箱', sent_at: '2026-10-13T02:00:00Z' },
      // 追問信寄失敗，後來重寄成功 → 不列
      { client_code: 'T1', case_id: 'c3', kind: 'followup', status: 'failed', error_code: 'gmail_rejected', error: 'Gmail 拒絕', sent_at: '2026-10-12T02:00:00Z' },
      { client_code: 'T1', case_id: 'c3', kind: 'followup', status: 'sent', error_code: null, error: null, sent_at: '2026-10-12T05:00:00Z' },
      // 週報信不屬於任何案件 → 不列
      { client_code: 'T1', case_id: null, kind: 'weekly_report', status: 'failed', error_code: 'gmail_auth', error: 'x', sent_at: '2026-10-07T02:00:00Z' },
      // 已結案的案件不列
      { client_code: 'T1', case_id: 'c5', kind: 'quote', status: 'failed', error_code: 'gmail_auth', error: 'x', sent_at: '2026-10-08T02:00:00Z' },
      { client_code: 'T2', case_id: 'x1', kind: 'quote', status: 'failed', error_code: 'gmail_auth', error: 'x', sent_at: '2026-10-13T02:00:00Z' },
    ],
    materials: [
      { client_code: 'T1', file_name: '範例錄音.m4a', status: 'failed', error: { code: 'read', message: '檔案讀不到' }, case_id: null, uploaded_at: '2026-12-18T01:00:00Z' },
      { client_code: 'T1', file_name: '範例筆記.txt', status: 'done', error: null, case_id: null, uploaded_at: '2026-10-10T01:00:00Z' },
      { client_code: 'T2', file_name: '別家.txt', status: 'failed', error: { code: 'read', message: 'x' }, case_id: null, uploaded_at: '2026-10-10T01:00:00Z' },
    ],
    calc_results: [
      // 每案看最新一次：c2 最新一次失敗 → 列；c7 先失敗後成功 → 不列
      { id: 'r1', client_code: 'T1', case_id: 'c2', status: 'ok', error: null, created_at: '2026-10-10T01:00:00Z' },
      { id: 'r2', client_code: 'T1', case_id: 'c2', status: 'failed', error: { reason: '需求單缺欄位' }, created_at: '2026-10-11T01:00:00Z' },
      { id: 'r3', client_code: 'T1', case_id: 'c7', status: 'failed', error: { reason: 'x' }, created_at: '2026-10-09T01:00:00Z' },
      { id: 'r4', client_code: 'T1', case_id: 'c7', status: 'ok', error: null, created_at: '2026-10-09T02:00:00Z' },
    ],
  })
  // classify 回傳 ⑦ 的每一列（已排好：先業務段、再急迫程度）
  assert.deepEqual(classify(d, BASE).map((x) => [x.owner, x.label, x.case_no, x.date]), [
    ['範例業務乙', '試算失敗', 'T1-2610-002', '2026-10-11'],
    ['範例業務乙', '報價未送核', 'T1-2610-002', null], // 假資料的草稿報價（RPT-07）
    ['範例業務甲', '寄送失敗', 'T1-2609-004', '2026-10-13'],
    [null, '待指派新案', 'T1-2610-001', '2026-10-08'], // 假資料沒指派的新案（RPT-03）
    [null, '讀取失敗', null, BASE], // 12/18 上傳 → 算基準日當天（Q-120-6）
  ])
  const g = buildReport(d, BASE).todos
  assert.deepEqual(g.map((x) => [x.owner, x.rows.map((y) => [y.category, y.label, y.case_no, y.date])]), [
    ['範例業務乙', [['補件與各種失敗', '試算失敗', 'T1-2610-002', '2026-10-11'], ['補件與各種失敗', '報價未送核', 'T1-2610-002', null]]],
    ['範例業務甲', [['補件與各種失敗', '寄送失敗', 'T1-2609-004', '2026-10-13']]],
    ['待指派', [['補件與各種失敗', '待指派新案', 'T1-2610-001', '2026-10-08'], ['補件與各種失敗', '讀取失敗', null, BASE]]],
  ])
  const failed = g.flatMap((x) => x.rows)
  assert.match(failed.find((x) => x.label === '寄送失敗').todo, /gmail_auth/)
  assert.match(failed.find((x) => x.label === '讀取失敗').todo, /範例錄音\.m4a/)
  assert.match(failed.find((x) => x.label === '試算失敗').todo, /需求單缺欄位/)
})

// ---- ⑦ 待指派的新案（RPT-03）、還沒送核的報價（RPT-07） ----
test('⑦ 待指派的新案、還沒送核的報價：PRD RPT-03、RPT-07 明寫要列（排在補件與各種失敗，位置是推論）', () => {
  const d = {
    client_code: 'T1', people: [people[0]], audit_logs: [], mail_logs: [], materials: [], calc_results: [], approvals: [],
    followup_todos: null, holidays_last_date: null,
    cases: [
      kase({ id: 'n2', case_no: 'T1-2610-102', customer_name: '範例待補', owner_person_id: null, stage: '可行性評估', status: '待補資料', created_on: '2026-10-13' }),
      kase({ id: 'n1', case_no: 'T1-2610-101', customer_name: '範例新案', owner_person_id: null, stage: '可行性評估', created_on: '2026-10-14' }),
      kase({ id: 'n3', case_no: 'T1-2610-103', customer_name: '範例已結案', owner_person_id: null, status: '未成交結案' }), // 結案：不列
      kase({ id: 'n4', case_no: 'T1-2609-104', customer_name: '範例匯入', owner_person_id: null, is_imported: true }), // 匯入的不是新案（STG-05）
      kase({ id: 'n5', case_no: 'T1-2610-105', customer_name: '範例已指派', owner_person_id: 'p-a' }), // 已指派：不列
      kase({ id: 'n6', case_no: 'T1-2610-100', customer_name: '範例沒日期', owner_person_id: null, created_on: null }), // 建立日空值：排在同類最後
      kase({ id: 'd1', case_no: 'T1-2610-111', customer_name: '範例草稿', owner_person_id: 'p-a' }), // 最新一版還沒送核 → 列
      kase({ id: 'd2', case_no: 'T1-2610-112', customer_name: '範例改版', owner_person_id: 'p-a' }), // 最新一版已寄出 → 不列
      kase({ id: 'd3', case_no: 'T1-2610-113', customer_name: '範例結案草稿', owner_person_id: 'p-a', status: '未成交結案' }), // 結案：不列
      kase({ id: 'd4', case_no: 'T1-2610-114', customer_name: '範例送核中', owner_person_id: 'p-a' }), // 已送核：在 ④，不在這裡
      kase({ id: 'd5', case_no: 'T1-2610-115', customer_name: '範例核完', owner_person_id: 'p-a' }), // 核完還沒寄：不是還沒送核
      kase({ id: 'x1', client_code: 'T2', case_no: 'T2-2610-101', customer_name: '別家新案', owner_person_id: null, created_on: '2026-10-14' }),
    ],
    quotes: [
      quote({ id: 'a1', case_id: 'd1', version_no: 1, status: 'draft' }),
      quote({ id: 'a2', case_id: 'd2', version_no: 1, status: 'draft' }), // 舊的草稿，已被新版取代
      quote({ id: 'a3', case_id: 'd2', version_no: 2, status: 'sent', sent_on: '2026-10-01' }),
      quote({ id: 'a4', case_id: 'd3', version_no: 1, status: 'draft' }),
      quote({ id: 'a5', case_id: 'd4', version_no: 1, status: 'submitted' }),
      quote({ id: 'a6', case_id: 'd5', version_no: 1, status: 'approved' }),
      quote({ id: 'a7', case_id: 'd1', version_no: 0, status: 'sent', sent_on: '2026-09-01' }), // 版本編號小，不是最新
      quote({ id: 'ax', client_code: 'T2', case_id: 'x1', version_no: 1, status: 'draft' }),
    ],
  }
  const rows = classify(d, BASE)
  assert.deepEqual(rows.map((x) => [x.owner, x.category, x.label, x.case_no, x.date]), [
    ['範例業務乙', '補件與各種失敗', '報價未送核', 'T1-2610-111', null],
    [null, '補件與各種失敗', '待指派新案', 'T1-2610-102', '2026-10-13'],
    [null, '補件與各種失敗', '待指派新案', 'T1-2610-101', '2026-10-14'],
    [null, '補件與各種失敗', '待指派新案', 'T1-2610-100', null],
  ])
  // 輸入順序打亂，結果一樣（NFR-01）
  const shuffled = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, Array.isArray(v) ? [...v].reverse() : v]))
  assert.deepEqual(classify(shuffled, BASE), rows)
  const g = buildReport(d, BASE).todos
  assert.deepEqual(g.map((x) => [x.owner, x.rows.map((y) => [y.label, y.case_no])]), [
    ['範例業務乙', [['報價未送核', 'T1-2610-111']]],
    ['待指派', [['待指派新案', 'T1-2610-102'], ['待指派新案', 'T1-2610-101'], ['待指派新案', 'T1-2610-100']]], // 同類依日期（建立日，空值最後）再依案件編號
  ])
  const all = g.flatMap((x) => x.rows)
  assert.match(all.find((x) => x.label === '待指派新案').todo, /指派負責業務/)
  assert.match(all.find((x) => x.label === '報價未送核').todo, /送核/)
  const text = reportText(buildReport(d, BASE))
  assert.match(text, /【待指派】/)
  assert.match(text, /報價未送核｜T1-2610-111 範例草稿/)
  assert.ok(!text.includes('T2-') && !text.includes('別家'))
  // ④ 等待核准只算已送核的，還沒送核的不算（RPT-07）
  assert.deepEqual(buildReport(d, BASE).awaiting_approval.items.map((x) => x.case_no), ['T1-2610-114'])
})

// ---- ⑧ 本週人工操作件數（STG-06）、⑨ 假日表（FUP-09） ----
test('⑧ 本週人工操作件數：補登紀錄的完成日落在區間內（台北日期與基準日取較早，STG-06、Q-120-6）', () => {
  const d = baseData({
    audit_logs: [
      { client_code: 'T1', entity: 'cases', case_id: 'c7', action: 'manual', detail: { content: '電話確認範圍', done_at: '2026-10-09T03:00:00Z' }, at: '2026-12-18T03:00:00Z' },
      { client_code: 'T1', entity: 'cases', case_id: 'c3', action: 'manual', detail: { content: '口頭確認', done_at: '2026-12-18T03:00:00Z' }, at: '2026-12-18T03:00:00Z' },
      { client_code: 'T1', entity: 'cases', case_id: 'c3', action: 'manual', detail: { content: '更早的', done_at: '2026-10-01T03:00:00Z' }, at: '2026-12-18T03:00:00Z' },
      { client_code: 'T1', entity: 'cases', case_id: 'c3', action: 'stage', from_value: '提案', to_value: '範圍確認', at: '2026-10-10T03:00:00Z' },
      { client_code: 'T2', entity: 'cases', case_id: 'x1', action: 'manual', detail: { content: '別家', done_at: '2026-10-10T03:00:00Z' }, at: '2026-10-10T03:00:00Z' },
    ],
  })
  assert.deepEqual(buildReport(d, BASE).manual_ops, { count: 2 })
})

test('⑨ 最後一行：假日表涵蓋到哪一天；空的寫「假日表還沒有資料」（FUP-09）', () => {
  assert.deepEqual(buildReport(baseData(), BASE).holidays, { last_date: '2026-12-31', text: '假日表涵蓋到 2026-12-31' })
  assert.deepEqual(buildReport(baseData({ holidays_last_date: null }), BASE).holidays, { last_date: null, text: '假日表還沒有資料' })
  const lines = reportText(buildReport(baseData(), BASE)).trimEnd().split('\n')
  assert.equal(lines.at(-1), '⑨ 假日表涵蓋到 2026-12-31')
})

// ---- AC-9 只含這一家（PERM-02、RPT-04、設計 INV-1） ----
test('AC-9 混了兩家的資料：週報只有指定那一家', () => {
  const r = buildReport(baseData({
    followup_todos: [{ case_id: 'x1', category: '追問逾期', date: '2026-10-12', note: null }],
  }), BASE)
  const text = JSON.stringify(r) + reportText(r)
  for (const w of ['T2-', '別家', '777', 'x1']) assert.ok(!text.includes(w), `出現別家的資料：${w}`)
  // 換成產出 T2 的週報，只看得到 T2
  const t2 = buildReport({ ...baseData(), client_code: 'T2' }, BASE)
  assert.deepEqual(t2.new_cases.items, [{ case_no: 'T2-2610-001', customer: '別家客戶' }])
  assert.equal(t2.sent_quotes.total_net, 777000)
  assert.ok(!JSON.stringify(t2).includes('T1-'))
})

// ---- 內容順序與結果固定（RPT-02、18.5、NFR-01） ----
test('內容依 18.5 的順序 ①～⑨；信件純文字照同一順序，金額加千分位（RPT-02、18.5）', () => {
  const r = buildReport(baseData(), BASE)
  assert.deepEqual(Object.keys(r), [
    'client_code', 'base_date', 'range',
    'new_cases', 'stages', 'sent_quotes', 'awaiting_approval', 'overdue_followups', 'expiring_quotes', 'todos', 'manual_ops', 'holidays',
  ])
  const text = reportText(r)
  const at = ['主管週報 10/8–10/14', '①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨'].map((m) => text.indexOf(m))
  assert.ok(at.every((i) => i >= 0), text)
  assert.deepEqual([...at].sort((a, b) => a - b), at, '順序要照 18.5')
  assert.match(text, /③ 本週寄出報價：2 份，未稅合計 1,031,000 元/)
  assert.match(text, /845,000 元（違規）/)
  assert.match(text, /② 各階段件數（未結案）：可行性評估 2、提案 2、範圍確認 0、議價 1、簽約 0；本週成交 1、本週未成交結案 0/)
})

test('同一份資料、同一個基準日，結果逐字相同；輸入順序不影響結果（NFR-01、設計 INV-3）', () => {
  const d = baseData({
    followup_todos: [
      { case_id: 'c7', category: '追問逾期', date: '2026-10-12', note: null },
      { case_id: 'c3', category: '追問逾期', date: '2026-10-12', note: null },
    ],
  })
  const a = buildReport(d, BASE)
  const shuffled = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, Array.isArray(v) ? [...v].reverse() : v]))
  const b = buildReport(shuffled, BASE)
  assert.deepEqual(b, a)
  assert.equal(reportText(b), reportText(a))
  assert.equal(JSON.stringify(buildReport(d, BASE)), JSON.stringify(a))
})

test('不讀資料庫、不用 AI、不看電腦時間（CORE-03、NFR-01）', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('./rules.js', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /^\s*import\s/m, 'rules.js 不 import 任何東西')
  assert.doesNotMatch(src, /Date\.now|new Date\(\)|fetch\(|Math\.random/)
})
