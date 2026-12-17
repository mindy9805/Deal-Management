// 算例 A 的報價單：只出現未稅 80,880、稅 4,044、含稅 84,924（QUOTE-01 驗證案例；開發順序步驟 6「做完怎麼檢查」第 1 條）。
// 執行：node --test。設計 A-098 AC-1（報價資料與 docx 的文字）、AC-7（不要舞台 → 舞台列不包含）。
// 產業設定檔只在 _private/設定檔/（TECH-03）：組員電腦沒有就跳過；CI（CI=true）由密鑰還原，沒有就算失敗（同 calc/examples.test.js）。
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { docxText, numbersIn } from '../../../tests/helpers/docx-text.js'
import { readXlsx, toBook } from '../../../tests/helpers/read-xlsx.js'
import { buildQuoteDocx } from '../../../src/features/quote/quote-files.js'
import { parseConfigBook } from '../config-import/config-book.js'
import { priceAt, runCalc } from '../calc/engine.js'
import { buildCustomerQuote } from './doc.js'

const fx = JSON.parse(readFileSync(new URL('../../../tests/fixtures/calc/example-a.json', import.meta.url), 'utf8'))
const configPath = new URL(`../../../_private/設定檔/${fx.config_file}`, import.meta.url)
const missing = !existsSync(configPath)
const inCI = Boolean(process.env.CI)

if (missing && inCI) {
  test('算例 A 報價單：CI 上找不到產業設定檔（要從 GitHub 密鑰還原到 _private/設定檔/）', () => assert.fail(`找不到 ${fx.config_file}`))
} else {
  test('算例 A 報價單：金額只有未稅 80,880、稅 4,044、含稅 84,924，不要舞台列在不包含（QUOTE-01、QUOTE-02、AC-1、AC-7）',
    { skip: missing && '沒有 _private/設定檔/（只在組員電腦）' }, async () => {
      const parsed = parseConfigBook(toBook(readXlsx(configPath)))
      assert.deepEqual(parsed.errors, [])
      const content = parsed.content
      const calc = runCalc({ content, fieldValues: fx.field_values })
      assert.equal(calc.ok, true, JSON.stringify(calc.error))
      const amounts = priceAt({ price: calc.suggested_price, costPlusMgmt: calc.cost_plus_mgmt })
      assert.deepEqual([amounts.price_net, amounts.tax, amounts.gross], [80880, 4044, 84924], 'QUOTE-01 驗證案例的三個金額')

      const r = buildCustomerQuote({
        quote: { price_net: amounts.price_net, tax: amounts.tax, gross: amounts.gross, quote_no: null, quote_date: null, valid_until: null },
        calc: { status: 'ok', items: calc.items, inputs: { field_values: fx.field_values, manual_items: [] } },
        config: { content },
        client: { name: '範例公司' },
        caseRow: { customer_name: '範例客戶', contact_name: null, contact_email: null },
        owner: { name: '範例業務', email: 'sales@example.com' },
      })
      assert.equal(r.ok, true, JSON.stringify(r.error))
      assert.ok(r.data.scope_excluded.includes('舞台'), '不要舞台：舞台列在不包含（AC-7）')
      assert.ok(!r.data.scope_included.includes('舞台'))
      assert.ok(!r.data.items.some((it) => it.name === '舞台'), '舞台金額是 0，不列在項目明細')

      // docx 裡出現的數字只有三個金額、有效天數與稅率（還沒寄出，沒有單號與日期）
      const { text } = docxText(new Uint8Array(await (await buildQuoteDocx(r.data)).arrayBuffer()))
      const days = String(r.data.valid_days)
      const numbers = numbersIn(text)
      assert.deepEqual(numbers.filter((n) => !['80,880', '4,044', '84,924', days, '5'].includes(n)), [], '不能有單項金額或內部數字')
      for (const shown of ['80,880', '4,044', '84,924']) assert.ok(text.includes(shown), `要印出 ${shown}`)
    })
}
