// W08 核准匣資料轉換的測試（步驟 5-d，T-13）。規則：APV-01、APV-02、APV-04、APV-06、CORE-02、CORE-03、CORE-04、PERM-02
// 只用虛構的「範例」資料。數字是任意取的整數，用來確認「原樣照搬」，不是試算的預期值。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildW08, decisionDone, decisionErrorText } from './w08-view.js'

const people = [
  { id: 'p-sales', name: '範例業務', system_role: 'sales' },
  { id: 'p-mgr', name: '範例主管', system_role: 'manager' },
  { id: 'p-gm', name: '範例總經理', system_role: 'gm' },
]
const cases = [
  { id: 'case-1', case_no: 'C-001', customer_name: '範例公司甲', owner_person_id: 'p-sales' },
  { id: 'case-2', case_no: 'C-002', customer_name: '範例公司乙', owner_person_id: 'p-mgr' },
  { id: 'case-3', case_no: 'C-003', customer_name: '範例公司丙', owner_person_id: 'p-sales' },
]
const summary = {
  cost: 11500, mgmt_fee: 1150, cost_plus_mgmt: 12650, suggested_price: 18000, floor_price: 15000, margin_pct_1dp: '29.7', margin_pct_2dp: '29.72',
  below_floor: false, approval_reasons: ['毛利率 29.72% 不低於門檻 15%；含稅 18,900 未達 2,000,000 → 只需業務主管'], negotiation: { kind: 'enough', label: '預算充足', amount: null },
}
const quote = (over) => ({
  id: 'q-1', case_id: 'case-1', version_no: 1, status: 'submitted', price_net: 18000, tax: 900, gross: 18900, margin: '0.297',
  below_floor_reason: null, approval_level: 'manager', submitted_at: '2026-10-14T03:00:00+00:00', submitted_by_person_id: 'p-sales', summary, ...over,
})
const onlyManager = quote({ id: 'q-1' })
const needGm = quote({
  id: 'q-2', case_id: 'case-2', version_no: 2, approval_level: 'manager_gm', submitted_at: '2026-10-14T02:00:00+00:00', submitted_by_person_id: 'p-mgr',
  summary: { ...summary, approval_reasons: ['含稅 2,100,000 達 2,000,000 → 業務主管＋總經理'] },
})
const decided = (over) => ({ id: 'a-1', quote_id: 'q-2', step: 'manager', decision: 'approved', reason: null, approver_person_id: 'p-mgr', decided_at: '2026-10-14T04:00:00+00:00', is_imported: false, ...over })
const base = { quotes: [onlyManager, needGm], approvals: [], cases, people }

test('業務主管：待核清單是主管關還沒決定的送核中報價，送核早的在前（APV-01）', () => {
  const { rows, tabs } = buildW08({ role: 'manager', ...base })
  assert.equal(tabs, null)
  assert.deepEqual(rows.map((r) => r.id), ['q-2', 'q-1'])
  assert.equal(rows[1].case_no, 'C-001')
  assert.equal(rows[1].customer_name, '範例公司甲')
  assert.equal(rows[1].submitter_name, '範例業務')
  assert.equal(rows[1].level_label, '只需業務主管')
  assert.equal(rows[0].level_label, '業務主管＋總經理')
})

test('主管自己負責的案子也在清單裡，可以自己核（CORE-02）', () => {
  const { rows } = buildW08({ role: 'manager', ...base })
  assert.ok(rows.some((r) => r.case_no === 'C-002' && r.submitter_name === '範例主管'))
})

test('主管關核准後：離開主管清單，進總經理的「待我加核」（APV-01）', () => {
  const approvals = [decided()]
  assert.deepEqual(buildW08({ role: 'manager', ...base, approvals }).rows.map((r) => r.id), ['q-1'])
  const gm = buildW08({ role: 'gm', tab: 'add', ...base, approvals })
  assert.deepEqual(gm.rows.map((r) => r.id), ['q-2'])
  assert.equal(gm.rows[0].manager_name, '範例主管')
  assert.equal(gm.rows[0].manager_decided_at, '2026-10-14T04:00:00+00:00')
  assert.equal(gm.rows[0].reason, '含稅 2,100,000 達 2,000,000 → 業務主管＋總經理')
})

