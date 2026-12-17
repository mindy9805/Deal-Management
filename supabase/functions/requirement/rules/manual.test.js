// 業務手動填值的規則測試（REQ-11、REQ-14、CORE-03、NFR-01；設計 R-3、R-4、R-7、R-8、R-9、Q-071-3 選 A、AC-2、AC-7、AC-8）。
// 用虛構的花店設定與素材。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildRequirement } from './build.js'
import { buildSchema } from './config.js'
import { FICTION } from './fiction.fixture.js'
import { judge } from './lead.js'
import { applyChanges, carryConflicts, conflictRows, convertManual, keepManual, manualOf } from './manual.js'

const schema = buildSchema(FICTION)
const def = (code) => schema.byCode.get(code)
const opts = { baseDate: '2026-10-14' }

const mat = (id, kind, date, candidates) => ({ id, kind, file_name: `${kind}_${id}`, date, candidates })
const cand = (field_code, value_text, extra = {}) => ({ field_code, excerpt: value_text, value_text, speaker: 'customer', is_guess: false, ...extra })
const choice = (field_code, ch, extra = {}) => ({ field_code, excerpt: ch, value_text: ch, choice: ch, speaker: 'customer', is_guess: false, ...extra })
const base = (extra = [], skip = []) =>
  mat('m1', 'email', '2026-10-05', [
    cand('shop', '甲花店'), cand('boss', '陳小姐'), cand('when', '12/1'), cand('money', '五萬元'),
    choice('kind', '玫瑰'), choice('ship', '宅配'), cand('stems_b', '30 束'), choice('vase', '是'), ...extra,
  ].filter((c) => !skip.includes(c.field_code)))
const run = (materials) => buildRequirement({ content: FICTION, materials })

// ── 業務輸入換算：和素材同一套規則，不交給 AI（CORE-03） ──
test('數字：國字、單位換算、約都照素材的規則換算', () => {
  assert.deepEqual(pick(convertManual(def('money'), '五萬元', opts).field), { value: 50000, approx: false, raw: '五萬元', basis: 'manual' })
  assert.equal(convertManual(def('money'), '大概五萬', opts).field.approx, true)
  assert.equal(convertManual(def('area'), '115 平方公尺', opts).field.value, 35)
  assert.equal(convertManual(def('stems_b'), '30', opts).field.value, 30)
})
function pick(f) {
  return { value: f.value, approx: f.approx, raw: f.raw, basis: f.basis }
}

test('日期：以基準日換算；看不懂就說看不懂，不猜', () => {
  const r = convertManual(def('when'), '12/1', opts)
  assert.equal(r.field.value, '2026-12-01')
  assert.equal(r.field.base_date, '2026-10-14')
  assert.equal(convertManual(def('when'), '2027-02-01', opts).field.value, '2027-02-01')
  const bad = convertManual(def('when'), '哪天再說', opts)
  assert.equal(bad.ok, false)
  assert.match(bad.error, /日期/)
})

test('選項、是否：只接受設定檔列的選項', () => {
  assert.equal(convertManual(def('kind'), '百合', opts).field.value, '百合')
  assert.equal(convertManual(def('vase'), '是', opts).field.value, 1)
  assert.equal(convertManual(def('vase'), '否', opts).field.value, 0)
  assert.equal(convertManual(def('kind'), '牡丹', opts).ok, false)
  assert.equal(convertManual(def('vase'), '也許', opts).ok, false)
})

test('文字去掉前後空白；空的不接受；一律標手動、不是約、不是選項外', () => {
  const r = convertManual(def('boss'), '  林小姐 ', opts)
  assert.equal(r.field.value, '林小姐')
  assert.equal(r.field.basis, 'manual')
  assert.equal(r.field.off_option, false)
  assert.equal(r.field.needs_check, false)
  assert.equal(convertManual(def('boss'), '   ', opts).ok, false)
  assert.equal(convertManual(def('money'), '很多', opts).ok, false)
})

