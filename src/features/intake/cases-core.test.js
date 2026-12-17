// W03 案件清單顯示規則的測試（步驟 2 里程碑 2-d）。執行：node --test
// 規則：INT-05（新案／既有）、FUP-02（待指派）、LEAD-01、LEAD-02（判定）、STG-05（系統匯入紀錄）、INT-04（別名搜尋）。只用虛構資料。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assignAction, assignChoices, caseRows, filterCases, importNote, leadText, listSummary, nextText, ownerLogText, ownerOptions } from './cases-core.js'

const people = [
  { id: 'p1', name: '業務甲' },
  { id: 'p2', name: '業務乙' },
]
const base = { client_code: 'X', stage: '可行性評估', status: '進行中', owner_person_id: null, is_imported: false }
const cases = [
  { ...base, id: 'c1', case_no: 'XX-2610-001', customer_name: '範例食品' },
  { ...base, id: 'c2', case_no: 'XX-2610-002', customer_name: '虛構科技', owner_person_id: 'p1' },
  { ...base, id: 'c3', case_no: 'XX-2609-001', customer_name: '測試旅宿', owner_person_id: 'p2', is_imported: true, stage: '提案' },
  { ...base, id: 'c4', case_no: 'XX-2609-002', customer_name: '示範書店', owner_person_id: 'p2', is_imported: true, status: '未成交結案' },
]
const audits = [
  { case_id: 'c3', action: 'import', at: '2026-12-17T01:00:00+00:00', detail: { operator: '系統匯入' } },
  { case_id: 'c4', action: 'import', at: '2026-12-17T01:00:00+00:00', detail: { operator: '系統匯入' } },
  { case_id: 'c2', action: 'create', at: '2026-12-17T02:00:00+00:00' },
]
const reqs = [{ case_id: 'c2', version_no: 1, lead_status: 'missing' }, { case_id: 'c2', version_no: 2, lead_status: 'lead' }]
const aliases = [{ customer_name: '範例食品', alias: '範食' }]

test('新案排前面，既有案件在後；同類依案件編號（INT-05）', () => {
  const rows = caseRows({ cases, people, audits, reqs })
  assert.deepEqual(rows.map((r) => r.case_no), ['XX-2610-001', 'XX-2610-002', 'XX-2609-001', 'XX-2609-002'])
  assert.deepEqual(rows.map((r) => r.kind), ['新案', '新案', '既有', '既有'])
})

test('沒有負責業務的顯示「待指派」（FUP-02）', () => {
  const rows = caseRows({ cases, people, audits, reqs })
  assert.deepEqual(rows.map((r) => r.owner), ['待指派', '業務甲', '業務乙', '業務乙'])
})

test('判定：用最新一版需求單；還沒有需求單或是既有案件顯示「—」（LEAD-01、LEAD-02、STG-05）', () => {
  assert.equal(leadText(cases[1], reqs), '線索')
  assert.equal(leadText(cases[1], [{ case_id: 'c2', version_no: 1, lead_status: 'missing' }]), '待補')
  assert.equal(leadText(cases[0], reqs), '—')
  assert.equal(leadText(cases[2], [{ case_id: 'c3', version_no: 1, lead_status: 'lead' }]), '—')
})

test('下一步只寫規則算得出的：待指派等主管指派，其他不猜（FUP-02）', () => {
  assert.equal(nextText(cases[0]), '等業務主管指派負責業務')
  assert.equal(nextText(cases[1]), '—')
  assert.equal(nextText(cases[3]), '—')
})

test('既有案件顯示「系統匯入」紀錄與日期；新案沒有（STG-05）', () => {
  assert.equal(importNote(cases[2], audits), '系統匯入 12/17')
  assert.equal(importNote(cases[0], audits), null)
  assert.equal(importNote({ ...cases[2], id: 'c9' }, audits), '系統匯入紀錄找不到')
})

test('篩選：新案／既有、階段、判定、負責業務（含待指派）', () => {
  const rows = caseRows({ cases, people, audits, reqs })
  const nos = (f) => filterCases(rows, f, aliases).map((r) => r.case_no)
  assert.deepEqual(nos({ kind: '新案' }), ['XX-2610-001', 'XX-2610-002'])
  assert.deepEqual(nos({ kind: '既有' }), ['XX-2609-001', 'XX-2609-002'])
  assert.deepEqual(nos({ stage: '提案' }), ['XX-2609-001'])
  assert.deepEqual(nos({ lead: '線索' }), ['XX-2610-002'])
  assert.deepEqual(nos({ owner: 'none' }), ['XX-2610-001'])
  assert.deepEqual(nos({ owner: 'p2' }), ['XX-2609-001', 'XX-2609-002'])
  assert.deepEqual(nos({}), ['XX-2610-001', 'XX-2610-002', 'XX-2609-001', 'XX-2609-002'])
})

