// 素材案件的試算檢查（CALC-05、AC-02、REQ-14；設計 AC-3、AC-6）。執行：node --test
// 素材的公司、案件名稱與數字不進 repo（TECH-03）：這個檔只讀 _private/，名稱只在執行時從 _private/ 的 JSON 讀出來。
// _private/ 只在組員電腦，沒有就跳過（CI 也跳過；CI 只還原產業設定檔，Q-067-2 選 C）。
// 預期值在 _private/測試需求單/，不得修改；對不上就停下來列出中間值（CLAUDE.md）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readXlsx, toBook } from '../../../tests/helpers/read-xlsx.js'
import { parseConfigBook } from '../config-import/config-book.js'
import * as engine from './engine.js'
const { runCalc } = engine

const privateDir = fileURLToPath(new URL('../../../_private/', import.meta.url))
const ac02Dir = join(privateDir, '測試需求單', 'AC-02')
const configDir = join(privateDir, '設定檔')
const skip = process.env.CI === 'true'
  ? 'CI 不執行素材案件'
  : !existsSync(ac02Dir) && '沒有 _private/測試需求單/AC-02/（只在組員電腦）'

const cases = skip ? [] : readdirSync(ac02Dir).filter((n) => n.endsWith('.json')).sort().map((n) => JSON.parse(readFileSync(join(ac02Dir, n), 'utf8')))
const configs = new Map()
function loadConfig(file) {
  if (!configs.has(file)) {
    const parsed = parseConfigBook(toBook(readXlsx(join(configDir, file))))
    assert.deepEqual(parsed.errors, [], `產業設定檔 ${file} 沒通過匯入檢查`)
    configs.set(file, parsed.content)
  }
  return configs.get(file)
}

test('AC-02 測試需求單（CALC-05）', { skip }, async (t) => {
  assert.equal(cases.length, 11, 'AC-02 必須包含 11 份測試需求單')
  for (const c of cases) {
    await t.test(`${c.id ?? ''} ${c.title ?? ''}`, () => {
      const r = runCalc({ content: loadConfig(c.config_file), fieldValues: c.field_values })
      assert.equal(r.ok, true, `試算失敗：${JSON.stringify(r.error)}`)
      assert.equal(r.suggested_price, c.expected.suggested_price, '建議報價')
      assert.equal(r.floor_price, c.expected.floor_price, '公司底價')
      if (c.expected.price_with_tax !== undefined) assert.equal(r.price_with_tax, c.expected.price_with_tax, '含稅總價')
    })
  }
})

// 被公式引用的選項欄位填了選項外的值 → 算不出來；沒被引用的不擋（REQ-14；設計 AC-6）。
// 用有 material_grade（被引用）與 site_type（沒被引用）兩個選項欄位的那份設定檔的第一件。
test('選項外的值：被公式引用才擋（REQ-14、AC-6）', { skip }, () => {
  const c = cases.find((x) => {
    const codes = loadConfig(x.config_file).fields.map((f) => f.code)
    return codes.includes('material_grade') && codes.includes('site_type')
  })
  assert.ok(c, '找不到有 material_grade 與 site_type 的測試需求單')
  const content = loadConfig(c.config_file)

  const graded = runCalc({ content, fieldValues: { ...c.field_values, material_grade: '特級' } })
  assert.equal(graded.ok, false)
  assert.match(graded.error.reason, /選項外，待業務歸類/)
  assert.equal(graded.error.code, 'material_grade')
  assert.equal('suggested_price' in graded, false)

  const base = runCalc({ content, fieldValues: c.field_values })
  const site = runCalc({ content, fieldValues: { ...c.field_values, site_type: '展示間' } })
  assert.equal(site.ok, true, JSON.stringify(site.error))
  assert.equal(site.suggested_price, base.suggested_price)
})

