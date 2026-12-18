import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addWorkdays, trackingStatus } from './workdays.js'
import { makeLetter, replyPending, resolveMode } from './rules.js'

const days = new Map(Array.from({ length: 11 }, (_, i) => [`2026-10-${String(i + 6).padStart(2, '0')}`, i === 3 ? 2 : 0]))

test('FUP-04：10/9 補假、週末與公司自訂假日從工作天排除', () => {
  assert.equal(addWorkdays('2026-10-08', 3, days), '2026-10-14')
  assert.equal(addWorkdays('2026-10-09', 3, days, new Set(['2026-10-12'])), '2026-10-15')
  assert.equal(trackingStatus('2026-10-14', '2026-10-14', days), 'due_today')
  assert.equal(trackingStatus('2026-10-13', '2026-10-14', days), 'overdue')
  assert.equal(trackingStatus('2026-10-09', '2026-10-11', days), 'waiting')
  assert.equal(addWorkdays('2026-10-15', 3, days), null)
})

test('FUP-01、REQ-14：一封逐條問，約值與業務主動選的衝突才進內文', () => {
  const caseRow = { case_no: 'T-001', contact_name: '某小姐' }
  const config = { content: { fields: [
    { code: 'date', name: '預計開工日' }, { code: 'budget', name: '預算' },
    { code: 'hours', name: '服務時間', unit: '小時' }, { code: 'type', name: '案場類型' },
    { code: 'scope', name: '服務範圍' },
  ] } }
  const requirement = { missing: [{ field_code: 'date' }, { field_code: 'budget' }, { field_code: 'date' }, { field_code: 'type' }], field_values: {
    hours: { value: 24, approx: true }, type: { value: '診所', off_option: true }, scope: { value: '白天' },
  } }
  const conflicts = [{ field_code: 'scope' }]
  const standard = makeLetter({ caseRow, config, requirement, conflicts })
  assert.match(standard.subject, /T-001/)
  assert.match(standard.text, /1\. 預計開工日\n2\. 預算/)
  assert.match(standard.text, /請再確認\n- 服務時間：約 24 小時/)
  assert.doesNotMatch(standard.text, /服務範圍|診所/)
  const selected = makeLetter({ caseRow, config, requirement, conflicts, selected: ['scope'] })
  assert.match(selected.text, /服務範圍的正確內容/)
  assert.doesNotMatch(selected.text, /白天/)
})

test('FLOW-03：可疑、換窗口、催辦和業務選衝突都強制預覽', () => {
  assert.equal(resolveMode({ configured: 'auto' }), 'auto')
  for (const reason of [{ suspicious: true }, { contactChange: true }, { overdue: true }, { selected: ['x'] }]) {
    assert.equal(resolveMode({ configured: 'auto', ...reason }), 'preview')
  }
  assert.equal(resolveMode({}), 'preview')
})

test('FUP-01：共用啟動日欄位的說明有開工用語時，在對外信件寫出預計開工日', () => {
  const config = { content: { fields: [{ code: 'start', name: '預計啟動日', lead_key: '啟動時間', note: '服務開始、活動當天或開工日' }] } }
  const requirement = { missing: [{ field_code: 'start', name: '預計啟動日' }] }
  const letter = makeLetter({ caseRow: { case_no: 'T-001' }, config, requirement })
  assert.match(letter.text, /1\. 預計啟動日（例如預計開工日）/)
  assert.equal(letter.missing[0].title, '預計啟動日')
})

test('FUP-07：部分回覆停止這輪逾期，最新需求單更新後才開新一輪', () => {
  const replied = { replied_on: '2026-10-14', reply_version_no: 2 }
  assert.equal(replyPending(replied, { version_no: 2 }), true)
  assert.equal(replyPending(replied, { version_no: 3 }), false)
  assert.equal(replyPending({ is_imported: true, replied_on: '2026-10-14' }, null), true)
  assert.equal(replyPending({ replied_on: null }, null), false)
})
