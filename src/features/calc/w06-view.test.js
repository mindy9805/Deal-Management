// W06 資料轉換的測試（步驟 5-d，T-12）。規則：CALC-06、CALC-07、CALC-09、QUOTE-02、APV-05、PERM-03、CORE-03
// 只用虛構的「範例」資料。數字是任意取的整數，用來確認畫面資料「原樣照搬」，不是試算的預期值。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildW06View } from './w06-view.js'

const people = [
  { id: 'p-sales', name: '範例業務', system_role: 'sales' },
  { id: 'p-other', name: '範例同事', system_role: 'sales' },
  { id: 'p-mgr', name: '範例主管', system_role: 'manager' },
  { id: 'p-gm', name: '範例總經理', system_role: 'gm' },
]
const caseRow = {
  id: 'case-1', case_no: 'C-001', customer_name: '範例公司', contact_name: '範例窗口', stage: '提案',
  owner_person_id: 'p-sales', is_imported: false,
}
const requirement = { id: 'req-1', status: 'confirmed', version_no: 2, field_values: { budget_field: '90000' } }
const config = { id: 'cfg-1', config_name: '產業設定（範例）', version_no: 3, fields: [{ code: 'budget_field', lead_key: '預算' }, { code: 'guests' }] }
const okCalc = {
  id: 'calc-1', status: 'ok', requirement_version_id: 'req-1', created_at: '2026-10-14T01:30:00+00:00',
  inputs: {
    run_by_person_id: 'p-sales',
    used_fields: [{ code: 'guests', name: '來賓人數', value: 180, value_display: '180' }],
    manual_items: [
      { key: 'manual-1', name: '範例燈條', amount: 3000, author_person_id: 'p-sales' },
      { key: 'manual-2', name: '範例雨備', amount: 500, author_person_id: 'p-other' },
    ],
  },
  derived: [{ code: 'staff', name: '執行人員', value: '4', value_display: '4' }],
  items: [
    { key: 'survey', code: 'survey', name: '場勘', category: '前置', formula: 'site_survey', amount: 8000, manual: false },
    { key: 'manual-1', code: null, name: '範例燈條', category: '手動項目', formula: null, amount: 3000, manual: true, author_person_id: 'p-sales' },
    { key: 'manual-2', code: null, name: '範例雨備', category: '手動項目', formula: null, amount: 500, manual: true, author_person_id: 'p-other' },
  ],
  cost: 11500, mgmt_fee: 1150, suggested_price: 18000, floor_price: 15000, gross: 18900, margin: '0.3',
  summary: { cost_plus_mgmt: 12650, tax: 900, margin_pct_1dp: '29.7', negotiation: { kind: 'room', label: '可議價空間', amount: 75000 } },
  error: null,
}
const draftQuote = {
  id: 'q-3', version_no: 3, status: 'draft', calc_result_id: 'calc-1', price_net: 18000, tax: 900, gross: 18900, margin: '0.297',
  below_floor_reason: null, approval_level: 'manager', is_imported: false, created_at: '2026-10-14T02:00:00+00:00',
  created_by_person_id: 'p-sales', submitted_at: null,
  summary: {
    floor_price: 15000, suggested_price: 18000, below_floor: false, margin_pct_1dp: '29.7', margin_pct_2dp: '29.72', change_kind: 'manual_item',
    prev_price_net: 17000, base: 'calc', approval_reasons: ['毛利率 29.72% 不低於門檻 15%；含稅 18,900 未達 2,000,000 → 只需業務主管'],
  },
}
// ready：資料庫函式 calc_ready 的回答
const ready = { ready: true, version_id: 'req-1', reasons: [] }
const base = { caseRow, people, requirement, config, calc: okCalc, quotes: [draftQuote], approvals: [], whoPersonId: 'p-sales', ready }

test('成功的試算：金額原樣照搬，不重算（CORE-03）', () => {
  const { view } = buildW06View(base)
  assert.equal(view.calc.status, 'ok')
  assert.equal(view.calc.cost, 11500)
  assert.equal(view.calc.mgmt_fee, 1150)
  assert.equal(view.calc.cost_plus_mgmt, 12650)
  assert.equal(view.calc.suggested_price, 18000)
  assert.equal(view.calc.floor_price, 15000)
  assert.equal(view.calc.price_with_tax, 18900)
  assert.equal(view.calc.margin_pct, '29.7%')
  assert.deepEqual(view.calc.negotiation, { kind: 'room', label: '可議價空間', amount: 75000 })
  assert.equal(view.calc.by_name, '範例業務')
  assert.equal(view.calc.at, '2026-10-14T01:30:00+00:00')
  assert.deepEqual(view.calc.inputs, [{ code: 'guests', name: '來賓人數', value_display: '180' }])
  assert.deepEqual(view.calc.derived, [{ code: 'staff', name: '執行人員', value_display: '4' }])
})

