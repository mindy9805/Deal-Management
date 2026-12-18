// 9-h 換產業測試：Iris 的第四個產業設定檔，不改程式跑匯入檢查 → 需求單判定 → 試算 → 議價提示、核准層級 → 報價單（CORE-01、NFR-03）。
// 預期值不寫在這裡：執行時從 Iris 的預期值表讀（Excel 公式算出的值），對不上就是程式錯，不改預期值（CLAUDE.md）。
// 兩個檔案只在組員電腦的 _private/設定檔/（TECH-03），沒有就跳過；CI 沒有這兩個檔，也跳過。
// 執行：node --test supabase/functions/calc/industry4.test.js
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { docxText, numbersIn } from '../../../tests/helpers/docx-text.js'
import { readXlsx, toBook } from '../../../tests/helpers/read-xlsx.js'
import { buildQuoteDocx } from '../../../src/features/quote/quote-files.js'
import { parseConfigBook } from '../config-import/config-book.js'
import { buildCustomerQuote, scanLines } from '../quote-doc/doc.js'
import { buildSchema } from '../requirement/rules/config.js'
import { judge } from '../requirement/rules/lead.js'
import { levelOf, negotiationOf, runCalc } from './engine.js'

const dir = fileURLToPath(new URL('../../../_private/設定檔/', import.meta.url))
const CONFIG = join(dir, '產業設定_光學篩選設備.xlsx')
const EXPECTED = join(dir, '預期結果_光學篩選設備.xlsx')
const skip = ![CONFIG, EXPECTED].every(existsSync) && '沒有 _private/設定檔/ 的第四個產業設定檔與預期值表（只在組員電腦）'

// APV-02 門檻：和三家的 approval_thresholds 一樣（毛利率 15%、含稅 200 萬）
const THRESHOLDS = { margin_min: '0.15', gross_limit: 2000000 }
// Excel 的日期是序號（1899-12-30 起算的天數）
const excelDate = (n) => new Date(Date.UTC(1899, 11, 30) + Number(n) * 864e5).toISOString().slice(0, 10)

function load() {
  const parsed = parseConfigBook(toBook(readXlsx(CONFIG)))
  const exp = readXlsx(EXPECTED)
  const sheet = (name) => {
    assert.ok(exp[name], `預期值表少了「${name}」分頁`)
    return exp[name]
  }
  const byCode = (name) => new Map(sheet(name).filter((r) => r.row > 1 && r.cells.A).map((r) => [r.cells.A, r.cells]))
  const result = new Map(sheet('試算結果').filter((r) => r.cells.A).map((r) => [r.cells.A, r.cells.C]))
  const want = (label) => {
    assert.ok(result.has(label), `預期值表「試算結果」找不到「${label}」`)
    return result.get(label)
  }
  // 測試需求單：欄位代碼照設定檔，日期轉成 YYYY-MM-DD
  const types = new Map(parsed.content.fields.map((f) => [f.code, f.type]))
  const fieldValues = {}
  for (const r of sheet('測試需求單')) {
    const { A: code, C: value } = r.cells
    if (r.row < 2 || !code || value === undefined) continue
    assert.ok(types.has(code), `測試需求單的欄位 ${code} 在設定檔找不到`)
    fieldValues[code] = types.get(code) === '日期' ? excelDate(value) : value
  }
  return { parsed, content: parsed.content, fieldValues, derived: byCode('衍生計算'), items: byCode('計價項目'), scope: sheet('範圍項目判定'), want }
}

test('第四個產業：W10 匯入檢查通過，七個分頁都讀到（CORE-01、CALC-04）', { skip }, () => {
  const { parsed, content } = load()
  assert.deepEqual(parsed.errors, [])
  assert.ok(content.fields.length && content.params.length && content.derived.length && content.items.length && content.scope.length && content.reminders.length)
})

test('第四個產業：測試需求單三要素與必填齊全，判定為線索（LEAD-01）', { skip }, () => {
  const { content, fieldValues } = load()
  const fields = Object.fromEntries(Object.entries(fieldValues).map(([code, value]) => [code, { value, raw: String(value), sources: [] }]))
  const r = judge(buildSchema(content), fields)
  assert.deepEqual(r.missing, [])
  assert.deepEqual(r.blockers, [])
  assert.equal(r.verdict, 'lead')
})