// ── 套用修改：全成功才套用、記下前後值 ──
test('修改欄位：記下前後值，沒有變的不算修改', () => {
  const built = run([base()])
  const r = applyChanges(schema, built.fields, [{ field_code: 'money', value_text: '六萬' }, { field_code: 'boss', value_text: '陳小姐' }], opts)
  assert.equal(r.ok, true)
  assert.deepEqual(r.applied, [{ field_code: 'money', from: 50000, to: 60000 }])
  assert.equal(r.fields.money.value, 60000)
  assert.equal(r.fields.money.basis, 'manual')
  assert.equal(r.fields.boss.basis, 'material', '值一樣就不動，出處照舊')
  assert.equal(built.fields.money.value, 50000, '不改到原本的物件')
})

test('有一個欄位不能用：全部不套用，說清楚是哪一欄（不猜）', () => {
  const built = run([base()])
  const r = applyChanges(schema, built.fields, [{ field_code: 'money', value_text: '六萬' }, { field_code: 'kind', value_text: '牡丹' }, { field_code: 'nope', value_text: '1' }], opts)
  assert.equal(r.ok, false)
  assert.deepEqual(r.errors.map((e) => e.field_code), ['kind', 'nope'])
  assert.equal(built.fields.money.value, 50000)
})

test('補上缺的必填欄位 → 重新判定成線索；選項外歸類後 → 解除擋試算（AC-7、R-7、R-8）', () => {
  const built = run([base([], ['boss'])])
  assert.equal(built.verdict, 'incomplete')
  const filled = applyChanges(schema, built.fields, [{ field_code: 'boss', value_text: '林小姐' }], opts)
  assert.equal(filled.ok, true)
  assert.equal(rejudge(filled.fields).verdict, 'lead')

  const only = run([offOptionMaterial()])
  assert.equal(only.fields.kind.off_option, true)
  assert.equal(only.blockers.length, 1)
  const fixed = applyChanges(schema, only.fields, [{ field_code: 'kind', value_text: '百合' }], opts)
  assert.equal(fixed.fields.kind.off_option, false)
  assert.deepEqual(rejudge(fixed.fields).blockers, [])
})
const rejudge = (fields) => judge(schema, fields)
// 客戶說的花種不在選項裡（選項外）
const offOptionMaterial = () =>
  mat('m2', 'email', '2026-10-05', [
    cand('shop', '甲花店'), cand('boss', '陳小姐'), cand('when', '12/1'), cand('money', '五萬元'),
    choice('kind', 'none', { excerpt: '牡丹', value_text: '牡丹' }), choice('ship', '宅配'), cand('stems_b', '30 束'), choice('vase', '是'),
  ])

// ── 新素材進來、業務已經手動改過（Q-071-3 選 A、AC-2） ──
test('業務改過的欄位：新素材有不同說法，保留業務的值、列進衝突、標待確認', () => {
  const before = run([base()])
  const manual = manualOf(applyChanges(schema, before.fields, [{ field_code: 'money', value_text: '六萬' }], opts).fields)
  assert.deepEqual(Object.keys(manual), ['money'])
  // 新來一份信，客戶說預算七萬
  const after = run([base(), mat('m3', 'email', '2026-10-09', [cand('money', '七萬元')])])
  assert.equal(after.fields.money.value, 70000)
  const kept = keepManual(schema, after, manual)
  assert.equal(kept.fields.money.value, 60000, '保留業務填的值')
  assert.equal(kept.fields.money.basis, 'manual')
  assert.equal(kept.fields.money.needs_check, true)
  const c = kept.conflicts.find((x) => x.field_code === 'money')
  assert.equal(c.adopted.value, 60000)
  assert.equal(c.dropped[0].value, 70000)
  assert.equal(c.dropped[0].source.file_name, 'email_m3')
  assert.equal(c.needs_check, true)
  assert.equal(kept.verdict, 'lead')
})

test('新素材說的和業務填的一樣：不算衝突，也不標待確認', () => {
  const before = run([base([], ['boss'])])
  const manual = manualOf(applyChanges(schema, before.fields, [{ field_code: 'boss', value_text: '林小姐' }], opts).fields)
  const after = run([base([], ['boss']), mat('m3', 'email', '2026-10-09', [cand('boss', '林小姐')])])
  const kept = keepManual(schema, after, manual)
  assert.equal(kept.fields.boss.basis, 'manual')
  assert.equal(kept.fields.boss.needs_check, false)
  assert.equal(kept.conflicts.some((x) => x.field_code === 'boss'), false)
})