test('素材預算與匯入報價改價依 PRD 算例驗證（CALC-06、CALC-07、CORE-04）', { skip }, () => {
  const prd = readFileSync(join(privateDir, 'PRD.md'), 'utf8')
  const [budgetInWan, floorText] = prd.match(/預算 (\d+) 萬低於底價 ([\d,]+)/).slice(1)
  const budget = Number(budgetInWan) * 10000
  const floor = Number(floorText.replaceAll(',', ''))
  const quoteCase = cases.find((c) => c.expected.floor_price === floor)
  assert.ok(quoteCase)
  const calc = runCalc({ content: loadConfig(quoteCase.config_file), fieldValues: quoteCase.field_values })
  assert.equal(calc.ok, true, JSON.stringify(calc.error))
  assert.equal(engine.negotiationOf({ budget, floor: calc.floor_price, suggested: calc.suggested_price }).amount, floor - budget)
  const expectedMargin = prd.match(/但毛利率 (\d+\.\d+)%/)[1]
  assert.equal(engine.priceAt({ price: budget, costPlusMgmt: calc.cost_plus_mgmt }).margin_pct_2dp, expectedMargin)

  const [original, edited, margin] = prd.match(/降 5%：([\d,]+) → ([\d,]+)，毛利率約 (\d+\.\d+)%/).slice(1)
  const result = engine.importedBasisOf({ price: Number(original.replaceAll(',', '')), margin: '0.29', minMargin: '0.15' })
  const updated = engine.priceAt({ price: Number(edited.replaceAll(',', '')), costPlusMgmt: result.cost_plus_mgmt, floorPrice: result.floor_price })
  assert.equal(updated.margin_pct_1dp, margin)
  assert.equal(updated.below_floor, false)
})

// AC-03：以建議報價送核時的核准層級（APV-02～APV-04；設計 AC-11）。
// 預期層級在 _private/驗收對照表.md 的 AC-03 表（案件名稱只在執行時讀出，不寫進 repo）；門檻用 APV-02 的 15%、2,000,000。
const ac03Expected = () => {
  const text = readFileSync(join(privateDir, '驗收對照表.md'), 'utf8')
  const section = text.slice(text.indexOf('## AC-03'), text.indexOf('### 相關規則的驗證案例', text.indexOf('## AC-03')))
  const expected = new Map()
  for (const line of section.split('\n')) {
    const cells = line.split('|').map((s) => s.trim())
    if (cells.length < 5 || !/業務主管/.test(cells[3])) continue
    const level = cells[3].includes('總經理') ? 'manager_gm' : 'manager'
    const gross = /^[\d,]+/.test(cells[2]) ? Number(cells[2].match(/^[\d,]+/)[0].replaceAll(',', '')) : null
    const group = cells[1].match(/（(.+)）/)
    const names = group ? group[1].split('、') : [cells[1]]
    for (const name of names) expected.set(name.trim(), { level, gross })
  }
  return expected
}

test('AC-03 以建議報價送核的核准層級（APV-02～APV-04）', { skip }, async (t) => {
  const expected = ac03Expected()
  const thresholds = { margin_min: '0.15', gross_limit: 2000000 }
  const covered = cases.filter((c) => expected.has(c.id))
  // AC-03 表列、而且有 AC-02 測試需求單的 11 件（表上另有一件沒有測試需求單，測不到；設計 AC-11）
  assert.equal(covered.length, 11, 'AC-03 表列且有測試需求單的應是 11 件')
  for (const c of covered) {
    await t.test(`${c.id}`, () => {
      const r = runCalc({ content: loadConfig(c.config_file), fieldValues: c.field_values })
      assert.equal(r.ok, true, JSON.stringify(r.error))
      const want = expected.get(c.id)
      if (want.gross !== null) assert.equal(r.price_with_tax, want.gross, '含稅總價')
      const got = engine.levelOf({ price: r.suggested_price, costPlusMgmt: r.cost_plus_mgmt, floorPrice: r.floor_price, thresholds })
      assert.equal(got.level, want.level, got.reasons.join('／'))
    })
  }
})

test('PRD 預算報價低於底價、毛利率 15.63% 只需主管（APV-04）', { skip }, () => {
  const prd = readFileSync(join(privateDir, 'PRD.md'), 'utf8')
  const [budgetInWan, floorText] = prd.match(/預算 (\d+) 萬低於底價 ([\d,]+)/).slice(1)
  const floor = Number(floorText.replaceAll(',', ''))
  const quoteCase = cases.find((c) => c.expected.floor_price === floor)
  const calc = runCalc({ content: loadConfig(quoteCase.config_file), fieldValues: quoteCase.field_values })
  const got = engine.levelOf({
    price: Number(budgetInWan) * 10000, costPlusMgmt: calc.cost_plus_mgmt, floorPrice: calc.floor_price,
    thresholds: { margin_min: '0.15', gross_limit: 2000000 },
  })
  assert.equal(got.level, 'manager')
  assert.equal(got.reasons[1], '低於公司底價不等於低於毛利率門檻')
})