test('案件資訊：負責業務姓名、設定名稱與版號、預算讀設定檔標「預算」的那個欄位（CORE-01）', () => {
  const { view } = buildW06View(base)
  assert.deepEqual(view.case, {
    case_no: 'C-001', customer_name: '範例公司', stage: '提案', owner_name: '範例業務', contact_name: '範例窗口',
    config_label: '產業設定（範例） v3', budget: '90000',
  })
  assert.equal(view.requirement.status, 'confirmed')
  assert.equal(view.requirement.version_no, 2)
  assert.equal(view.preview_to, '/cases/C-001/quote')
})

test('沒有預算欄位或沒有值：預算是空的，不猜（CALC-06）', () => {
  assert.equal(buildW06View({ ...base, config: { ...config, fields: [{ code: 'guests' }] } }).view.case.budget, null)
  assert.equal(buildW06View({ ...base, requirement: { ...requirement, field_values: {} } }).view.case.budget, null)
  assert.equal(buildW06View({ ...base, config: null }).view.case.config_label, null)
})

test('手動項目：標填寫人，只有填寫人本人 can_remove 才是 true（QUOTE-02）', () => {
  const items = buildW06View(base).view.calc.items
  const byKey = Object.fromEntries(items.map((i) => [i.key, i]))
  assert.equal(byKey.survey.manual, false)
  assert.equal(byKey.survey.can_remove, undefined)
  assert.equal(byKey['manual-1'].author_name, '範例業務')
  assert.equal(byKey['manual-1'].can_remove, true)
  assert.equal(byKey['manual-2'].author_name, '範例同事')
  assert.equal(byKey['manual-2'].can_remove, false)
})

test('負責業務才能操作；主管、總經理、其他業務只看（PERM-03、CORE-02）', () => {
  assert.equal(buildW06View(base).view.can_edit, true)
  assert.equal(buildW06View({ ...base, whoPersonId: 'p-mgr' }).view.can_edit, false)
  assert.equal(buildW06View({ ...base, whoPersonId: 'p-gm' }).view.can_edit, false)
  assert.equal(buildW06View({ ...base, whoPersonId: 'p-other' }).view.can_edit, false)
  assert.equal(buildW06View({ ...base, whoPersonId: null }).view.can_edit, false)
  // 別人不能刪手動項目
  const items = buildW06View({ ...base, whoPersonId: 'p-mgr' }).view.calc.items
  assert.ok(items.every((i) => !i.can_remove))
})

test('報價這一版：金額、層級、理由原樣照搬（APV-02、APV-05）', () => {
  const { quote } = buildW06View(base).view
  assert.equal(quote.id, 'q-3')
  assert.equal(quote.version_no, 3)
  assert.equal(quote.status, 'draft')
  assert.equal(quote.status_label, '草稿')
  assert.equal(quote.price_net, 18000)
  assert.equal(quote.tax, 900)
  assert.equal(quote.gross, 18900)
  assert.equal(quote.margin_pct, '29.7%')
  assert.equal(quote.level_label, '只需業務主管')
  assert.deepEqual(quote.level_reasons, draftQuote.summary.approval_reasons)
  assert.equal(quote.below_floor, false)
  assert.equal(quote.below_floor_reason, null)
  assert.equal(quote.floor_price, 15000)
  assert.equal(quote.base_label, null)
  assert.equal(quote.reject, null)
  assert.deepEqual(quote.approvals, [])
})

test('要加總經理的層級文字（APV-02）', () => {
  const quote = { ...draftQuote, approval_level: 'manager_gm' }
  assert.equal(buildW06View({ ...base, quotes: [quote] }).view.quote.level_label, '業務主管＋總經理')
})

test('各種狀態的中文標籤（APV-01）', () => {
  const labels = { draft: '草稿', submitted: '送核中', approved: '已核准', rejected: '退回', sent: '已寄出' }
  for (const [status, label] of Object.entries(labels)) {
    assert.equal(buildW06View({ ...base, quotes: [{ ...draftQuote, status }] }).view.quote.status_label, label)
  }
})

test('低於底價：理由顯示在這一版（CALC-07、CORE-04）', () => {
  const low = { ...draftQuote, price_net: 14000, below_floor_reason: '範例：客戶長期合作', summary: { ...draftQuote.summary, below_floor: true } }
  const { quote } = buildW06View({ ...base, quotes: [low] }).view
  assert.equal(quote.below_floor, true)
  assert.equal(quote.below_floor_reason, '範例：客戶長期合作')
})

