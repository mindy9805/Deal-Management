// 可疑信標記的測試（步驟 3 里程碑 3-e；SEC-02、設計 R-10、AC-13）。
// 只做標記：素材被標為可疑時，需求資料照用，採用值來自可疑信的每個欄位都標「來源：可疑信」，判定不變。
// 哪封信可疑由步驟 8 判斷（Q-071-7 選 A），這裡測試時直接把素材的 suspicious 設成 true。
// 用虛構的花店設定與素材（CORE-01）。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildRequirement } from './build.js'
import { FICTION } from './fiction.fixture.js'

const mat = (id, kind, date, candidates, suspicious) => ({ id, kind, file_name: `${kind}_${id}`, date, candidates, ...(suspicious === undefined ? {} : { suspicious }) })
const cand = (field_code, value_text, extra = {}) => ({ field_code, excerpt: value_text, value_text, speaker: 'customer', is_guess: false, ...extra })
const choice = (field_code, ch, extra = {}) => ({ field_code, excerpt: ch, value_text: ch, choice: ch, speaker: 'customer', is_guess: false, ...extra })
const all = (extra = []) => [
  cand('shop', '甲花店'),
  cand('boss', '陳小姐'),
  cand('when', '12/1'),
  cand('money', '五萬元'),
  choice('kind', '玫瑰'),
  choice('ship', '宅配'),
  cand('stems_b', '30 束'),
  choice('vase', '是'),
  ...extra,
]
const run = (materials) => buildRequirement({ content: FICTION, materials })
const marked = (r) => Object.keys(r.fields).filter((k) => r.fields[k].suspicious_source).sort()

test('AC-13：採用值來自可疑信的每個欄位都標可疑，其他來源的欄位不標（SEC-02、R-10）', () => {
  const mail = mat('m1', 'email', '2026-10-05', all(), true)
  const rec = mat('r1', 'recording', '2026-10-06', [cand('area', '約 40 坪')])
  const r = run([mail, rec])
  assert.deepEqual(marked(r), ['boss', 'kind', 'money', 'shop', 'ship', 'stems_b', 'vase', 'when'].sort())
  assert.equal(r.fields.area.suspicious_source, false)
  assert.equal(r.fields.area.value, 40)
})

test('AC-13：標可疑不改任何值，也不改判定、缺項、擋試算（SEC-02：需求資料照用）', () => {
  const strip = (r) => Object.fromEntries(Object.entries(r.fields).map(([k, f]) => [k, { ...f, suspicious_source: false, sources: f.sources.map(({ suspicious: _s, ...rest }) => rest) }]))
  const clean = run([mat('m1', 'email', '2026-10-05', all(), false)])
  const flagged = run([mat('m1', 'email', '2026-10-05', all(), true)])
  assert.deepEqual([flagged.verdict, flagged.missing, flagged.blockers], [clean.verdict, clean.missing, clean.blockers])
  assert.deepEqual(strip(flagged), strip(clean))
  assert.equal(flagged.fields.money.value, 50000)
})

test('素材沒有 suspicious 欄位（舊資料）一律當作不可疑，結果裡完全沒有可疑的痕跡（NFR-01）', () => {
  const r = run([mat('m1', 'email', '2026-10-05', all())])
  assert.deepEqual(marked(r), [])
  assert.equal(JSON.stringify(r).includes('"suspicious":'), false)
})

test('可疑信和別份素材講一樣的內容：值相同沒有衝突，信的順位較高，採用值來自可疑信所以照標（設計 F-8）', () => {
  const mail = mat('m1', 'email', '2026-10-05', [cand('money', '五萬元')], true)
  const rec = mat('r1', 'recording', '2026-10-06', [cand('money', '五萬元')])
  const r = run([mail, rec])
  assert.equal(r.fields.money.suspicious_source, true)
  assert.equal(r.conflicts.length, 0)
})

test('可疑的素材排名較低、沒有被採用：採用的是別份素材，這個欄位不標（SEC-02：採用值來自可疑信才標）', () => {
  const mail = mat('m1', 'email', '2026-10-05', [cand('money', '五萬元')])
  const rec = mat('r1', 'recording', '2026-10-06', [cand('money', '八萬元')])
  const note = mat('n1', 'note', '2026-10-07', [cand('money', '九萬元')], true)
  const r = run([mail, rec, note])
  assert.equal(r.fields.money.value, 50000)
  assert.equal(r.fields.money.suspicious_source, false)
})

test('AC-13：可疑信蓋掉錄音：衝突的採用值出處標可疑，捨棄的錄音不標（R-10）', () => {
  const mail = mat('m1', 'email', '2026-10-05', [cand('money', '八萬元'), cand('shop', '甲花店')], true)
  const rec = mat('r1', 'recording', '2026-10-06', [cand('money', '五萬元')])
  const r = run([mail, rec])
  const money = r.conflicts.find((c) => c.field_code === 'money')
  assert.equal(money.adopted.source.suspicious, true)
  assert.equal(money.dropped[0].source.suspicious, undefined)
  assert.equal(r.conflicts.length, 1)
  assert.equal(r.fields.money.suspicious_source, true)
})

test('「整間」照抄別欄：照抄的那句來自可疑信就標；合計組依比例拆開：總量來自可疑信，拆出的欄位都標（R-3、R-6）', () => {
  const copy = mat('m1', 'email', '2026-10-05', [cand('area', '約 40 坪'), { field_code: 'stems_a', excerpt: '跟展示面積一樣多', value_text: '整間', same_as: 'area', speaker: 'customer', is_guess: false }], true)
  const r1 = run([copy])
  assert.deepEqual([r1.fields.area.suspicious_source, r1.fields.stems_a.suspicious_source], [true, true])

  const split = mat('m2', 'email', '2026-10-05', [cand('stems_total', '100 束', { shares: [{ field_code: 'stems_a', text: '六成' }, { field_code: 'stems_b', text: '四成' }] })], true)
  const r2 = run([split])
  assert.deepEqual([r2.fields.stems_a.basis, r2.fields.stems_a.suspicious_source, r2.fields.stems_b.suspicious_source], ['split', true, true])
})

test('設定檔預設補的值不是來自信，不標可疑（R-1）', () => {
  const r = run([mat('m1', 'email', '2026-10-05', all(), true)])
  const defaulted = Object.values(r.fields).filter((f) => f.basis === 'default')
  assert.ok(defaulted.length > 0, '這個虛構設定檔應該有預設補值的欄位')
  for (const f of defaulted) assert.equal(f.suspicious_source, false)
})

test('結果摘要多一個「來自可疑信的欄位數」；沒有可疑信是 0（SEC-02、設計 F-6）', () => {
  assert.equal(run([mat('m1', 'email', '2026-10-05', all(), true)]).summary.suspicious_fields, 8)
  assert.equal(run([mat('m1', 'email', '2026-10-05', all(), false)]).summary.suspicious_fields, 0)
})

test('同樣的素材跑兩次、素材順序不同，結果完全一樣（NFR-01、INV-6）', () => {
  const a = mat('m1', 'email', '2026-10-05', [cand('money', '八萬元')], true)
  const b = mat('r1', 'recording', '2026-10-06', [cand('money', '五萬元')])
  assert.deepEqual(run([a, b]), run([b, a]))
  assert.deepEqual(run([a, b]), run([a, b]))
})