test('總經理有兩個頁籤：待我加核、代核（主管不在時）；主管關未決的才出現在代核（CORE-02）', () => {
  const approvals = [decided()]
  const add = buildW08({ role: 'gm', tab: 'add', ...base, approvals })
  assert.deepEqual(add.tabs.map((t) => [t.key, t.label, t.count, t.selected]), [['add', '待我加核', 1, true], ['proxy', '代核（主管不在時）', 1, false]])
  const proxy = buildW08({ role: 'gm', tab: 'proxy', ...base, approvals })
  assert.deepEqual(proxy.rows.map((r) => r.id), ['q-1'])
  assert.equal(proxy.tabs[1].selected, true)
  // 沒有指定頁籤時預設待我加核
  assert.equal(buildW08({ role: 'gm', ...base, approvals }).tabs[0].selected, true)
})

test('代核：主管關未決時，要加總經理的報價也能在代核頁籤處理（CORE-02）', () => {
  const proxy = buildW08({ role: 'gm', tab: 'proxy', ...base })
  assert.deepEqual(proxy.rows.map((r) => r.id), ['q-2', 'q-1'])
})

test('只算這一輪：送核之前的核准、匯入的核准都不算（APV-01）', () => {
  const approvals = [decided({ decided_at: '2026-10-14T01:00:00+00:00' }), decided({ id: 'a-2', is_imported: true })]
  assert.deepEqual(buildW08({ role: 'manager', ...base, approvals }).rows.map((r) => r.id), ['q-2', 'q-1'])
  assert.equal(buildW08({ role: 'gm', tab: 'add', ...base, approvals }).rows.length, 0)
})

test('不是送核中的報價不出現：草稿、退回、已核准、已被取代（APV-08）', () => {
  const others = ['draft', 'rejected', 'approved', 'sent', 'superseded'].map((status, i) => quote({ id: `x-${i}`, status }))
  assert.equal(buildW08({ role: 'manager', ...base, quotes: others }).rows.length, 0)
})

test('業務不看核准匣（PERM-01）', () => {
  assert.deepEqual(buildW08({ role: 'sales', ...base }).rows, [])
})

test('明細：內部數字原樣照搬，不重算（CORE-03）', () => {
  const { detail } = buildW08({ role: 'manager', ...base }).rows.find((r) => r.id === 'q-1')
  assert.deepEqual(detail.internal, [
    { item: '成本', value: 11500, kind: 'money' },
    { item: '管理費', value: 1150, kind: 'money' },
    { item: '成本＋管理費', value: 12650, kind: 'money' },
    { item: '建議報價（未稅）', value: 18000, kind: 'money' },
    { item: '公司底價', value: 15000, kind: 'money' },
    { item: '這次報價（未稅）', value: 18000, kind: 'money' },
    { item: '毛利率', value: '29.7%', kind: 'text' },
    { item: '含稅總價', value: 18900, kind: 'money' },
  ])
  assert.deepEqual(detail.level_lines, summary.approval_reasons)
  assert.equal(detail.preview_to, '/cases/C-001/quote')
  assert.equal(detail.title, '範例公司甲　C-001　第 1 版')
  assert.equal(detail.submitted_at, '2026-10-14T03:00:00+00:00')
})

test('明細：匯入案件沒有的數字顯示空值，不補（CORE-03）', () => {
  const imported = quote({ id: 'q-9', summary: { base: 'imported', cost_plus_mgmt: 12650, floor_price: 15000, suggested_price: 18000 } })
  const { detail } = buildW08({ role: 'manager', ...base, quotes: [imported] }).rows[0]
  const byItem = Object.fromEntries(detail.internal.map((r) => [r.item, r.value]))
  assert.equal(byItem['成本'], null)
  assert.equal(byItem['管理費'], null)
  assert.equal(byItem['毛利率'], null)
  assert.equal(byItem['成本＋管理費'], 12650)
})

