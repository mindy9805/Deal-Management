// 線索／待補判定的測試（LEAD-01、LEAD-02、AC-01；設計 R-8、R-7）。只用虛構的設定與值。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSchema } from './config.js'
import { judge } from './lead.js'
import { FICTION } from './fiction.fixture.js'

const schema = buildSchema(FICTION)
// 一個「有值」的欄位物件
const has = (value, extra = {}) => ({ value, raw: String(value), approx: false, off_option: false, needs_check: false, basis: 'material', ...extra })
const empty = () => ({ value: null, raw: null, approx: false, off_option: false, needs_check: false, basis: 'none' })

// 所有必填欄位都有值的需求單
function full() {
  return {
    shop: has('甲花店'),
    boss: has('陳小姐'),
    when: has('2026-12-01'),
    money: has(50000),
    kind: has('玫瑰'),
    ship: has('宅配'),
    stems_a: has(0, { basis: 'default' }),
    stems_b: has(30),
    vase: has(1),
    cards: has(1, { basis: 'default' }),
    area: empty(),
    weird: empty(),
  }
}

test('必填都有值 → 線索（LEAD-01）', () => {
  const r = judge(schema, full())
  assert.equal(r.verdict, 'lead')
  assert.deepEqual(r.missing, [])
  assert.deepEqual(r.blockers, [])
})

test('缺一個必填 → 待補資料，缺項有欄位代碼、名稱、線索三要素、原因（LEAD-02）', () => {
  const f = full()
  f.money = empty()
  const r = judge(schema, f)
  assert.equal(r.verdict, 'incomplete')
  assert.deepEqual(r.missing, [{ field_code: 'money', name: '預算', lead_key: '預算', reason: '素材沒有提到' }])
})

test('三要素（窗口、啟動時間、預算）和必填欄位都要有值，缺項依設定檔順序（LEAD-01、LEAD-02）', () => {
  const f = full()
  f.vase = empty()
  f.boss = empty()
  f.when = empty()
  const r = judge(schema, f)
  assert.equal(r.verdict, 'incomplete')
  assert.deepEqual(r.missing.map((m) => m.field_code), ['boss', 'when', 'vase'])
})

test('不是必填的欄位沒值，不影響判定（LEAD-01）', () => {
  const f = full()
  f.cards = empty()
  f.area = empty()
  assert.equal(judge(schema, f).verdict, 'lead')
})

test('約值、選項外、待確認都算有值（LEAD-01、REQ-08、REQ-14）', () => {
  const f = full()
  f.money = has(50000, { approx: true })
  f.kind = { ...empty(), off_option: true, raw: '鬱金香', basis: 'material' }
  f.when = has('2026-12-01', { approx: true, needs_check: true })
  const r = judge(schema, f)
  assert.equal(r.verdict, 'lead')
})

test('是否欄位沒提到，不預設「否」，判待補（LEAD-02）', () => {
  const f = full()
  f.vase = empty()
  const r = judge(schema, f)
  assert.equal(r.verdict, 'incomplete')
  assert.equal(r.missing[0].field_code, 'vase')
})

test('值是 0 也算有值（不是空的）', () => {
  const f = full()
  f.stems_a = has(0)
  assert.equal(judge(schema, f).verdict, 'lead')
})

test('合計組講了總量卻沒講比例：成員留空，缺項寫「…的比例」（REQ-13、設計 R-6）', () => {
  const f = full()
  f.stems_a = { ...empty(), missing_reason: '自取與宅配的比例' }
  f.stems_b = { ...empty(), missing_reason: '自取與宅配的比例' }
  const r = judge(schema, f)
  assert.equal(r.verdict, 'incomplete')
  assert.deepEqual(r.missing.map((m) => [m.field_code, m.reason]), [['stems_a', '缺自取與宅配的比例'], ['stems_b', '缺自取與宅配的比例']])
})

test('選項外的值被公式引用 → 擋試算（blockers）；沒被引用 → 只標記，不擋（REQ-14、AC-7）', () => {
  const f = full()
  // kind 被「單價」公式引用
  f.kind = { ...empty(), off_option: true, raw: '鬱金香', basis: 'material' }
  let r = judge(schema, f)
  assert.equal(r.verdict, 'lead', '選項外算已填，判定不變')
  assert.deepEqual(r.blockers.map((b) => b.field_code), ['kind'])
  assert.match(r.blockers[0].reason, /選項外/)
  // 沒被引用的欄位（weird 只是文字，沒有公式用到）
  const g = full()
  g.weird = { ...empty(), off_option: true, raw: '其他', basis: 'material' }
  r = judge(schema, g)
  assert.deepEqual(r.blockers, [])
})

test('同樣輸入判兩次結果一樣（NFR-01）', () => {
  assert.deepEqual(judge(schema, full()), judge(schema, full()))
})

test('判定只看設定檔：換一份完全不同的設定檔也一樣能判（INV-5、AC-3）', () => {
  const other = buildSchema({
    fields: [
      { code: 'a', name: '甲', dimension: 'X', type: '文字', unit: '', options: '', required: true, lead_key: '窗口', note: '' },
      { code: 'b', name: '乙', dimension: 'X', type: '數字', unit: '', options: '', required: false, lead_key: '', note: '' },
    ],
    derived: [],
  })
  assert.equal(judge(other, { a: has('x'), b: empty() }).verdict, 'lead')
  assert.equal(judge(other, { a: empty(), b: has(1) }).verdict, 'incomplete')
})
