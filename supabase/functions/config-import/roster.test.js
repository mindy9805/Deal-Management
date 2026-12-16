// 試用客戶設定「人員」分頁匯入的測試（CORE-02、CORE-07、PERM-04；設計 R-9、R-11、AC-13；Q-042-1 選 A）。執行：node --test
// 公司代碼、姓名、信箱都是虛構的（@example.test）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseRoster } from './roster.js'

const rows = (list, first = 1) => list.map((values, i) => ({ row: first + i, values }))

// 「人員」分頁：第 1 列是標題橫幅，第 2 列是欄名（和現有檔案一樣）
function book(peopleRows, header = ['客戶代碼', '姓名', '職務', '信箱']) {
  return {
    客戶: rows([['橫幅'], ['客戶代碼', '公司名稱', '產業', '產業設定檔', '信箱網域'], ['QA', '測試甲', '產業甲', '設定甲', 'qa.example.test']]),
    人員: rows([['教學用橫幅', null, null, null], header, ...peopleRows]),
  }
}

const base = [
  ['QA', '甲業務一', '業務', 'A-Sales1@Example.test '],
  ['QA', '甲主管', '業務主管', 'qa-mgr@example.test'],
  ['QA', '甲總經理', '總經理', 'qa-gm@example.test'],
  ['QB', '乙業務', '業務', 'qb-sales@example.test'],
]
const opts = { clientCode: 'QA', existing: [], selfEmail: 'qa-mgr@example.test' }

test('只匯入本公司的列；職務是三種角色之一就直接帶入，職稱照填（R-11、CORE-07）', () => {
  const r = parseRoster(book(base), opts)
  assert.deepEqual(r.errors, [])
  assert.equal(r.ok, true)
  assert.deepEqual(r.upserts, [
    { row: 3, name: '甲業務一', title: '業務', email: 'a-sales1@example.test', system_role: 'sales' },
    { row: 4, name: '甲主管', title: '業務主管', email: 'qa-mgr@example.test', system_role: 'manager' },
  ])
  assert.equal(r.otherCompanyRows, 1)
})

test('總經理列略過並列出（Q-042-1 選 A：總經理列由總經理維護）', () => {
  const r = parseRoster(book(base), opts)
  assert.deepEqual(r.skipped, [{ row: 5, reason: '總經理列由總經理維護，匯入時略過' }])
})

test('信箱對到現有的總經理，就算檔案寫業務也略過（不能把總經理改掉）', () => {
  const r = parseRoster(book([['QA', '某人', '業務', 'qa-gm@example.test']]), {
    ...opts,
    existing: [{ email: 'qa-gm@example.test', system_role: 'gm' }],
  })
  assert.deepEqual(r.upserts, [])
  assert.equal(r.skipped[0].row, 3)
})

test('職務不是三種角色、又沒有系統角色欄 → 擋下並列出列號（AC-13）', () => {
  const r = parseRoster(book([['QA', '甲經理', '經理', 'qa-x@example.test'], ...base]), opts)
  assert.equal(r.ok, false)
  const e = r.errors.find((x) => x.row === 3)
  assert.equal(e.sheet, '人員')
  assert.equal(e.field, '職務')
  assert.match(e.reason, /經理/)
  assert.match(e.suggestion, /系統角色/)
})

test('有系統角色欄就用它，職務自由填（CORE-07 驗證案例：業務經理＝業務主管）', () => {
  const r = parseRoster(
    book([['QA', '甲主管', '業務經理', 'qa-mgr@example.test', '業務主管'], ['QA', '甲新人', '專員', 'qa-new@example.test', '業務']], ['客戶代碼', '姓名', '職務', '信箱', '系統角色']),
    opts,
  )
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.upserts.map((u) => [u.title, u.system_role]), [['業務經理', 'manager'], ['專員', 'sales']])
})

test('系統角色欄的值不對 → 擋下', () => {
  const r = parseRoster(book([['QA', '甲', '主任', 'qa-a@example.test', '主任']], ['客戶代碼', '姓名', '職務', '信箱', '系統角色']), opts)
  assert.equal(r.errors[0].field, '系統角色')
})

test('自己那一列不能改系統角色：略過並說明（避免把自己鎖在外面）', () => {
  const r = parseRoster(book([['QA', '甲主管', '業務', 'QA-MGR@example.test']]), opts)
  assert.deepEqual(r.upserts, [])
  assert.match(r.skipped[0].reason, /不能改自己的系統角色/)
})

test('姓名、信箱必填，信箱格式要對，同一份檔案信箱不能重複', () => {
  const r = parseRoster(book([
    ['QA', null, '業務', 'qa-1@example.test'],
    ['QA', '甲二', '業務', ''],
    ['QA', '甲三', '業務', 'not-an-email'],
    ['QA', '甲四', '業務', 'qa-4@example.test'],
    ['QA', '甲五', '業務', 'QA-4@example.test'],
  ]), opts)
  assert.deepEqual(r.errors.map((e) => [e.row, e.field]), [[3, '姓名'], [4, '信箱'], [5, '信箱'], [7, '信箱']])
})

test('沒有「人員」分頁或找不到欄名 → 擋下', () => {
  assert.match(parseRoster({ 客戶: [] }, opts).errors[0].reason, /缺少分頁「人員」/)
  const r = parseRoster({ 人員: rows([['姓名', '信箱']]) }, opts)
  assert.match(r.errors[0].reason, /找不到標題列/)
})

test('檔案裡沒有本公司的人 → 通過但沒有要寫入的', () => {
  const r = parseRoster(book([['QB', '乙', '業務', 'qb@example.test']]), opts)
  assert.equal(r.ok, true)
  assert.deepEqual(r.upserts, [])
  assert.equal(r.otherCompanyRows, 1)
})

test('信箱對到已停用的人：照樣更新資料、仍是停用，列出來讓業務主管知道（Q-044-2 選 A）', () => {
  const existing = [
    { email: 'a-sales1@example.test', system_role: 'sales', active: false },
    { email: 'qa-mgr@example.test', system_role: 'manager', active: true },
  ]
  const r = parseRoster(book(base), { ...opts, existing })
  assert.equal(r.ok, true)
  assert.equal(r.upserts.length, 2) // 停用的人一樣更新姓名、職稱
  assert.deepEqual(r.stillInactive, [{ row: 3, name: '甲業務一' }])
  // 沒有停用的人 → 空的
  assert.deepEqual(parseRoster(book(base), opts).stillInactive, [])
})
