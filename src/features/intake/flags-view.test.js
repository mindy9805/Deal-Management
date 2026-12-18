// W02「可疑信」頁籤的顯示規則（步驟 8，設計 A-158 T-3）。執行：node --test
// 規則：SEC-01、SEC-03、PERM-03。只用虛構資料。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canHandle, flagRows, flagStatus, reasonText } from './flags-view.js'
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