test('退回：顯示原因、關卡、核准人；總經理代核主管關要標代理（APV-01、CORE-02）', () => {
  const submitted = { ...draftQuote, status: 'rejected', submitted_at: '2026-10-14T03:00:00+00:00' }
  const approvals = [
    { id: 'a0', quote_id: 'q-3', step: 'manager', decision: 'approved', reason: '上一輪的核准', approver_person_id: 'p-mgr', decided_at: '2026-10-13T03:00:00+00:00', is_imported: false },
    { id: 'a1', quote_id: 'q-3', step: 'manager', decision: 'rejected', reason: '請再確認人數', approver_person_id: 'p-gm', decided_at: '2026-10-14T04:00:00+00:00', is_imported: false },
  ]
  const { quote } = buildW06View({ ...base, quotes: [submitted], approvals }).view
  assert.equal(quote.status_label, '退回')
  assert.deepEqual(quote.reject, { reason: '請再確認人數', step_label: '業務主管', approver_name: '範例總經理', is_proxy: true, at: '2026-10-14T04:00:00+00:00' })
  // 只列這一輪（送核時間之後）
  assert.equal(quote.approvals.length, 1)
  assert.deepEqual(quote.approvals[0], {
    step_label: '業務主管', decision_label: '退回', approver_name: '範例總經理', is_proxy: true, reason: '請再確認人數', at: '2026-10-14T04:00:00+00:00',
  })
})

test('核准紀錄依時間排列；總經理自己的關卡不算代理（APV-01）', () => {
  const submitted = { ...draftQuote, status: 'approved', approval_level: 'manager_gm', submitted_at: '2026-10-14T03:00:00+00:00' }
  const approvals = [
    { id: 'a2', quote_id: 'q-3', step: 'gm', decision: 'approved', reason: null, approver_person_id: 'p-gm', decided_at: '2026-10-14T05:00:00+00:00', is_imported: false },
    { id: 'a1', quote_id: 'q-3', step: 'manager', decision: 'approved', reason: '同意', approver_person_id: 'p-mgr', decided_at: '2026-10-14T04:00:00+00:00', is_imported: false },
  ]
  const { quote } = buildW06View({ ...base, quotes: [submitted], approvals }).view
  assert.deepEqual(quote.approvals.map((a) => [a.step_label, a.decision_label, a.is_proxy]), [['業務主管', '核准', false], ['總經理', '核准', false]])
  assert.equal(quote.reject, null)
})

test('改價紀錄：每一版一列，新的在上面，帶前一版價格與原因（CALC-07）', () => {
  const v2 = {
    ...draftQuote, id: 'q-2', version_no: 2, status: 'superseded', price_net: 17000, below_floor_reason: null,
    summary: { ...draftQuote.summary, prev_price_net: 16000, change_kind: 'reprice' }, created_at: '2026-10-14T01:40:00+00:00',
  }
  const v1 = {
    ...draftQuote, id: 'q-1', version_no: 1, status: 'superseded', price_net: 16000,
    summary: { ...draftQuote.summary, prev_price_net: null, change_kind: 'calc' }, created_at: '2026-10-14T01:30:00+00:00',
  }
  const { history } = buildW06View({ ...base, quotes: [draftQuote, v2, v1] }).view
  assert.deepEqual(history.map((h) => h.version_no), [3, 2, 1])
  assert.deepEqual(history.map((h) => h.kind_label), ['手動項目', '改價', '試算'])
  assert.equal(history[0].from_price, 17000)
  assert.equal(history[0].to_price, 18000)
  assert.equal(history[0].by_name, '範例業務')
  assert.equal(history[2].from_price, null)
})