test('第四個產業：衍生計算、計價項目與金額都和預期值表一致（CALC-01～CALC-03、CALC-06、APV-02）', { skip }, () => {
  const { content, fieldValues, derived, items, want } = load()
  const r = runCalc({ content, fieldValues })
  assert.equal(r.ok, true, JSON.stringify(r.error))

  // 每一列都要比到，不多不少
  assert.deepEqual(r.derived.map((d) => d.code).sort(), [...derived.keys()].sort(), '衍生計算的代碼')
  for (const d of r.derived) assert.equal(Number(d.value), Number(derived.get(d.code).E), `衍生 ${d.code}`)
  assert.deepEqual(r.items.map((it) => it.code).sort(), [...items.keys()].sort(), '計價項目的代碼')
  for (const it of r.items) assert.equal(it.amount, Number(items.get(it.code).F), `計價項目 ${it.code}`)

  assert.equal(r.cost, Number(want('成本')), '成本')
  assert.equal(r.mgmt_fee, Number(want('管理費')), '管理費')
  assert.equal(r.cost_plus_mgmt, Number(want('成本＋管理費')), '成本＋管理費')
  assert.equal(r.suggested_price, Number(want('建議報價（未稅）')), '建議報價')
  assert.equal(r.floor_price, Number(want('公司底價（未稅）')), '公司底價')
  assert.equal(r.price_with_tax, Number(want('含稅總價')), '含稅總價')
  // 毛利率不四捨五入（CALC-02）；Excel 只有 15 位有效數字，比到小數 12 位
  assert.equal(Number(r.margin).toFixed(12), Number(want('毛利率')).toFixed(12), '毛利率')

  const nego = negotiationOf({ budget: fieldValues.budget, floor: r.floor_price, suggested: r.suggested_price })
  assert.equal(nego.label, want('提示'), '議價提示')
  assert.equal(nego.amount, Number(want('差額／可議價空間')), '可議價空間')

  const level = levelOf({ price: r.suggested_price, costPlusMgmt: r.cost_plus_mgmt, floorPrice: r.floor_price, thresholds: THRESHOLDS })
  const wantGm = String(want('含稅總價達 200 萬')).includes('總經理')
  assert.equal(level.level, wantGm ? 'manager_gm' : 'manager', '核准層級')
})

test('第四個產業：報價單範圍照設定檔，金額只有未稅、稅額、含稅（QUOTE-01、QUOTE-02）', { skip }, async () => {
  const { content, fieldValues, scope, want } = load()
  const r = runCalc({ content, fieldValues })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  const q = buildCustomerQuote({
    quote: { price_net: r.suggested_price, tax: r.tax, gross: r.price_with_tax, quote_no: null, quote_date: null, valid_until: null },
    calc: { status: 'ok', items: r.items, inputs: { field_values: fieldValues, manual_items: [] } },
    config: { content },
    client: { name: '範例公司' },
    caseRow: { customer_name: '範例客戶', contact_name: null, contact_email: null },
    owner: { name: '範例業務', email: 'sales@example.com' },
  })
  assert.equal(q.ok, true, JSON.stringify(q.error))

  const rows = scope.filter((x) => x.row > 1)
  assert.deepEqual(q.data.scope_included, rows.filter((x) => x.cells.E === '包含').map((x) => x.cells.A), '範圍包含')
  assert.deepEqual(q.data.scope_excluded, rows.filter((x) => x.cells.E === '不包含').map((x) => x.cells.A), '範圍不包含')
  assert.equal(q.data.monthly, null, '不是月費制，不拆每月費用')

  const net = Number(want('建議報價（未稅）'))
  const gross = Number(want('含稅總價'))
  assert.deepEqual([q.data.price_net, q.data.tax, q.data.gross], [net, gross - net, gross], '三個金額')

  // docx 裡的數字只有三個金額、有效天數與稅率；不出現成本、毛利等內部資訊
  const { text } = docxText(new Uint8Array(await (await buildQuoteDocx(q.data)).arrayBuffer()))
  const allowed = [net, gross - net, gross].map((n) => n.toLocaleString('en-US')).concat(String(q.data.valid_days), '5')
  assert.deepEqual(numbersIn(text).filter((n) => !allowed.includes(n)), [], '不能有單項金額或內部數字')
  for (const word of ['成本', '管理費', '毛利', '底價', '議價', '核准']) assert.ok(!text.includes(word), `報價單不能出現「${word}」`)
  assert.ok(scanLines(q.data).length > 0)
})
