// 從候選句整理成需求單的測試（REQ-01～REQ-14、LEAD-01～LEAD-02；設計 R-1～R-8、AC-2、AC-3、AC-4、AC-7）。
// 用虛構的花店設定與素材：程式沒看過的欄位與產業，一樣要能分組、補值、拆欄、判定。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildRequirement } from './build.js'
import { FICTION } from './fiction.fixture.js'

// 素材：kind 信 email／錄音 recording／筆記 note
const mat = (id, kind, date, candidates) => ({ id, kind, file_name: `${kind}_${id}`, date, candidates })
// 候選句：AI 只抄原句（CORE-03）；程式換算
const cand = (field_code, value_text, extra = {}) => ({ field_code, excerpt: value_text, value_text, speaker: 'customer', is_guess: false, ...extra })
const choice = (field_code, ch, extra = {}) => ({ field_code, excerpt: ch, value_text: ch, choice: ch, speaker: 'customer', is_guess: false, ...extra })

// 基本款：把必填欄位都講齊的一份素材
const base = (extra = []) =>
  mat('m1', 'email', '2026-10-05', [
    cand('shop', '甲花店'),
    cand('boss', '陳小姐'),
    cand('when', '12/1'),
    cand('money', '五萬元'),
    choice('kind', '玫瑰'),
    choice('ship', '宅配'),
    cand('stems_b', '30 束'),
    choice('vase', '是'),
    ...extra,
  ])
const run = (materials, extra = {}) => buildRequirement({ content: FICTION, materials, ...extra })

test('把候選句換算成值，必填齊全 → 線索（LEAD-01、R-3、R-4）', () => {
  const r = run([base()])
  assert.equal(r.verdict, 'lead')
  assert.equal(r.fields.when.value, '2026-12-01')
  assert.equal(r.fields.when.base_date, '2026-10-05')
  assert.equal(r.fields.money.value, 50000)
  assert.equal(r.fields.vase.value, 1)
  assert.equal(r.fields.kind.value, '玫瑰')
  assert.equal(r.fields.shop.sources[0].file_name, 'email_m1')
  assert.equal(r.fields.shop.sources[0].excerpt, '甲花店')
})

test('AC-2：舊信說 A、新筆記說 B → 取 A、標待確認、列衝突（REQ-02）', () => {
  const r = run([base(), mat('n1', 'note', '2026-10-09', [cand('money', '八萬')])].map((m, i) => (i === 0 ? { ...m, date: '2026-10-01' } : m)))
  assert.equal(r.fields.money.value, 50000)
  assert.equal(r.fields.money.needs_check, true)
  assert.equal(r.conflicts.length, 1)
  const c = r.conflicts[0]
  assert.equal(c.field_code, 'money')
  assert.equal(c.adopted.value, 50000)
  assert.deepEqual(c.dropped.map((d) => [d.value, d.source.file_name, d.source.date, d.rule]), [[80000, 'note_n1', '2026-10-09', 'source_priority']])
  assert.equal(c.needs_check, true)
})

test('AC-3：設定檔的補值——未提及填、條件填 0（R-1）', () => {
  const r = run([base()])
  assert.deepEqual([r.fields.cards.value, r.fields.cards.basis], [1, 'default'])
  // 運送方式是宅配 → 自取數量填 0
  assert.deepEqual([r.fields.stems_a.value, r.fields.stems_a.basis], [0, 'default'])
  assert.equal(r.fields.stems_b.value, 30)
  assert.equal(r.fields.stems_b.basis, 'material')
})

test('條件補值：條件講的欄位沒有值，就不補（R-1）', () => {
  const m = base()
  m.candidates = m.candidates.filter((c) => c.field_code !== 'ship')
  const r = run([m])
  assert.equal(r.fields.stems_a.value, null)
  assert.equal(r.verdict, 'incomplete')
})