test('試算失敗：只有錯誤與位置，沒有任何金額；手動項目仍列出讓填寫人可以刪（CALC-09、QUOTE-02）', () => {
  const failed = {
    id: 'calc-2', status: 'failed', requirement_version_id: 'req-1', created_at: '2026-10-14T01:50:00+00:00',
    inputs: { run_by_person_id: 'p-sales', manual_items: [{ key: 'manual-1', name: '範例燈條', amount: 3000, author_person_id: 'p-sales' }] },
    derived: null, items: null, cost: null, mgmt_fee: null, suggested_price: null, floor_price: null, gross: null, margin: null, summary: null,
    error: { reason: '欄位「來賓人數」沒有值', sheet: '計價項目', row: 5, code: 'stage', missing_fields: ['guests'], config_name: '產業設定（範例）' },
  }
  const { view } = buildW06View({ ...base, calc: failed, quotes: [] })
  assert.equal(view.calc.status, 'failed')
  assert.equal(view.calc.error.reason, '欄位「來賓人數」沒有值')
  assert.equal(view.calc.error.where, '計價項目第 5 列 stage')
  assert.deepEqual(view.calc.error.missing_fields, ['guests'])
  for (const key of ['cost', 'mgmt_fee', 'cost_plus_mgmt', 'suggested_price', 'floor_price', 'price_with_tax', 'margin_pct', 'negotiation']) {
    assert.equal(view.calc[key] ?? null, null, key)
  }
  assert.deepEqual(view.calc.items, [
    { key: 'manual-1', code: null, name: '範例燈條', category: '手動項目', formula: null, amount: null, manual: true, author_name: '範例業務', can_remove: true },
  ])
  assert.equal(view.quote, null)
})

test('失敗但沒有位置：where 是空的（CALC-09）', () => {
  const failed = { ...okCalc, status: 'failed', items: null, derived: null, error: { reason: '設定檔沒有計價項目', sheet: null, row: null, code: null, missing_fields: [] } }
  assert.equal(buildW06View({ ...base, calc: failed, quotes: [] }).view.calc.error.where, null)
})

test('需求單狀態：已確認、待確認、沒有（REQ-11）', () => {
  assert.equal(buildW06View({ ...base, requirement: { ...requirement, status: 'pending' } }).view.requirement.status, 'pending')
  assert.equal(buildW06View({ ...base, requirement: { ...requirement, status: 'draft' } }).view.requirement.status, 'pending')
  const none = buildW06View({ ...base, requirement: null, calc: null, quotes: [] }).view
  assert.equal(none.requirement.status, 'none')
  assert.equal(none.calc, null)
  assert.equal(none.quote, null)
})

test('匯入的既有案件：沒有試算、只有報價，標「由追蹤表推算」（STG-05、CALC-07）', () => {
  const imported = {
    id: 'q-imp', version_no: 1, status: 'approved', calc_result_id: null, price_net: 318000, tax: 15900, gross: 333900, margin: '0.25',
    below_floor_reason: null, approval_level: null, is_imported: true, created_at: '2026-09-01T00:00:00+00:00', created_by_person_id: null,
    submitted_at: null, summary: null,
  }
  const { view } = buildW06View({ ...base, caseRow: { ...caseRow, is_imported: true }, requirement: null, calc: null, quotes: [imported] })
  assert.equal(view.calc, null)
  assert.equal(view.quote.base_label, '由追蹤表推算')
  assert.equal(view.quote.price_net, 318000)
  assert.equal(view.quote.margin_pct, null)
  assert.equal(view.quote.level_label, null)
  assert.equal(view.quote.floor_price, null)
})

test('已被新版本取代的報價不顯示成目前這一版；有已核准的舊版就顯示它', () => {
  const stale = { ...draftQuote, status: 'superseded' }
  assert.equal(buildW06View({ ...base, quotes: [stale] }).view.quote, null)
  const approved = { ...draftQuote, id: 'q-2', version_no: 2, status: 'approved' }
  assert.equal(buildW06View({ ...base, quotes: [stale, approved] }).view.quote.id, 'q-2')
})

