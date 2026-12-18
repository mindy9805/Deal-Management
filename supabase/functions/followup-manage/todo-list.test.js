// PRD 18.5、RPT-03、SEC-01：今日待辦從哪些資料組成。案件與人名都是虛構的。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadTodo } from './todo.js'

const BASE = '2026-10-14'
const official = new Map()
const make = (id, fields = {}) => ({
  id, case_no: id, customer_name: `${id} 客戶`, owner_person_id: 'p1', contact_email: 'a@example.test',
  note: null, status: '進行中', stage: null, created_on: '2026-10-01', ...fields,
})

function salesStore(data) {
  return {
    todo: async () => ({
      cases: [], followups: [], requirements: [], people: [{ id: 'p1', name: '某業務' }],
      configs: [], activeName: null, suspicious: [], confirmations: [], officialEnd: '2026-12-31', ...data,
    }),
    calendar: async () => ({ official, custom: new Set() }),
  }
}

const load = (data, role = 'sales') => loadTodo(salesStore(data), 'token', { role, client: { code: 'X' } }, BASE)
const kindsOf = (todo) => todo.items.map((item) => [item.case_no, item.kind, item.page])

test('18.5：已回覆未更新、電話補件、待確認需求單、議價中各自列一筆，連到要做事的畫面', async () => {
  const todo = await load({
    cases: [make('T-1'), make('T-2', { contact_email: null }), make('T-3'), make('T-4', { stage: '議價' })],
    followups: [{ case_id: 'T-1', sent_on: '2026-10-07', replied_on: '2026-10-12', reply_version_no: 1, missing: [] }],
    requirements: [
      { id: 'r1', case_id: 'T-1', version_no: 1, status: 'confirmed', missing: [] },
      { id: 'r2', case_id: 'T-2', version_no: 1, status: 'confirmed', lead_status: 'missing', contact_phone: '02-0000-0000', missing: [{ name: '預算' }] },
      { id: 'r3', case_id: 'T-3', version_no: 1, status: 'pending', missing: [{ name: '坪數' }] },
    ],
  })
  assert.deepEqual(kindsOf(todo), [
    ['T-1', 'reply_pending', 'w04'],
    ['T-2', 'phone', 'w05'],
    ['T-3', 'requirement', 'w04'],
    ['T-4', 'negotiation', 'w06'],
  ])
  assert.deepEqual(todo.items[1].missing, ['預算'])
  assert.deepEqual(todo.items[2].missing, ['坪數'])
})

test('SEC-01：可疑信列在該案，檔名一起帶出，連到進件匣', async () => {
  const todo = await load({
    cases: [make('T-1')],
    suspicious: [{ case_id: 'T-1', file_name: '甲.eml' }, { case_id: 'T-1', file_name: '乙.eml' }],
  })
  assert.deepEqual(kindsOf(todo), [['T-1', 'suspicious', 'w02']])
  assert.equal(todo.items[0].note, '甲.eml、乙.eml')
})

test('RPT-03、FUP-05：主管拿得到待指派清單和未確認的假日表年度；業務拿不到', async () => {
  const data = { cases: [make('T-1', { owner_person_id: null }), make('T-2')] }
  const manager = await load(data, 'manager')
  assert.deepEqual(manager.unassigned.map((item) => item.case_no), ['T-1'])
  assert.equal(manager.calendar_pending, 2026)
  assert.equal((await load({ ...data, confirmations: [{ year: 2026 }] }, 'manager')).calendar_pending, null)
  const sales = await load(data)
  assert.deepEqual(sales.unassigned, [])
  assert.equal(sales.calendar_pending, null)
})

test('QUOTE-04：快到期報價的欄位先留著，步驟 7 接上前是空的', async () => {
  assert.deepEqual((await load({ cases: [make('T-1')] })).quote_items, [])
})

test('APV-01～APV-03：總經理看到可代核、待加核和待覆核；只需主管的已核准報價不列', async () => {
  const quote = (id, approval_level) => ({ id, case_id: 'c1', approval_level, submitted_at: '2026-10-10T00:00:00Z' })
  const approved = (quote_id) => ({ quote_id, decided_at: '2026-10-11T00:00:00Z' })
  const store = { todo: async () => ({
    cases: [{ id: 'c1', case_no: 'T-1', customer_name: '甲客戶' }],
    quotes: [quote('q1', 'manager'), quote('q2', 'manager_gm'), quote('q3', 'manager')],
    approvals: [approved('q2'), approved('q3')],
    configs: [{ id: 'g1', config_name: '某設定', version_no: 2 }],
  }) }
  const todo = await loadTodo(store, 'token', { role: 'gm', client: { code: 'X' } }, BASE)
  assert.deepEqual(todo.actions.map((item) => [item.id, item.detail ?? item.type, item.page]), [
    ['q1', '可代核', 'w08'],
    ['q2', '待總經理加核', 'w08'],
    ['g1', '試算參數覆核', 'w10'],
  ])
})

test('設定檔錯誤列在匯入者（業務主管）的今日待辦，業務看不到（CALC-09、PERM-04）', async () => {
  const data = {
    cases: [make('T-1')],
    calcs: [{ case_id: 'T-1', status: 'failed', industry_config_id: 'g1', error: { sheet: '計價項目', row: 4, code: 'x', reason: '公式錯', problems: [] } }],
    configs: [{ id: 'g1', config_name: '某設定', version_no: 2, imported_by_person_id: 'm1' }],
    people: [{ id: 'm1', name: '某主管', system_role: 'manager', active: true }],
  }
  const ask = (role, id) => loadTodo(salesStore(data), 'token', { role, person: { id }, client: { code: 'X' } }, BASE)
  assert.deepEqual((await ask('manager', 'm1')).config_failures.map((r) => [r.case_no, r.config, r.where]), [['T-1', '某設定 v2', '計價項目第 4 列 x']])
  assert.deepEqual((await ask('manager', 'm2')).config_failures, [])
  assert.deepEqual((await ask('sales', 'p1')).config_failures, [])
})

test('SEC-03：換窗口還沒查證的案件，電話補件那一列不顯示需求單的電話', async () => {
  const data = {
    cases: [make('T-2', { contact_email: null, contact_name: '某窗口' })],
    requirements: [{ id: 'r2', case_id: 'T-2', version_no: 1, status: 'confirmed', lead_status: 'missing', contact_phone: '02-0000-0000', missing: [{ name: '預算' }] }],
  }
  assert.equal((await load(data)).items[0].note, '某窗口 02-0000-0000')
  const hidden = (await load({ ...data, swaps: [{ case_id: 'T-2' }] })).items[0].note
  assert.ok(!hidden.includes('02-0000-0000'))
  assert.match(hidden, /換窗口待查證/)
  assert.match(hidden, /到進件匣看/)
  const kept = (await load({ ...data, swaps: [{ case_id: 'T-2', contact_decision: 'kept' }] })).items[0].note
  assert.equal(kept, '某窗口 原電話到進件匣看')
  assert.equal((await load({ ...data, swaps: [{ case_id: 'T-2', contact_decision: 'changed' }] })).items[0].note, '某窗口 02-0000-0000')
})
