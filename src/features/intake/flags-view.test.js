// W02「可疑信」頁籤的顯示規則（步驟 8，設計 A-158 T-3）。執行：node --test
// 規則：SEC-01、SEC-03、PERM-03。只用虛構資料。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canDecide, canHandle, decisionProblem, flagRows, flagStatus, newAddressChoices, originalNumber, reasonText, swapStatus, taipeiTime } from './flags-view.js'
import { isUnfinished } from './view-core.js'

const row = (o) => ({ id: 'm1', kind: 'email', status: 'done', assign_status: 'auto', case_id: 'c1', storage_path: 'x', screened_at: '2026-10-14T00:00:00Z', suspicious: true, contact_change: null, suspicious_handled_at: null, ...o })
const cases = [{ id: 'c1', owner_person_id: 'p1' }]

test('頁籤列可疑信和有換窗口要求的信（SEC-01、SEC-03）', () => {
  const rows = [row({ id: 'a' }), row({ id: 'b', suspicious: false }), row({ id: 'c', suspicious: false, contact_change: { quote: 'q', emails: [] } })]
  assert.deepEqual(flagRows(rows).map((m) => m.id), ['a', 'c'])
})

test('狀態：待處理、已處理（誰、何時）、還沒歸戶、只有換窗口', () => {
  assert.deepEqual(flagStatus(row()), { kind: 'danger', text: '待處理' })
  assert.deepEqual(flagStatus(row({ case_id: null })), { kind: 'warning', text: '先指定歸戶' })
  const done = flagStatus(row({ suspicious_handled_at: '2026-12-18T03:05:00Z', handled_by: { name: '業務甲' } }))
  assert.equal(done.kind, 'success')
  assert.match(done.text, /^已處理：業務甲/)
  assert.deepEqual(flagStatus(row({ suspicious: false, contact_change: { quote: 'q', emails: [] } })), { kind: 'warning', text: '換窗口待查證' })
})

test('只有這個案件的負責業務能按「已處理」（PERM-03）', () => {
  assert.equal(canHandle(row(), cases, 'p1', 'sales'), true)
  assert.equal(canHandle(row(), cases, 'p1', 'manager'), true)
  assert.equal(canHandle(row(), cases, 'p2', 'manager'), false)
  assert.equal(canHandle(row(), cases, 'p1', 'gm'), false)
  assert.equal(canHandle(row({ case_id: null }), cases, 'p1', 'sales'), false)
  assert.equal(canHandle(row({ suspicious: false }), cases, 'p1', 'sales'), false)
  assert.equal(canHandle(row({ suspicious_handled_at: 'x' }), cases, 'p1', 'sales'), false)
})

test('每一類原因有白話說明', () => {
  for (const type of ['discount', 'skip_approval', 'other_client_data', 'approval_claim', 'system_instruction', 'change_recipient']) {
    assert.notEqual(reasonText(type), type)
  }
})

test('還沒做可疑檢查的客戶來信算沒做完，打開進件匣會補查（SEC-01）', () => {
  const old = { screened_at: null, suspicious: false }
  assert.equal(isUnfinished(row(old)), true)
  assert.equal(isUnfinished(row({ ...old, status: 'identified', assign_status: 'pending' })), true)
  assert.equal(isUnfinished(row({ ...old, status: 'skipped', skip_reason: 'auto_reply' })), true)
  assert.equal(isUnfinished(row({ ...old, status: 'skipped', skip_reason: 'newsletter' })), false)
  assert.equal(isUnfinished(row({ ...old, kind: 'note' })), false)
  assert.equal(isUnfinished(row({ ...old, status: 'failed' })), false)
})

const swap = { quote: 'q', emails: ['new@x.example.test', 'old@x.example.test'] }

test('換窗口的狀態：待查證、已確認、不換（SEC-03）', () => {
  assert.equal(swapStatus(row()), null)
  assert.deepEqual(swapStatus(row({ contact_change: swap })), { kind: 'warning', text: '換窗口待查證' })
  assert.deepEqual(swapStatus(row({ contact_change: swap, case_id: null })), { kind: 'warning', text: '先指定歸戶' })
  const changed = swapStatus(row({ contact_change: swap, contact_decision: 'changed', contact_decided_at: '2026-12-18T03:05:00Z', decided_by: { name: '業務甲' } }))
  assert.equal(changed.kind, 'success')
  assert.match(changed.text, /^已確認換窗口：業務甲/)
  assert.match(swapStatus(row({ contact_change: swap, contact_decision: 'kept' })).text, /^查證後不換/)
  assert.match(flagStatus(row({ suspicious: false, contact_change: swap, contact_decision: 'kept' })).text, /^查證後不換/)
})

test('只有這個案件的負責業務能查證換窗口，查過不能再查（PERM-03）', () => {
  const m = row({ contact_change: swap })
  assert.equal(canDecide(m, cases, 'p1', 'sales'), true)
  assert.equal(canDecide(m, cases, 'p2', 'manager'), false)
  assert.equal(canDecide(m, cases, 'p1', 'gm'), false)
  assert.equal(canDecide(row({ contact_change: swap, case_id: null }), cases, 'p1', 'sales'), false)
  assert.equal(canDecide(row({ contact_change: swap, contact_decision: 'kept' }), cases, 'p1', 'sales'), false)
  assert.equal(canDecide(row(), cases, 'p1', 'sales'), false)
})

test('可選的新信箱：信裡抓到的、扣掉目前的窗口信箱（不分大小寫）', () => {
  assert.deepEqual(newAddressChoices(row({ contact_change: swap }), { contact_email: 'OLD@x.example.test' }), ['new@x.example.test'])
  assert.deepEqual(newAddressChoices(row({ contact_change: swap }), { contact_email: null }), swap.emails)
  assert.deepEqual(newAddressChoices(row(), { contact_email: null }), [])
})

test('按確認前要有查證時間、結果、原電話和選好的信箱；不換不需要原電話（SEC-03）', () => {
  const ok = { decision: 'changed', email: 'new@x.example.test', checkedAt: '2026-10-14T10:00', result: '王先生確認', phone: '0900-000-000' }
  assert.equal(decisionProblem(ok), null)
  assert.match(decisionProblem({ ...ok, checkedAt: '' }), /查證時間/)
  assert.match(decisionProblem({ ...ok, result: '  ' }), /查證結果/)
  assert.match(decisionProblem({ ...ok, email: '' }), /新的信箱/)
  assert.match(decisionProblem({ ...ok, phone: null }), /原窗口的電話/)
  assert.equal(decisionProblem({ ...ok, decision: 'kept', email: '', phone: null }), null)
})

test('查證時間一律當台北時間記，換時區的瀏覽器也一樣（NFR-01）', () => {
  assert.equal(taipeiTime('2026-10-14T10:00'), '2026-10-14T10:00:00+08:00')
})

test('原電話欄位寫了兩支時，只顯示資料庫比對過的第一支（SEC-03）', () => {
  assert.equal(originalNumber('0900-000-000 改 0911-111-111'), '0900-000-000')
  assert.equal(originalNumber('０９００-０００-０００、0911111111'), '0900-000-000')
  assert.equal(originalNumber('(02) 0000-0000 分機 12'), '(02) 0000-0000')
  assert.equal(originalNumber('+886 900 000 000'), '+886 900 000 000')
  assert.equal(originalNumber(null), null)
})