test('函式本身不做金額加減乘除（CORE-03）', async () => {
  const { readFileSync } = await import('node:fs')
  const code = readFileSync(new URL('./w06-view.js', import.meta.url), 'utf8')
    .split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).map((line) => line.replace(/\/\/.*$/, '')).join('\n')
  assert.ok(!/(\w|\))\s*[*/]\s*(\w|\()/.test(code.replace(/'[^']*'|"[^"]*"|`[^`]*`|\/[^/\n]+\/[gimsuy]*/g, '')), '出現乘除')
  assert.ok(!/\b(price_net|gross|cost|amount|margin|tax|floor_price)\w*\s*[-+]\s*\w/.test(code), '出現金額加減')
})

test('預算：需求單欄位存成 { value, raw… } 時顯示 value（CALC-06、REQ-01）', () => {
  const boxedReq = { ...requirement, field_values: { budget_field: { raw: '90000', value: 90000, basis: 'material', sources: [] } } }
  assert.equal(buildW06View({ ...base, requirement: boxedReq }).view.case.budget, 90000)
  const empty = { ...requirement, field_values: { budget_field: { raw: null, value: null, basis: null, sources: [] } } }
  assert.equal(buildW06View({ ...base, requirement: empty }).view.case.budget, null)
})

const notReady = (reason) => ({ ready: false, version_id: 'req-1', reasons: [reason] })

test('能不能試算照 calc_ready：待確認、待補資料、被擋住、沒有需求單都鎖住並說明原因（REQ-11、REQ-14）', () => {
  for (const [reason, text] of [['not_confirmed', /需求單還沒確認/], ['not_lead', /待補資料/], ['blocked', /選項外/]]) {
    const { view } = buildW06View({ ...base, ready: notReady(reason) })
    assert.equal(view.requirement.calc_locked, true, reason)
    assert.match(view.requirement.lock_text, text)
    assert.doesNotMatch(view.requirement.lock_text, /試算鎖住中/)
  }
  const none = buildW06View({ ...base, requirement: null, calc: null, quotes: [], ready: { ready: false, version_id: null, reasons: ['no_requirement'] } }).view
  assert.equal(none.requirement.calc_locked, true)
  assert.match(none.requirement.lock_text, /還沒有需求單/)
  const open = buildW06View(base).view
  assert.equal(open.requirement.calc_locked, false)
  assert.equal(open.requirement.lock_text, null)
  assert.equal(open.requirement.stale, false)
  assert.equal(open.requirement_to, '/cases/C-001/requirements')
})

test('需求單改版並重新確認後，舊版的試算標為過期（REQ-11、FLOW-03）', () => {
  const newer = { ...requirement, id: 'req-2', version_no: 3 }
  const { view } = buildW06View({ ...base, requirement: newer, ready: { ready: true, version_id: 'req-2', reasons: [] } })
  assert.equal(view.requirement.stale, true)
  assert.equal(view.requirement.calc_locked, false)
})

test('匯入案件沒有試算：只有需求單待確認才鎖，仍可用舊報價改價（Q-067-7、STG-05）', () => {
  const imported = { ...base, caseRow: { ...caseRow, is_imported: true }, calc: null }
  assert.equal(buildW06View({ ...imported, ready: notReady('not_lead') }).view.requirement.calc_locked, false)
  assert.equal(buildW06View({ ...imported, requirement: null, ready: notReady('no_requirement') }).view.requirement.calc_locked, false)
  const pending = { ...requirement, status: 'pending' }
  assert.equal(buildW06View({ ...imported, requirement: pending, ready: notReady('not_confirmed') }).view.requirement.calc_locked, true)
})

test('試算失敗是設定檔的錯、而且已有新的生效版：提示到需求單重新整理（CALC-09）', () => {
  const failed = { id: 'calc-2', status: 'failed', requirement_version_id: 'req-1', industry_config_id: 'cfg-1', inputs: {}, error: { reason: '公式錯', sheet: '計價項目', problems: [] } }
  const of = (over) => buildW06View({ caseRow, people, requirement, config, calc: failed, ...over }).view.newer_config
  assert.equal(of({ activeConfigId: 'cfg-9' }), true)
  assert.equal(of({ activeConfigId: 'cfg-1' }), false)
  assert.equal(of({ activeConfigId: null }), false)
  assert.equal(of({ activeConfigId: 'cfg-9', calc: okCalc }), false)
})

test('試算失敗是設定檔的錯：顯示要通知匯入設定檔的業務主管與姓名；缺欄位不顯示（CALC-09，步驟 8 AC-3）', () => {
  const imported = { ...config, imported_by_person_id: 'p-m' }
  const withManager = [...people, { id: 'p-m', name: '範例主管', system_role: 'manager' }]
  const failed = (error) => ({ id: 'calc-3', status: 'failed', requirement_version_id: 'req-1', industry_config_id: 'cfg-1', inputs: {}, error })
  const badFormula = { reason: '公式錯', sheet: '計價項目', row: 4, problems: [{ sheet: '計價項目' }] }
  const of = (calc, over = {}) => buildW06View({ caseRow, people: withManager, requirement, config: imported, calc, ...over }).view.notify_manager
  assert.deepEqual(of(failed(badFormula)), { name: '範例主管' })
  assert.equal(of(failed({ reason: '缺數量', sheet: '需求欄位', missing_fields: ['guests'], problems: [{ sheet: '需求欄位' }] })), null)
  assert.equal(of(okCalc), null)
  // 匯入的人沒記或不在名單：仍提醒，但不寫名字
  assert.deepEqual(of(failed(badFormula), { config: config }), { name: null })
  // 已經有修好的新版：改提示重新整理需求單，不再請人通知主管
  assert.equal(of(failed(badFormula), { activeConfigId: 'cfg-9' }), null)
  // 失敗時用的不是畫面讀到的這一版：不猜是誰匯入的
  assert.deepEqual(of({ ...failed(badFormula), industry_config_id: 'cfg-0' }), { name: null })
})