test('素材把選項外的值歸成選項，業務歸類過：用業務的值，不另列衝突', () => {
  const built = run([offOptionMaterial()])
  const manual = manualOf(applyChanges(schema, built.fields, [{ field_code: 'kind', value_text: '百合' }], opts).fields)
  const kept = keepManual(schema, built, manual)
  assert.equal(kept.fields.kind.value, '百合')
  assert.equal(kept.conflicts.some((x) => x.field_code === 'kind'), false)
  assert.deepEqual(kept.blockers, [])
})

test('設定檔改過、欄位不見了：那一欄的手動值不帶進來', () => {
  const built = run([base()])
  const kept = keepManual(schema, built, { gone: { value: 1, raw: '1', basis: 'manual' } })
  assert.equal('gone' in kept.fields, false)
})

test('素材之間本來就有衝突的欄位，業務改過：兩邊的值都列在衝突裡', () => {
  const m1 = base()
  const m2 = mat('m4', 'email', '2026-10-08', [cand('money', '四萬元')])
  const built = run([m1, m2])
  assert.ok(built.conflicts.some((x) => x.field_code === 'money'))
  const manual = manualOf(applyChanges(schema, built.fields, [{ field_code: 'money', value_text: '六萬' }], opts).fields)
  const kept = keepManual(schema, built, manual)
  const c = kept.conflicts.filter((x) => x.field_code === 'money')
  assert.equal(c.length, 1, '同一欄只有一筆衝突')
  assert.equal(c[0].adopted.value, 60000)
  assert.deepEqual(c[0].dropped.map((d) => d.value).sort(), [40000, 50000])
})

test('同樣的輸入跑兩次，結果完全相同（NFR-01、INV-6）', () => {
  const built = run([base()])
  const manual = manualOf(applyChanges(schema, built.fields, [{ field_code: 'money', value_text: '六萬' }], opts).fields)
  const a = keepManual(schema, run([base(), mat('m3', 'email', '2026-10-09', [cand('money', '七萬元')])]), manual)
  const b = keepManual(schema, run([mat('m3', 'email', '2026-10-09', [cand('money', '七萬元')]), base()]), manual)
  assert.deepEqual(a, b)
})

// ── 衝突存成資料庫的一列；存檔修改時舊衝突帶到新版本 ──
test('衝突變成資料庫的一列：欄位、被捨棄的值、採用值、規則', () => {
  const built = run([base(), mat('m4', 'email', '2026-10-08', [cand('money', '四萬元')])])
  const rows = conflictRows(built.conflicts)
  assert.equal(rows.length, 1)
  assert.deepEqual(Object.keys(rows[0]).sort(), ['adopted', 'candidates', 'field_code', 'rule_text'])
  assert.equal(rows[0].field_code, 'money')
  assert.equal(rows[0].adopted.value, 40000, '同類型取日期新的')
  assert.equal(rows[0].candidates[0].value, 50000)
  assert.ok(rows[0].rule_text.length > 0)
})

test('存檔修改：沒動的衝突原樣帶過去；改過的欄位，採用值換成業務的值、原本採用的值留在候選裡', () => {
  const built = run([base(), mat('m4', 'email', '2026-10-08', [cand('money', '四萬元')]), mat('m5', 'email', '2026-10-09', [cand('shop', '乙花店')])])
  const prev = conflictRows(built.conflicts)
  assert.deepEqual(prev.map((r) => r.field_code).sort(), ['money', 'shop'])
  const edited = applyChanges(schema, built.fields, [{ field_code: 'money', value_text: '六萬' }], opts)
  const next = carryConflicts(prev, edited.applied, edited.fields)
  assert.deepEqual(next.find((r) => r.field_code === 'shop'), prev.find((r) => r.field_code === 'shop'))
  const money = next.find((r) => r.field_code === 'money')
  assert.equal(money.adopted.value, 60000)
  assert.deepEqual(money.candidates.map((c) => c.value).sort(), [40000, 50000])
  assert.match(money.rule_text, /手動/)
})