test('AC-3：合計組——客戶講總量，依比例拆成兩欄，合計不變（R-6、REQ-13）', () => {
  const m = mat('m1', 'recording', '2026-10-05', [
    ...base().candidates.filter((c) => !['ship', 'stems_b'].includes(c.field_code)),
    choice('ship', '兩者'),
    cand('stems_total', '100 束', { shares: [{ field_code: 'stems_a', text: '大概占六成' }, { field_code: 'stems_b', text: '四成' }] }),
  ])
  const r = run([m])
  assert.equal(r.fields.stems_a.value, 60)
  assert.equal(r.fields.stems_b.value, 40)
  assert.equal(r.fields.stems_a.basis, 'split')
  assert.equal(r.fields.stems_a.approx, false, '比例說大概不讓總量標約')
  assert.match(r.fields.stems_a.raw, /六成/)
  assert.equal(r.verdict, 'lead')
})

test('合計組：只講一個比例時，另一個是剩下的；除不盡時保持合計不變（R-6）', () => {
  const mk = (total, shares) => run([mat('m1', 'recording', '2026-10-05', [
    ...base().candidates.filter((c) => !['ship', 'stems_b'].includes(c.field_code)),
    choice('ship', '兩者'),
    cand('stems_total', total, { shares }),
  ])])
  let r = mk('100 束', [{ field_code: 'stems_a', text: '七成' }])
  assert.deepEqual([r.fields.stems_a.value, r.fields.stems_b.value], [70, 30])
  r = mk('101 束', [{ field_code: 'stems_a', text: '五成' }, { field_code: 'stems_b', text: '五成' }])
  assert.equal(r.fields.stems_a.value + r.fields.stems_b.value, 101)
})

test('AC-4：渠道兩種、沒講比例 → 兩欄留空、列待補，缺項寫比例；總量原句保留（R-6）', () => {
  const m = mat('m1', 'recording', '2026-10-05', [
    ...base().candidates.filter((c) => !['ship', 'stems_b'].includes(c.field_code)),
    choice('ship', '兩者'),
    cand('stems_total', '大概 100 束'),
  ])
  const r = run([m])
  assert.equal(r.fields.stems_a.value, null)
  assert.equal(r.fields.stems_b.value, null)
  assert.equal(r.verdict, 'incomplete')
  assert.deepEqual(r.missing.map((x) => [x.field_code, x.reason]), [['stems_a', '缺自取與宅配的比例'], ['stems_b', '缺自取與宅配的比例']])
  assert.match(r.fields.stems_a.note, /大概 100 束/)
})

test('比例可以在另一句候選上，總量那句看不看得懂都不影響（R-6）', () => {
  const m = mat('m1', 'recording', '2026-10-05', [
    ...base().candidates.filter((c) => !['ship', 'stems_b'].includes(c.field_code)),
    choice('ship', '兩者'),
    cand('stems_total', '100 束'),
    { field_code: 'stems_total', excerpt: '自取六成宅配四成', speaker: 'customer', is_guess: false, shares: [{ field_code: 'stems_a', text: '六成' }, { field_code: 'stems_b', text: '四成' }] },
  ])
  const r = run([m])
  assert.deepEqual([r.fields.stems_a.value, r.fields.stems_b.value], [60, 40])
})

test('來信講總量但沒有比例（shares 是空的）、錄音有比例：比例取錄音的，不被排名較前的空比例蓋掉（R-6）', () => {
  const mail1 = mat('e1', 'email', '2026-10-12', [
    ...base().candidates.filter((c) => !['ship', 'stems_b'].includes(c.field_code)),
    choice('ship', '兩者'),
    cand('stems_total', '100 束', { shares: [] }),
  ])
  const rec = mat('r1', 'recording', '2026-10-08', [cand('stems_total', '八十束', { shares: [{ field_code: 'stems_a', text: '六成' }, { field_code: 'stems_b', text: '四成' }] })])
  const r = run([mail1, rec])
  assert.deepEqual([r.fields.stems_a.value, r.fields.stems_b.value], [60, 40])
})

