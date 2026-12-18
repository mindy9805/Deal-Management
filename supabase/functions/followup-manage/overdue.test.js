// FUP-04～FUP-06：到期日、逾期、今天到期與休假註記。案件與人名都是虛構的。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadTodo } from './todo.js'
import { vacationMessage } from './rules.js'

// 2026-10-06～10-23 的官方日曆：週末與 10/9 補假放假。
const official = new Map(Array.from({ length: 18 }, (_, i) => {
  const date = `2026-10-${String(i + 6).padStart(2, '0')}`
  const weekend = [0, 6].includes(new Date(date).getUTCDay())
  return [date, weekend || date === '2026-10-09' ? 2 : 0]
}))

const autoReply = '【自動回覆 10/7】回覆.eml\n【虛構資料】\n\n您好，我於 10/6–10/16 休假，期間不便收信，急事請洽店內電話。謝謝。'

function fakeStore() {
  const make = (id, sent_on, days, note = null) => ({
    c: { id, case_no: id, customer_name: `${id} 客戶`, owner_person_id: 'p1', contact_email: 'a@example.test', note, industry_config_id: `cfg${days}` },
    f: { case_id: id, sent_on, due_date: null, replied_on: null, kind: 'followup', missing: [] },
  })
  const rows = [make('T-1', '2026-10-07', 3), make('T-2', '2026-10-08', 2), make('T-3', '2026-10-06', 3, autoReply), make('T-4', '2026-10-08', 3)]
  return {
    todo: async () => ({
      cases: rows.map((row) => row.c), followups: rows.map((row) => row.f), requirements: [],
      people: [{ id: 'p1', name: '某業務' }],
      configs: [2, 3].map((days) => ({ id: `cfg${days}`, reminders: [{ code: 'followup_workdays', value: days }] })),
      activeName: null, suspicious: [], confirmations: [], officialEnd: '2026-10-23',
    }),
    calendar: async () => ({ official, custom: new Set() }),
  }
}

const overdueOn = async (baseDate) => {
  const { items } = await loadTodo(fakeStore(), 'token', { role: 'sales', client: { code: 'X' } }, baseDate)
  return Object.fromEntries(items.map((item) => [item.case_no, item]))
}

test('FUP-04、FUP-06：10/14 三案逾期、一案今天到期，休假案仍列逾期並註明打店內電話', async () => {
  const items = await overdueOn('2026-10-14')
  assert.deepEqual(Object.values(items).map((item) => [item.case_no, item.kind, item.due_date]), [
    ['T-1', 'overdue', '2026-10-13'],
    ['T-2', 'overdue', '2026-10-13'],
    ['T-3', 'overdue', '2026-10-12'],
    ['T-4', 'due_today', '2026-10-14'],
  ])
  assert.equal(items['T-3'].note, '窗口休假到 10/16，建議打店內電話。')
  assert.equal(items['T-1'].note, null)
})

test('FUP-06：休假最後一天仍註明，假期結束後不再註明休假', async () => {
  assert.equal((await overdueOn('2026-10-16'))['T-3'].note, '窗口休假到 10/16，建議打店內電話。')
  const after = (await overdueOn('2026-10-19'))['T-3']
  assert.equal(after.kind, 'overdue')
  assert.equal(after.note, null)
})

test('FUP-06：有休假區間時取區間結束日，不取後面的回覆日', () => {
  assert.equal(vacationMessage('我 10/12 至 10/16 休假，10/19 回覆您。', '2026-10-14'), '窗口休假到 10/16，建議打電話。')
  assert.equal(vacationMessage('我於 2026/10/6～2026/10/16 休假', '2026-10-14'), '窗口休假到 10/16，建議打電話。')
})

test('FUP-06：跨年休假照樣判斷，沒寫日期時仍提醒打電話', () => {
  assert.equal(vacationMessage('12/28–1/3 休假', '2026-12-30'), '窗口休假到 1/3，建議打電話。')
  assert.equal(vacationMessage('12/21–12/31 休假', '2027-01-05'), null)
  assert.equal(vacationMessage('目前休假中', '2026-10-14'), '窗口休假中，建議打電話。')
  assert.equal(vacationMessage('一般備註', '2026-10-14'), null)
})

test('FUP-06：全形破折號與附星期的區間也取結束日', () => {
  for (const text of ['10/6－10/16 休假，10/19 回覆您。', '10/6—10/16 休假，10/19 回覆您。', '10/6(二)～10/16（五）休假，10/19 回覆您。']) {
    assert.equal(vacationMessage(text, '2026-10-14'), '窗口休假到 10/16，建議打電話。', text)
  }
})
