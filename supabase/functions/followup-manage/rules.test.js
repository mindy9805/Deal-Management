import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addWorkdays, trackingStatus } from './workdays.js'
import { makeLetter, replyPending, resolveMode } from './rules.js'
import { buildRequirement } from '../requirement/rules/build.js'
import { FICTION } from '../requirement/rules/fiction.fixture.js'

const days = new Map(Array.from({ length: 11 }, (_, i) => [`2026-10-${String(i + 6).padStart(2, '0')}`, i === 3 ? 2 : 0]))

test('FUP-04：10/9 補假、週末與公司自訂假日從工作天排除', () => {
  assert.equal(addWorkdays('2026-10-08', 3, days), '2026-10-14')
  assert.equal(addWorkdays('2026-10-09', 3, days, new Set(['2026-10-12'])), '2026-10-15')
  assert.equal(trackingStatus('2026-10-14', '2026-10-14', days), 'due_today')
  assert.equal(trackingStatus('2026-10-13', '2026-10-14', days), 'overdue')
  assert.equal(trackingStatus('2026-10-09', '2026-10-11', days), 'waiting')
  // FUP-09：表只到 10/16，之後只跳週末（10/17、10/18），不再回 null；註記另見 uncovered.test.js
  assert.equal(addWorkdays('2026-10-15', 3, days), '2026-10-20')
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

test('FUP-01、REQ-13：缺渠道比例時只問一次比例，其他缺項仍逐條列出', () => {
  const requirement = {
    missing: [
      { field_code: 'calls', name: '每小時通話量' },
      { field_code: 'messages', name: '每小時訊息量' },
      { field_code: 'budget', name: '預算' },
    ],
    field_values: {
      calls: { missing_reason: '電話與文字的比例', note: '客戶提供合計 123，沒有說明比例' },
      messages: { missing_reason: '電話與文字的比例' },
    },
  }
  const letter = makeLetter({ caseRow: { case_no: 'T-001' }, requirement })
  assert.match(letter.text, /1\. 電話與文字的比例\n2\. 預算/)
  assert.doesNotMatch(letter.text, /每小時|123/)
  assert.deepEqual(letter.missing.map(({ code }) => code), ['calls', 'messages', 'budget'])
})

test('FUP-01、REQ-13、REQ-14：約值不採用有衝突的合計拆分，選項外的值留給 W04', () => {
  const letter = makeLetter({
    caseRow: { case_no: 'T-001' }, config: { content: FICTION },
    requirement: { field_values: {
      stems_a: { value: 60, approx: true, basis: 'split' },
      stems_b: { value: 40, approx: true, basis: 'material' },
      kind: { value: '選項外的花種', off_option: true },
    } },
    conflicts: [{ field_code: 'stems_total' }, { field_code: 'kind' }],
    selected: ['stems_total', 'kind'],
  })
  assert.deepEqual(letter.selected, ['stems_total'])
  assert.deepEqual(letter.approximate, ['宅配數量：約 40 束'])
  assert.match(letter.text, /總束數（自取＋宅配）的正確內容/)
  assert.doesNotMatch(letter.text, /60|花種/)
})

test('FUP-01、REQ-13：兩組合計共用欄位時，保留由無衝突那組拆出的約值', () => {
  const content = { ...FICTION, derived: [...FICTION.derived, { code: 'alternate_total', name: '備用總束數', formula: 'stems_a + stems_b' }] }
  const primary = { field_code: 'stems_total', value_text: '約 100 束', shares: [{ field_code: 'stems_a', text: '六成' }] }
  const alternate = { field_code: 'alternate_total', value_text: '90 束' }
  const oldAlternate = { field_code: 'alternate_total', value_text: '78 束' }
  const mail = (i, candidates) => ({
    id: `mail-${i}`, kind: 'email', file_name: `mail-${i}`, date: `2026-10-0${i + 1}`,
    candidates: candidates.map((item) => ({ ...item, speaker: 'customer', excerpt: candidates.map(({ value_text }) => value_text).join('；') })),
  })
  for (const materials of [
    [mail(0, [oldAlternate]), mail(1, [primary]), mail(2, [alternate])],
    [mail(0, [oldAlternate]), mail(1, [primary, alternate])],
  ]) {
    const built = buildRequirement({ content, materials })
    assert.deepEqual(built.conflicts.map(({ field_code }) => field_code), ['alternate_total'])
    const letter = makeLetter({ caseRow: { case_no: 'T-001' }, config: { content }, requirement: { field_values: built.fields }, conflicts: built.conflicts })
    assert.deepEqual(letter.approximate, ['自取數量：約 60 束', '宅配數量：約 40 束'])
  }
})

test('FUP-07：部分回覆停止這輪逾期，最新需求單更新後才開新一輪', () => {
  const replied = { replied_on: '2026-10-14', reply_version_no: 2 }
  assert.equal(replyPending(replied, { version_no: 2 }), true)
  assert.equal(replyPending(replied, { version_no: 3 }), false)
  assert.equal(replyPending({ is_imported: true, replied_on: '2026-10-14' }, null), true)
  assert.equal(replyPending({ replied_on: null }, null), false)
})