test('AC-4：比例加起來不是 100% 就當沒講清楚（R-6）', () => {
  const m = mat('m1', 'recording', '2026-10-05', [
    ...base().candidates.filter((c) => !['ship', 'stems_b'].includes(c.field_code)),
    choice('ship', '兩者'),
    cand('stems_total', '100 束', { shares: [{ field_code: 'stems_a', text: '六成' }, { field_code: 'stems_b', text: '五成' }] }),
  ])
  assert.equal(run([m]).fields.stems_a.value, null)
})

test('AC-4：渠道只有一種 → 另一欄填 0，整個總量給剩下那一欄（R-6）', () => {
  const m = mat('m1', 'email', '2026-10-05', [
    ...base().candidates.filter((c) => !['ship', 'stems_b'].includes(c.field_code)),
    choice('ship', '自取'),
    cand('stems_total', '50 束'),
  ])
  const r = run([m])
  assert.deepEqual([r.fields.stems_b.value, r.fields.stems_b.basis], [0, 'default'])
  assert.deepEqual([r.fields.stems_a.value, r.fields.stems_a.basis], [50, 'split'])
  assert.equal(r.verdict, 'lead')
})

test('合計組的總量也要選值、列衝突：先比總量、再拆欄，只算一筆（設計 F-1）', () => {
  const rec = mat('r1', 'recording', '2026-10-01', [
    choice('ship', '兩者'),
    cand('stems_total', '大概八十束', { shares: [{ field_code: 'stems_a', text: '六成' }, { field_code: 'stems_b', text: '四成' }] }),
  ])
  const mail = mat('e1', 'email', '2026-10-05', [...base().candidates.filter((c) => !['ship', 'stems_b'].includes(c.field_code)), cand('stems_total', '100 束')])
  const r = run([rec, mail])
  assert.deepEqual([r.fields.stems_a.value, r.fields.stems_b.value], [60, 40])
  assert.equal(r.conflicts.length, 1, '拆成兩欄也只列總量那一筆')
  assert.equal(r.conflicts[0].field_code, 'stems_total')
  assert.equal(r.conflicts[0].adopted.value, 100)
  assert.equal(r.conflicts[0].dropped[0].value, 80)
})

test('AC-7：選項外 → 算已填、留原文；被公式引用才擋試算（R-7、REQ-14）', () => {
  const m = base()
  m.candidates = m.candidates.filter((c) => c.field_code !== 'kind')
  m.candidates.push({ field_code: 'kind', excerpt: '想要鬱金香', value_text: '鬱金香', choice: 'none', speaker: 'customer', is_guess: false })
  const r = run([m])
  assert.deepEqual([r.fields.kind.value, r.fields.kind.raw, r.fields.kind.off_option], [null, '鬱金香', true])
  assert.equal(r.verdict, 'lead')
  assert.deepEqual(r.blockers.map((b) => b.field_code), ['kind'])
})

test('選項外但公式沒用到 → 只標記、不擋（AC-7）', () => {
  const content = { ...FICTION, derived: FICTION.derived.filter((d) => d.code !== 'price'), items: [{ code: 'i1', name: '花費', category: '花', formula: 'stems_total * 100' }] }
  const m = base()
  m.candidates = m.candidates.filter((c) => c.field_code !== 'kind')
  m.candidates.push({ field_code: 'kind', excerpt: '鬱金香', value_text: '鬱金香', choice: 'none', speaker: 'customer', is_guess: false })
  const r = buildRequirement({ content, materials: [m] })
  assert.equal(r.fields.kind.off_option, true)
  assert.deepEqual(r.blockers, [])
})

test('「整間」這類說法：取另一欄的採用值，約值一起標約（R-3）', () => {
  const m = mat('m1', 'email', '2026-10-05', [
    cand('area', '約 40 坪'),
    { field_code: 'stems_a', excerpt: '跟展示面積一樣多', value_text: '整間', same_as: 'area', speaker: 'customer', is_guess: false },
  ])
  const r = run([m])
  assert.deepEqual([r.fields.stems_a.value, r.fields.stems_a.approx, r.fields.stems_a.basis], [40, true, 'copied'])
})