test('搜尋客戶、別名或案件編號，不分大小寫（INT-04）', () => {
  const rows = caseRows({ cases, people, audits, reqs })
  const nos = (q) => filterCases(rows, { q }, aliases).map((r) => r.case_no)
  assert.deepEqual(nos('虛構'), ['XX-2610-002'])
  assert.deepEqual(nos('範食'), ['XX-2610-001'])
  assert.deepEqual(nos('xx-2609-002'), ['XX-2609-002'])
  assert.deepEqual(nos('  '), ['XX-2610-001', 'XX-2610-002', 'XX-2609-001', 'XX-2609-002'])
})

test('負責業務選單：全部、待指派，再列同公司的人', () => {
  assert.deepEqual(ownerOptions(people), [
    { value: '', label: '全部（含待指派）' },
    { value: 'none', label: '待指派' },
    { value: 'p1', label: '業務甲' },
    { value: 'p2', label: '業務乙' },
  ])
})

test('清單上方的件數（INT-05、FUP-02、STG-05）', () => {
  const rows = caseRows({ cases, people, audits, reqs })
  assert.equal(listSummary(rows), '共 4 件：新案 2 件（待指派 1 件）、既有案件 2 件')
})

// ── 指派與改派負責業務（FUP-02、PERM-03、STG-03；2-c 併在 2-d 做） ──
test('只有業務主管看得到指派按鈕：待指派叫「指派」、已有負責業務叫「改派」、結案的不能指派（FUP-02、PERM-03）', () => {
  assert.equal(assignAction('manager', cases[0]), '指派')
  assert.equal(assignAction('manager', cases[1]), '改派')
  assert.equal(assignAction('manager', cases[3]), null)
  assert.equal(assignAction('sales', cases[0]), null)
  assert.equal(assignAction('gm', cases[0]), null)
})

test('指派對象：同公司在職的業務與業務主管，不含總經理、停用的人和目前的負責業務', () => {
  const list = [
    { id: 'p1', name: '業務甲', system_role: 'sales', active: true },
    { id: 'p2', name: '業務乙', system_role: 'sales', active: true },
    { id: 'p3', name: '主管甲', system_role: 'manager', active: true },
    { id: 'p4', name: '總經理甲', system_role: 'gm', active: true },
    { id: 'p5', name: '離職甲', system_role: 'sales', active: false },
  ]
  assert.deepEqual(assignChoices(list, cases[0]).map((p) => p.name), ['業務甲', '業務乙', '主管甲'])
  assert.deepEqual(assignChoices(list, cases[1]).map((p) => p.name), ['業務乙', '主管甲'])
})

test('指派紀錄寫成白話：誰把案件從誰指派給誰（STG-03）', () => {
  const nameOf = { p1: '業務甲', p2: '業務乙', m1: '主管甲' }
  assert.equal(ownerLogText({ from_value: null, to_value: 'p1', acting: '主管甲', at: '2026-12-17T09:40:00+00:00' }, nameOf), '12/17 17:40 主管甲 指派給 業務甲')
  assert.equal(ownerLogText({ from_value: 'p1', to_value: 'p2', acting: '主管甲', at: '2026-12-17T09:41:00+00:00' }, nameOf), '12/17 17:41 主管甲 從 業務甲 改派給 業務乙')
})

test('清單的紀錄欄帶出最近一筆指派紀錄（STG-03）', () => {
  const logs = [
    ...audits,
    { case_id: 'c2', action: 'owner', from_value: null, to_value: 'p2', acting_person_id: 'p1', at: '2026-12-17T09:00:00+00:00' },
    { case_id: 'c2', action: 'owner', from_value: 'p2', to_value: 'p1', acting_person_id: 'p1', at: '2026-12-17T09:30:00+00:00' },
  ]
  const rows = caseRows({ cases, people, audits: logs, reqs })
  assert.equal(rows.find((r) => r.id === 'c2').ownerLog, '12/17 17:30 業務甲 從 業務乙 改派給 業務甲')
  assert.equal(rows.find((r) => r.id === 'c1').ownerLog, null)
})
