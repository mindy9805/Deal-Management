// FUP-09：假日表沒有涵蓋的日期只排除週末，並標「假日表未涵蓋」。日期與案件都是虛構的。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addWorkdays, trackingStatus, uncoveredNote } from './workdays.js'
import { followupKinds, followupTodos } from './classify.js'

// 假日表只到 2026-10-16（週五）；10/9 補假
const official = new Map(Array.from({ length: 11 }, (_, i) => {
  const date = `2026-10-${String(i + 6).padStart(2, '0')}`
  const weekend = [0, 6].includes(new Date(date).getUTCDay())
  return [date, weekend || date === '2026-10-09' ? 2 : 0]
}))

test('FUP-09：超出假日表的日子只跳過週末，照樣算出到期日', () => {
  // 10/16 算第 1 天；10/17、10/18 是週末；10/19、10/20 是第 2、3 天
  assert.equal(addWorkdays('2026-10-15', 3, official), '2026-10-20')
  // 表外的公司自訂放假日仍然要排除
  assert.equal(addWorkdays('2026-10-15', 3, official, new Set(['2026-10-19'])), '2026-10-21')
  // 假日表完全沒有資料時不估，期限待確認
  assert.equal(addWorkdays('2026-10-15', 3, new Map()), null)
})

test('FUP-09：用到表外日子時標「假日表未涵蓋」並寫出是哪幾天，全在表內就不標', () => {
  assert.equal(uncoveredNote('2026-10-15', '2026-10-20', official), '假日表未涵蓋 2026-10-17～2026-10-20，只排除週末')
  assert.equal(uncoveredNote('2026-10-15', '2026-10-17', official), '假日表未涵蓋 2026-10-17，只排除週末')
  assert.equal(uncoveredNote('2026-10-08', '2026-10-14', official), null)
  assert.equal(uncoveredNote('2026-10-08', null, official), null)
})

test('FUP-09：到期日之後超出假日表，逾期照樣判斷，不再變成期限待確認', () => {
  assert.equal(trackingStatus('2026-10-16', '2026-10-19', official), 'overdue')
  assert.equal(trackingStatus('2026-10-16', '2026-10-17', official), 'waiting')
  assert.equal(trackingStatus('2026-10-20', '2026-10-20', official), 'due_today')
})

const caseRow = { id: 'c1', case_no: 'T-9', status: '進行中', owner_person_id: 'p1', contact_email: 'a@example.test', note: null, industry_config_id: 'cfg' }
const sent = { case_id: 'c1', seq: 1, sent_on: '2026-10-15', due_date: null, replied_on: null }

test('FUP-09：W01 與週報的今天到期、逾期都帶「假日表未涵蓋」註記', () => {
  const dueToday = followupKinds({ c: caseRow, last: sent, days: 3, baseDate: '2026-10-20', official, custom: new Set() })
  assert.deepEqual(dueToday, [{ kind: 'due_today', date: '2026-10-20', note: '假日表未涵蓋 2026-10-17～2026-10-20，只排除週末' }])
  const overdue = followupKinds({ c: caseRow, last: sent, days: 3, baseDate: '2026-10-21', official, custom: new Set() })
  assert.equal(overdue[0].kind, 'overdue')
  assert.match(overdue[0].note, /^假日表未涵蓋 2026-10-17～2026-10-20/)
  const report = followupTodos({
    cases: [caseRow], followups: [sent], requirements: [],
    configs: [{ id: 'cfg', status: 'active', config_name: 'x', reminders: [{ code: 'followup_workdays', value: '3' }] }],
    activeName: 'x', official, custom: new Set(),
  }, '2026-10-21')
  assert.deepEqual(report, [{ case_id: 'c1', category: '追問逾期', date: '2026-10-20', note: overdue[0].note }])
})

test('FUP-09、FUP-06：窗口休假的註記和假日表註記並列', () => {
  const vacation = { ...caseRow, note: '我於 10/6–10/30 休假，急事請洽店內電話。' }
  const [item] = followupKinds({ c: vacation, last: sent, days: 3, baseDate: '2026-10-21', official, custom: new Set() })
  assert.match(item.note, /^假日表未涵蓋 2026-10-17～2026-10-20，只排除週末；/)
  assert.match(item.note, /休假/)
})

test('FUP-09：假日表只到 2026-12-31，12/29 起算 5 個工作天 → 2027-01-05，元旦不在表內只跳週末', () => {
  const year = new Map(Array.from({ length: 31 }, (_, i) => {
    const date = `2026-12-${String(i + 1).padStart(2, '0')}`
    return [date, [0, 6].includes(new Date(date).getUTCDay()) ? 2 : 0]
  }))
  assert.equal(addWorkdays('2026-12-29', 5, year), '2027-01-05')
  assert.equal(uncoveredNote('2026-12-29', '2027-01-05', year), '假日表未涵蓋 2027-01-01～2027-01-05，只排除週末')
})