test('業務推測：有客戶說法就採客戶的；只有推測就不採用，顯示那句（REQ-04）', () => {
  const rec = mat('r1', 'recording', '2026-10-05', [choice('kind', '百合')])
  const note = mat('n1', 'note', '2026-10-08', [choice('kind', '玫瑰', { speaker: 'staff', is_guess: true })])
  let r = run([rec, note])
  assert.equal(r.fields.kind.value, '百合')
  assert.equal(r.conflicts[0].dropped[0].rule, 'guess_last')
  r = run([note])
  assert.equal(r.fields.kind.value, null)
  assert.match(r.fields.kind.note, /玫瑰/)
  assert.match(r.fields.kind.note, /推測/)
  assert.equal(r.missing.some((x) => x.field_code === 'kind'), true)
})

test('看不懂的數字與日期：留空請業務填，不猜，也不套預設（R-3、R-4）', () => {
  const m = base([cand('cards', '很多張')])
  m.candidates = m.candidates.filter((c) => c.field_code !== 'when').concat(cand('when', '盡快'))
  const r = run([m])
  assert.equal(r.fields.cards.value, null, '客戶提到了就不套「未提及」的預設')
  assert.equal(r.fields.cards.unreadable, true)
  assert.equal(r.fields.when.value, null)
  assert.deepEqual(r.missing.map((x) => [x.field_code, x.reason]), [['when', '原句看不懂，請業務填']])
})

test('AI 回的不合格候選全部不採用，並記錄原因：代碼不在清單、選項不合法（R-2、AC-5 的一部分）', () => {
  const m = base([cand('not_a_field', '123'), choice('kind', '塑膠花')])
  const r = run([m])
  assert.equal(r.rejected.length, 2)
  assert.deepEqual(r.rejected.map((x) => x.field_code).sort(), ['kind', 'not_a_field'])
  assert.equal(r.fields.kind.value, '玫瑰')
})

test('是否欄位存 1／0（R-1）', () => {
  const m = base()
  m.candidates = m.candidates.filter((c) => c.field_code !== 'vase').concat(choice('vase', '否'))
  assert.equal(run([m]).fields.vase.value, 0)
})

test('日期用說話那天當基準日：相對說法照該素材的日期算（R-4）', () => {
  const m = base()
  m.candidates = m.candidates.filter((c) => c.field_code !== 'when').concat(cand('when', '下個月第一個週六'))
  const r = run([{ ...m, date: '2026-10-01' }])
  assert.deepEqual([r.fields.when.value, r.fields.when.base_date], ['2026-11-07', '2026-10-01'])
})

test('結果摘要：必填已填幾個、約值件數（數字與日期分開、整間照抄不重複算）、選項外件數、衝突件數（設計 F-6）', () => {
  const m = mat('m1', 'email', '2026-10-05', [
    ...base().candidates,
    cand('area', '約 40 坪'),
    { field_code: 'cards', excerpt: '整間', value_text: '整間', same_as: 'area', speaker: 'customer', is_guess: false },
  ])
  const r = run([m])
  assert.equal(r.summary.required_total, 9)
  assert.equal(r.summary.required_filled, 9)
  assert.equal(r.summary.approx_numbers, 1)
  assert.equal(r.summary.approx_dates, 0)
  assert.equal(r.summary.off_option, 0)
  assert.equal(r.summary.conflicts, 0)
})

test('每次結果一樣，和素材送進來的順序無關（NFR-01、INV-6）', () => {
  const a = mat('a', 'note', '2026-10-05', [cand('money', '三萬')])
  const b = mat('b', 'note', '2026-10-05', [cand('money', '四萬')])
  const c = mat('c', 'recording', '2026-10-04', [cand('money', '六萬')])
  const x = run([base(), a, b, c])
  const y = run([c, b, a, base()])
  assert.deepEqual(x, y)
  assert.deepEqual(x, run([base(), a, b, c]))
})

test('沒有任何素材 → 全部待補，不報錯', () => {
  const r = run([])
  assert.equal(r.verdict, 'incomplete')
  assert.equal(r.missing.length, 9)
})
