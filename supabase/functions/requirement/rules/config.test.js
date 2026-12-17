// 讀設定檔：欄位分組、說明欄的固定寫法、合計組（CORE-01、REQ-12、REQ-13；設計 R-1、R-6）。
// 用虛構的設定檔：程式沒看過的欄位與產業，一樣要能分組、補值、認出合計組（AC-3）。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSchema } from './config.js'
import { FICTION } from './fiction.fixture.js'

test('欄位照共通維度分組，順序照設定檔（REQ-12、CORE-01）', () => {
  const s = buildSchema(FICTION)
  assert.deepEqual(s.groups.map((g) => g.dimension), ['基本', '日程', '錢', '內容', '數量'])
  assert.deepEqual(s.groups.find((g) => g.dimension === '內容').fields.map((f) => f.code), ['kind', 'ship', 'vase', 'cards', 'area', 'weird'])
  assert.equal(s.byCode.get('money').lead_key, '預算')
})

test('選項字串拆成清單；是否欄位固定是／否', () => {
  const s = buildSchema(FICTION)
  assert.deepEqual(s.byCode.get('kind').optionList, ['玫瑰', '百合', '向日葵'])
  assert.deepEqual(s.byCode.get('vase').optionList, ['是', '否'])
})

test('說明欄「未提及填 某值」→ 設定檔預設（R-1）', () => {
  const s = buildSchema(FICTION)
  assert.deepEqual(s.byCode.get('cards').defaultWhenUnmentioned, { value: '1' })
})

test('說明欄「<條件> 時填 某值」→ 條件補值，條件用公式解析器解析（R-1）', () => {
  const s = buildSchema(FICTION)
  const a = s.byCode.get('stems_a').defaultWhen
  assert.equal(a.length, 1)
  assert.equal(a[0].value, '0')
  assert.equal(a[0].text, 'ship == "宅配"')
  assert.ok(a[0].ast, '條件有解析成語法樹')
})

test('說明欄「1 甲 ≈ 數字 乙」加四捨五入 → 單位換算（R-1）', () => {
  const s = buildSchema(FICTION)
  assert.deepEqual(s.byCode.get('area').conv, { from: '坪', to: '平方公尺', factor: '3.3058' })
})

test('看不懂的說明文字不套用任何補值，也不報錯（R-1）', () => {
  const s = buildSchema(FICTION)
  const w = s.byCode.get('weird')
  assert.equal(w.defaultWhenUnmentioned, null)
  assert.deepEqual(w.defaultWhen, [])
  assert.equal(w.conv, null)
})

test('衍生計算剛好是幾個數字欄位相加 → 合計組，程式從公式認出來（R-6、REQ-13）', () => {
  const s = buildSchema(FICTION)
  assert.equal(s.sumGroups.length, 1)
  const g = s.sumGroups[0]
  assert.equal(g.code, 'stems_total')
  assert.deepEqual(g.members, ['stems_a', 'stems_b'])
  assert.equal(g.name, '總束數（自取＋宅配）')
  // 比例缺項的說法取自名稱括號：自取與宅配的比例
  assert.deepEqual(g.labels, ['自取', '宅配'])
  assert.equal(g.unit, '束')
})

test('不是單純相加的公式不是合計組（R-6）', () => {
  const s = buildSchema({
    fields: FICTION.fields,
    derived: [
      { code: 'x1', name: '乘', formula: 'stems_a * stems_b' },
      { code: 'x2', name: '加一個常數', formula: 'stems_a + 5' },
      { code: 'x3', name: '加到非數字欄', formula: 'stems_a + vase' },
      { code: 'x4', name: '只有一欄', formula: 'stems_a' },
    ],
  })
  assert.deepEqual(s.sumGroups, [])
})

test('選項外的欄位被哪些公式引用：掃衍生計算、計價項目、範圍項目的條件（R-7）', () => {
  const s = buildSchema(FICTION)
  assert.deepEqual([...s.referenced].sort(), ['kind', 'stems_a', 'stems_b', 'vase'].sort())
})

test('公式寫錯的列忽略，不讓整份設定壞掉（R-1）', () => {
  const s = buildSchema({ fields: FICTION.fields, derived: [{ code: 'bad', name: '壞', formula: 'max(1, 2)' }] })
  assert.deepEqual(s.sumGroups, [])
})

test('程式裡不出現產業名稱與產業專屬欄位代碼（INV-5、CORE-01）', async () => {
  const { readdirSync, readFileSync } = await import('node:fs')
  const dir = new URL('./', import.meta.url)
  const banned = /客服|活動製作|裝潢|peak_|guests|total_ping|material_grade|extra_halfdays|channel|outbound/
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.js') && !n.endsWith('.test.js'))) {
    const code = readFileSync(new URL(f, dir), 'utf8')
    // 去掉註解再比對：註解可以舉例，程式本體不行
    const body = code.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n')
    assert.equal(banned.test(body), false, `${f} 出現產業名稱或專屬欄位代碼`)
  }
})
