// 素材案件的報價資料檢查（APV-03、QUOTE-02；設計 A-098 AC-2、AC-7）。執行：node --test
// 素材的公司、案件名稱與數字不進 repo（TECH-03）：這個檔只讀 _private/，名稱只在執行時從 _private/ 的 JSON 讀出來。
// _private/ 只在組員電腦，沒有就跳過（CI 也跳過，同 calc/private-cases.test.js）。
// 每一份測試需求單都用建議報價產生報價資料：
//   - 月費制（設定檔的計價項目引用合約月數）：月費 × 月數＋前置費＝整約未稅，月費是正確的四捨五入（APV-03、AC-2）
//   - 條件固定成立、列「不包含」的項目（例：場地、餐飲、講者與表演）一定列在不包含（QUOTE-02 驗證案例、AC-7）
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readXlsx, toBook } from '../../../tests/helpers/read-xlsx.js'
import { parseConfigBook } from '../config-import/config-book.js'
import { priceAt, runCalc } from '../calc/engine.js'
import { buildCustomerQuote, isMonthlyConfig } from './doc.js'

const privateDir = fileURLToPath(new URL('../../../_private/', import.meta.url))
const ac02Dir = join(privateDir, '測試需求單', 'AC-02')
const skip = process.env.CI === 'true'
  ? 'CI 不執行素材案件'
  : !existsSync(ac02Dir) && '沒有 _private/測試需求單/AC-02/（只在組員電腦）'

const cases = skip ? [] : readdirSync(ac02Dir).filter((n) => n.endsWith('.json')).sort().map((n) => JSON.parse(readFileSync(join(ac02Dir, n), 'utf8')))
const configs = new Map()
const loadConfig = (file) => {
  if (!configs.has(file)) configs.set(file, parseConfigBook(toBook(readXlsx(join(privateDir, '設定檔', file)))).content)
  return configs.get(file)
}

test('AC-02 測試需求單的報價資料：月費拆分與固定不包含的項目（APV-03、QUOTE-02）', { skip }, async (t) => {
  let monthlyCases = 0
  for (const c of cases) {
    await t.test(`${c.id ?? ''} ${c.title ?? ''}`, () => {
      const content = loadConfig(c.config_file)
      const calc = runCalc({ content, fieldValues: c.field_values })
      assert.equal(calc.ok, true, JSON.stringify(calc.error))
      assert.equal(calc.suggested_price, c.expected.suggested_price, '建議報價（和步驟 5 一致）')
      const amounts = priceAt({ price: calc.suggested_price, costPlusMgmt: calc.cost_plus_mgmt })
      const r = buildCustomerQuote({
        quote: { price_net: amounts.price_net, tax: amounts.tax, gross: amounts.gross },
        calc: { status: 'ok', items: calc.items, inputs: { field_values: c.field_values, manual_items: [] } },
        config: { content },
      })
      assert.equal(r.ok, true, JSON.stringify(r.error))
      assert.equal(r.data.price_net, c.expected.suggested_price)

      for (const s of content.scope.filter((row) => row.condition.trim() === '1' && row.when_true === '不包含')) {
        assert.ok(r.data.scope_excluded.includes(s.item), `「${s.item}」要列在不包含`)
      }

      if (isMonthlyConfig(content)) {
        monthlyCases++
        const { monthly_fee: fee, months, setup_fee: setup } = r.data.monthly
        assert.equal(months, Number(c.field_values.contract_months))
        assert.equal(fee * months + setup, r.data.price_net, '月費 × 月數＋前置費＝整約未稅')
        // 獨立算法：整數 round(P × Cm ÷ (T × n))，0.5 進位
        const setupCost = calc.items.filter((it) => !it.manual && it.category === '前置').reduce((s, it) => s + BigInt(it.amount), 0n)
        const total = calc.items.reduce((s, it) => s + BigInt(it.amount), 0n)
        const P = BigInt(r.data.price_net); const Cm = total - setupCost; const N = BigInt(months)
        assert.equal(fee, Number((2n * P * Cm + total * N) / (2n * total * N)), '月費依成本比例、四捨五入到元')
        assert.ok(setup >= 0)
      } else {
        assert.equal(r.data.monthly, null)
      }
    })
  }
  assert.ok(monthlyCases > 0, '測試需求單裡至少要有一件月費制的案子')
})