test('明細：低於公司底價的理由原樣顯示；沒有低於底價就沒有（CORE-04）', () => {
  const low = quote({ id: 'q-8', price_net: 14000, below_floor_reason: '範例：長期合作客戶', summary: { ...summary, below_floor: true } })
  const rows = buildW08({ role: 'manager', quotes: [low, onlyManager], approvals: [], cases, people }).rows
  assert.equal(rows.find((r) => r.id === 'q-8').detail.below_floor_reason, '範例：長期合作客戶')
  assert.equal(rows.find((r) => r.id === 'q-1').detail.below_floor_reason, null)
})

test('明細：這一輪的核准紀錄，總經理代核主管關要標代理（APV-06、CORE-02）', () => {
  const approvals = [decided({ approver_person_id: 'p-gm' })]
  const { detail } = buildW08({ role: 'gm', tab: 'add', ...base, approvals }).rows[0]
  assert.deepEqual(detail.approvals, [{ step_label: '業務主管', decision_label: '核准', approver_name: '範例總經理', is_proxy: true, at: '2026-10-14T04:00:00+00:00' }])
})

test('找不到案件或人員時用空值，不當掉', () => {
  const orphan = quote({ id: 'q-7', case_id: 'case-x', submitted_by_person_id: 'p-nobody' })
  const row = buildW08({ role: 'manager', quotes: [orphan], approvals: [], cases, people }).rows[0]
  assert.equal(row.case_no, null)
  assert.equal(row.submitter_name, null)
  assert.equal(row.detail.preview_to, null)
})

test('核准或退回後的完成訊息（APV-01）', () => {
  assert.deepEqual(decisionDone({ status: 'approved', steps: ['manager'] }, 'approved'), {
    kind: 'approved', title: '已核准', lines: ['這份報價已核准，業務可以到報價單頁寄出。'],
  })
  assert.equal(decisionDone({ status: 'submitted', steps: ['manager'] }, 'approved').kind, 'waiting')
  assert.match(decisionDone({ status: 'submitted', steps: ['manager'] }, 'approved').lines[0], /總經理/)
  assert.equal(decisionDone({ status: 'rejected', steps: ['manager'] }, 'rejected').kind, 'rejected')
  assert.match(decisionDone({ status: 'rejected', steps: ['gm'] }, 'rejected').lines[0], /回到業務/)
})

test('操作被拒：資料庫的白話原因照原文顯示，其他錯誤給通用說法（PERM-02）', () => {
  assert.equal(decisionErrorText({ message: '這一版已被新版本取代，請重新整理', code: '40001' }), '這一版已被新版本取代，請重新整理')
  assert.equal(decisionErrorText({ message: 'permission denied for function x', code: '42501' }), '沒有權限做這件事，請確認目前的身分')
  assert.equal(decisionErrorText({ message: 'boom' }), '送出失敗，請稍後再試')
  assert.equal(decisionErrorText(null), null)
})

test('函式本身不做金額加減乘除（CORE-03）', async () => {
  const { readFileSync } = await import('node:fs')
  const code = readFileSync(new URL('./w08-view.js', import.meta.url), 'utf8')
    .split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).map((line) => line.replace(/\/\/.*$/, '')).join('\n')
  assert.ok(!/(\w|\))\s*[*/]\s*(\w|\()/.test(code.replace(/'[^']*'|"[^"]*"|`[^`]*`|\/[^/\n]+\/[gimsuy]*/g, '')), '出現乘除')
  assert.ok(!/\b(price_net|gross|cost|amount|margin|tax|floor_price)\w*\s*[-+]\s*\w/.test(code), '出現金額加減')
})
