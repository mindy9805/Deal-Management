// 客戶版報價資料（doc.js）的檢查。執行：node --test
// 規則：QUOTE-01（白名單、不列單項金額）、QUOTE-02（範圍清單）、APV-03（月費拆分）、APV-08（只讀鎖定的資料）、
//       QUOTE-03（有效天數）、CORE-01、CORE-03、NFR-01
// 設計：A-098 R-1～R-4、AC-1、AC-2、AC-7、AC-10、INV-2、INV-3
// 只用自製的小設定檔與中性名稱；算例 A 與素材案件在 examples.test.js、private-cases.test.js。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runCalc } from '../calc/engine.js'
import { buildCustomerQuote, monthlyOf, quoteMailOf, scanLines, scopeOf } from './doc.js'

const PARAMS = [
  { row: 2, code: 'mgmt_rate', value: '0.1' },
  { row: 3, code: 'target_margin', value: '0.2' },
  { row: 4, code: 'min_margin', value: '0.1' },
  { row: 5, code: 'seat_monthly', value: '2500' },
  { row: 6, code: 'setup_cost', value: '10000' },
]
const FIELDS = [
  { row: 2, code: 'seats', name: '座席數', type: '數字' },
  { row: 3, code: 'contract_months', name: '合約月數', type: '數字' },
  { row: 4, code: 'outbound', name: '外撥', type: '是否' },
  { row: 5, code: 'region', name: '地區', type: '文字' },
]
const SCOPE = [
  { row: 3, item: '座席與建置', condition: '1', when_true: '包含', when_false: '' },
  { row: 4, item: '外撥服務', condition: 'outbound == 1', when_true: '包含', when_false: '不包含' },
  { row: 5, item: '通話費', condition: '1', when_true: '不包含', when_false: '' },
  { row: 6, item: '加值報表', condition: 'seats > 5', when_true: '包含', when_false: '' },
]
const REMINDERS = [{ row: 3, code: 'quote_valid_days', name: '報價有效期', value: '30', unit: '天' }]

// 月費制：座席的金額公式乘了合約月數（APV-03「計價項目……含 contract_months」）
const MONTHLY = {
  fields: FIELDS, params: PARAMS, derived: [], scope: SCOPE, reminders: REMINDERS,
  items: [
    { row: 2, code: 'setup', name: '建置', category: '前置', formula: 'setup_cost' },
    { row: 3, code: 'seat', name: '座席', category: '設備材料', formula: 'seats * seat_monthly * contract_months' },
    { row: 4, code: 'extra', name: '外撥加購', category: '人力', formula: 'outbound * 1000' },
  ],
}
// 一般：沒有任何計價項目引用合約月數
const PLAIN = { ...MONTHLY, items: MONTHLY.items.map((it) => (it.code === 'seat' ? { ...it, formula: 'seats * seat_monthly' } : it)) }

const VALUES = { seats: 1, contract_months: 12, outbound: 0 }

function calcOf(content, fieldValues = VALUES, manualItems = []) {
  const r = runCalc({ content, fieldValues, manualItems })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  return { status: 'ok', items: r.items, cost: r.cost, floor_price: r.floor_price, inputs: { field_values: fieldValues, manual_items: manualItems } }
}

function input({ content = PLAIN, calc = calcOf(content), quote = {}, ...rest } = {}) {
  return {
    quote: {
      id: 'q1', version_no: 1, status: 'approved', price_net: 123400, tax: 6170, gross: 129570,
      quote_no: null, quote_date: null, valid_until: null, ...quote,
    },
    calc,
    config: { id: 'cfg1', content },
    requirement: null,
    client: { name: '範例公司' },
    caseRow: { customer_name: '範例客戶股份有限公司', contact_name: '範例窗口', contact_email: 'contact@example.com' },
    owner: { name: '範例業務', email: 'sales@example.com' },
    lockedAt: '2026-10-14T10:00:00+08:00',
    ...rest,
  }
}

const KEYS = ['company', 'quote_no', 'quote_date', 'valid_until', 'valid_days', 'customer', 'owner', 'items', 'monthly',
  'price_net', 'tax_label', 'tax', 'gross', 'scope_included', 'scope_excluded', 'note', 'locked_at']

test('客戶版報價資料只有白名單欄位，金額只讀這一版存好的值（QUOTE-01、R-1、R-2、INV-2）', () => {
  const calc = calcOf(PLAIN)
  const r = buildCustomerQuote(input({ calc }))
  assert.equal(r.ok, true, JSON.stringify(r.error))
  assert.deepEqual(Object.keys(r.data).sort(), [...KEYS].sort())
  assert.deepEqual(r.data, {
    company: { name: '範例公司', address: null, phone: null },
    quote_no: null, quote_date: null, valid_until: null, valid_days: 30,
    customer: { name: '範例客戶股份有限公司', contact_name: '範例窗口', contact_email: 'contact@example.com' },
    owner: { name: '範例業務', email: 'sales@example.com' },
    // 金額是 0 的項目（不要外撥）不列；只列名稱，數量與說明留白（A-1、Q-098-4）
    items: [{ name: '建置', detail: null }, { name: '座席', detail: null }],
    monthly: null,
    price_net: 123400, tax_label: '營業稅 5%', tax: 6170, gross: 129570,
    scope_included: ['座席與建置'], scope_excluded: ['外撥服務', '通話費'],
    note: null,
    locked_at: '2026-10-14T10:00:00+08:00',
  })
  // 成本、底價、單項金額一個都不能出現（QUOTE-01）
  const text = JSON.stringify(r.data)
  for (const internal of [calc.cost, calc.floor_price, ...calc.items.map((it) => it.amount).filter((a) => a > 0)]) {
    assert.ok(!text.includes(String(internal)), `不能出現內部金額 ${internal}`)
  }
})

test('寄出後帶入的單號、報價日、有效期限照這一版存的值（QUOTE-03、QUOTE-05）', () => {
  const r = buildCustomerQuote(input({ quote: { quote_no: 'Q-ABC-261014-01-R1', quote_date: '2026-10-14', valid_until: '2026-11-13' } }))
  assert.equal(r.ok, true)
  assert.equal(r.data.quote_no, 'Q-ABC-261014-01-R1')
  assert.equal(r.data.quote_date, '2026-10-14')
  assert.equal(r.data.valid_until, '2026-11-13')
})

test('範圍清單：條件成立照「條件成立時」，不成立照「條件不成立時」，空白不列，照設定檔順序（QUOTE-02、R-3、AC-7）', () => {
  const off = scopeOf({ content: PLAIN, fieldValues: VALUES })
  assert.deepEqual(off, { ok: true, included: ['座席與建置'], excluded: ['外撥服務', '通話費'] })
  const on = scopeOf({ content: PLAIN, fieldValues: { ...VALUES, outbound: 1, seats: 6 } })
  assert.deepEqual(on, { ok: true, included: ['座席與建置', '外撥服務', '加值報表'], excluded: ['通話費'] })
})

test('範圍清單：手動項目列進包含，和設定檔同名的不重複列；原本列在不包含的改列包含（QUOTE-02、Q-098-5、AC-7）', () => {
  const manual = [
    { key: 'm1', name: '燈條', amount: 0 },
    { key: 'm2', name: '座席與建置', amount: 300 },
    { key: 'm3', name: '外撥服務', amount: 200 },
  ]
  const calc = calcOf(PLAIN, VALUES, manual)
  const r = buildCustomerQuote(input({ calc }))
  assert.equal(r.ok, true, JSON.stringify(r.error))
  assert.deepEqual(r.data.scope_included, ['座席與建置', '燈條', '外撥服務'])
  assert.deepEqual(r.data.scope_excluded, ['通話費'])
  // 手動項目不論金額都列在項目明細（業務特別加的）
  assert.deepEqual(r.data.items.map((it) => it.name), ['建置', '座席', '燈條', '座席與建置', '外撥服務'])
})

test('範圍條件用到的選填欄位沒填：當作條件不成立，照「條件不成立時」列（QUOTE-02；組內決定 Q-103-1）', () => {
  const optional = { row: 6, code: 'report', name: '需要結案報告', type: '是否', required: false }
  const content = {
    ...PLAIN,
    fields: [...FIELDS, optional],
    scope: [...SCOPE, { row: 7, item: '結案報告', condition: 'report == 1', when_true: '包含', when_false: '不包含' }],
  }
  assert.deepEqual(scopeOf({ content, fieldValues: VALUES }), { ok: true, included: ['座席與建置'], excluded: ['外撥服務', '通話費', '結案報告'] })
  assert.deepEqual(scopeOf({ content, fieldValues: { ...VALUES, report: 1 } }).included, ['座席與建置', '結案報告'])
  // 必填欄位沒填仍然擋下（下一個測試）
})

test('範圍條件算不出來時，整份報價資料回錯誤，指出是哪一列（R-3）', () => {
  const content = { ...PLAIN, scope: [...SCOPE, { row: 7, item: '北區加派', condition: 'region == "北"', when_true: '包含', when_false: '' }] }
  const missing = scopeOf({ content, fieldValues: VALUES })
  assert.equal(missing.ok, false)
  assert.match(missing.error.reason, /地區|region/)

  const notYesNo = { ...PLAIN, scope: [{ row: 9, item: '文字條件', condition: '"是"', when_true: '包含', when_false: '' }] }
  const bad = scopeOf({ content: notYesNo, fieldValues: VALUES })
  assert.equal(bad.ok, false)
  assert.equal(bad.error.sheet, '範圍項目')
  assert.equal(bad.error.row, 9)

  const r = buildCustomerQuote(input({ content, calc: calcOf(content) }))
  assert.equal(r.ok, false)
  assert.equal(r.data, undefined, '有錯就不給任何報價資料')
})

test('月費拆分：月費＝未稅 × 月費類成本 ÷ 總成本 ÷ 月數，四捨五入（0.5 進位），尾差放前置費（APV-03、R-4、AC-2）', () => {
  const calc = calcOf(MONTHLY)
  // 月費類 30,000、前置類 10,000、12 個月：40,008 × 3/4 ÷ 12 = 2,500.5 → 2,501；前置費 40,008 − 2,501 × 12 = 9,996
  assert.deepEqual(monthlyOf({ content: MONTHLY, items: calc.items, fieldValues: VALUES, priceNet: 40008 }), {
    ok: true, monthly: { monthly_fee: 2501, months: 12, setup_fee: 9996 },
  })
  const r = buildCustomerQuote(input({ content: MONTHLY, calc, quote: { price_net: 40008, tax: 2000, gross: 42008 } }))
  assert.equal(r.ok, true, JSON.stringify(r.error))
  assert.deepEqual(r.data.monthly, { monthly_fee: 2501, months: 12, setup_fee: 9996 })
  assert.equal(r.data.price_net, 40008, '整約未稅照這一版存的值')
})

test('月費拆分：手動項目算月費類（APV-03「其餘算月費」）', () => {
  const calc = calcOf(MONTHLY, VALUES, [{ key: 'm1', name: '加班支援', amount: 8000 }])
  // 月費類 38,000、前置類 10,000：48,000 × 38/48 ÷ 12 = 3,166.67 → 3,167；前置費 48,000 − 38,004 = 9,996
  const r = monthlyOf({ content: MONTHLY, items: calc.items, fieldValues: VALUES, priceNet: 48000 })
  assert.deepEqual(r.monthly, { monthly_fee: 3167, months: 12, setup_fee: 9996 })
})

test('月費拆分：任何價格、成本與月數，月費 × 月數＋前置費都等於整約未稅，月費是正確的四捨五入（APV-03、AC-2）', () => {
  // 獨立的算法：整數算 round(P × Cm ÷ (T × n))，0.5 進位 ＝ floor((2·P·Cm + T·n) ÷ (2·T·n))
  let seed = 7
  const rand = (max) => { seed = (seed * 48271) % 2147483647; return 1 + (seed % max) }
  for (let i = 0; i < 300; i++) {
    const cm = rand(5_000_000)
    const cs = 1000 + rand(900_000) // 前置類夠大，前置費不會因為月費進位變成負的（負的另外測）
    const n = rand(36)
    const price = Math.max(n * 2, Math.round((cm + cs) * (1 + rand(60) / 100)))
    const items = [{ category: '前置', amount: cs, manual: false }, { category: '人力', amount: cm, manual: false }]
    const r = monthlyOf({ content: MONTHLY, items, fieldValues: { contract_months: n }, priceNet: price })
    const P = BigInt(price); const Cm = BigInt(cm); const T = BigInt(cm + cs); const N = BigInt(n)
    const expected = Number((2n * P * Cm + T * N) / (2n * T * N))
    assert.equal(r.ok, true, `P=${price} Cm=${cm} Cs=${cs} n=${n}`)
    assert.equal(r.monthly.monthly_fee, expected, `P=${price} Cm=${cm} Cs=${cs} n=${n}`)
    assert.equal(r.monthly.monthly_fee * n + r.monthly.setup_fee, price)
  }
})

test('月費拆分：月數不是正整數、沒有成本、前置費算出來小於 0，都擋下不產生報價單（R-4）', () => {
  const calc = calcOf(MONTHLY)
  for (const months of [0, -1, 1.5, '十二', null]) {
    const r = monthlyOf({ content: MONTHLY, items: calc.items, fieldValues: { ...VALUES, contract_months: months }, priceNet: 40008 })
    assert.equal(r.ok, false, `月數 ${months} 要擋下`)
  }
  const none = monthlyOf({ content: MONTHLY, items: [{ category: '前置', amount: 0 }, { category: '人力', amount: 0 }], fieldValues: VALUES, priceNet: 100 })
  assert.equal(none.ok, false)
  // 沒有前置類成本、月費進位後超過整約未稅：40,007 ÷ 12 = 3,333.9 → 3,334，3,334 × 12 = 40,008 > 40,007
  const negative = monthlyOf({ content: MONTHLY, items: [{ category: '設備材料', amount: 30000 }], fieldValues: VALUES, priceNet: 40007 })
  assert.equal(negative.ok, false)
})

test('不是月費制的設定，不拆月費（R-4，只看設定檔內容、不看產業名稱，CORE-01）', () => {
  const calc = calcOf(PLAIN)
  assert.deepEqual(monthlyOf({ content: PLAIN, items: calc.items, fieldValues: VALUES, priceNet: 40008 }), { ok: true, monthly: null })
})

test('有效天數讀這一版設定的 quote_valid_days；沒有或不是正整數就擋下（QUOTE-03、APV-08）', () => {
  for (const value of [undefined, '0', '7.5', '']) {
    const reminders = value === undefined ? [] : [{ code: 'quote_valid_days', value }]
    const content = { ...PLAIN, reminders }
    const r = buildCustomerQuote(input({ content, calc: calcOf(content) }))
    assert.equal(r.ok, false, `有效天數 ${value} 要擋下`)
  }
})

test('金額不是整數元、或這一版沒有金額，就擋下（CORE-03）', () => {
  for (const quote of [{ price_net: null }, { tax: 1.5 }, { gross: '129570' }]) {
    assert.equal(buildCustomerQuote(input({ quote })).ok, false, JSON.stringify(quote))
  }
})

test('匯入案件改價沒有試算結果：沒有項目明細，範圍照已確認的需求單算（R-3、CALC-07）', () => {
  const r = buildCustomerQuote(input({ calc: null, requirement: { field_values: { ...VALUES, outbound: 1 } } }))
  assert.equal(r.ok, true, JSON.stringify(r.error))
  assert.deepEqual(r.data.items, [])
  assert.deepEqual(r.data.scope_included, ['座席與建置', '外撥服務'])
  // 月費制沒有試算結果就拆不了，擋下
  const monthly = buildCustomerQuote(input({ content: MONTHLY, calc: null, requirement: { field_values: VALUES } }))
  assert.equal(monthly.ok, false)
})

test('匯入案件改價沒有試算結果：範圍條件只要它用到的欄位有值，計價項目用到的欄位沒填不影響（R-3；A-103 審查）', () => {
  const content = { ...PLAIN, scope: SCOPE.filter((s) => !s.condition.includes('seats')) }
  // 座席數只有計價項目用到，需求單沒填也能產生報價單
  const r = buildCustomerQuote(input({ content, calc: null, requirement: { field_values: { outbound: 1 } } }))
  assert.equal(r.ok, true, JSON.stringify(r.error))
  assert.deepEqual([r.data.scope_included, r.data.scope_excluded], [['座席與建置', '外撥服務'], ['通話費']])
  // 沒有需求單：只有固定成立的條件可以算；用到必填欄位的條件仍然擋下，說明缺哪個欄位
  const constant = buildCustomerQuote(input({ content: { ...content, scope: SCOPE.filter((s) => s.condition === '1') }, calc: null }))
  assert.equal(constant.ok, true, JSON.stringify(constant.error))
  const missing = buildCustomerQuote(input({ content, calc: null }))
  assert.equal(missing.ok, false)
  assert.match(missing.error.reason, /外撥/)
  assert.doesNotMatch(missing.error.reason, /座席數/)
})

test('同一版報價產生兩次，資料完全一樣（NFR-01、AC-10、INV-3）', () => {
  const args = input({ content: MONTHLY, calc: calcOf(MONTHLY), quote: { price_net: 40008, tax: 2000, gross: 42008 } })
  assert.deepEqual(buildCustomerQuote(args), buildCustomerQuote(structuredClone(args)))
})

// ── 6-c：寄前掃描的文字與報價信內容（設計 R-6、R-9；A-104）──

test('掃描文字：報價單每一欄一行，標出是哪一欄；沒有值的欄位不列（QUOTE-01、R-6、AC-6）', () => {
  const r = buildCustomerQuote(input({
    content: MONTHLY, calc: calcOf(MONTHLY), quote: { price_net: 40008, tax: 2000, gross: 42008, quote_no: 'Q-ABC-261014-01', quote_date: '2026-10-14', valid_until: '2026-11-13' },
  }))
  assert.equal(r.ok, true, JSON.stringify(r.error))
  const lines = scanLines(r.data)
  const text = (label) => lines.find((l) => l.label === label)?.text
  assert.equal(text('公司名稱'), '範例公司')
  assert.equal(text('報價單號'), 'Q-ABC-261014-01')
  assert.equal(text('客戶'), '範例客戶股份有限公司')
  assert.equal(text('項目明細第 1 項'), '建置')
  assert.equal(text('每月費用'), String(r.data.monthly.monthly_fee))
  assert.equal(text('前置費'), String(r.data.monthly.setup_fee))
  assert.equal(text('未稅'), '40008')
  assert.equal(text('含稅總價'), '42008')
  assert.equal(text('範圍包含第 1 項'), '座席與建置')
  assert.ok(lines.some((l) => l.label.startsWith('範圍不包含')))
  assert.ok(!lines.some((l) => l.label === '備註'), '沒有備註就不列')
  assert.ok(lines.every((l) => typeof l.text === 'string' && l.text !== '' && !/[\r\n]/.test(l.text)), '每一行都是一行文字')
})

test('掃描文字：項目名稱有內部用詞時，原樣列出讓掃描擋下，不幫忙改掉（QUOTE-01、AC-6）', () => {
  const calc = calcOf(PLAIN, VALUES, [{ name: '人力成本', amount: 500 }])
  const r = buildCustomerQuote(input({ calc }))
  assert.equal(r.ok, true, JSON.stringify(r.error))
  assert.ok(scanLines(r.data).some((l) => l.text === '人力成本'))
})

test('報價信：主旨是「報價單 單號」，內文有有效期限與負責業務，不放任何金額（R-9、QUOTE-01）', () => {
  const r = buildCustomerQuote(input({ quote: { quote_no: 'Q-ABC-261014-01', quote_date: '2026-10-14', valid_until: '2026-11-13' } }))
  const mail = quoteMailOf(r.data)
  assert.equal(mail.subject, '報價單 Q-ABC-261014-01')
  assert.match(mail.text, /範例窗口/)
  assert.match(mail.text, /2026-11-13/)
  assert.match(mail.text, /範例業務/)
  assert.match(mail.text, /sales@example\.com/)
  for (const n of ['123400', '123,400', '6170', '6,170', '129570', '129,570']) assert.ok(!mail.text.includes(n), `內文不能有金額 ${n}`)
  assert.doesNotMatch(mail.subject, /[\r\n]/)
})

test('報價信：還沒寄出（沒有單號與有效期限）時，用「寄出時帶入」代替，讓預覽也能掃描（R-6、APV-08）', () => {
  const r = buildCustomerQuote(input())
  const mail = quoteMailOf(r.data)
  assert.equal(mail.subject, '報價單（寄出時帶入單號）')
  assert.match(mail.text, /寄出時帶入/)
})

// 步驟 3 存的需求單欄位是 { raw, value, … }；範圍清單與月費拆分要讀 value（QUOTE-02、APV-03、REQ-01）
const boxedValue = (value) => ({ raw: value === null ? null : String(value), basis: value === null ? null : 'material', value, approx: false, sources: [] })
const BOXED = Object.fromEntries(Object.entries(VALUES).map(([code, value]) => [code, boxedValue(value)]))

test('範圍清單與月費拆分：需求單欄位是 { value, raw… } 時結果和純值相同（QUOTE-02、APV-03、REQ-01）', () => {
  assert.deepEqual(scopeOf({ content: PLAIN, fieldValues: BOXED }), scopeOf({ content: PLAIN, fieldValues: VALUES }))
  const calc = calcOf(MONTHLY)
  assert.deepEqual(monthlyOf({ content: MONTHLY, items: calc.items, fieldValues: BOXED, priceNet: 40008 }), monthlyOf({ content: MONTHLY, items: calc.items, fieldValues: VALUES, priceNet: 40008 }))
})

test('範圍清單：選填欄位的包裝裡 value 是空的，也算沒填（QUOTE-02；組內決定 Q-103-1）', () => {
  const optional = { row: 6, code: 'report', name: '需要結案報告', type: '是否', required: false }
  const content = {
    ...PLAIN,
    fields: [...FIELDS, optional],
    scope: [...SCOPE, { row: 7, item: '結案報告', condition: 'report == 1', when_true: '包含', when_false: '不包含' }],
  }
  assert.deepEqual(scopeOf({ content, fieldValues: { ...BOXED, report: boxedValue(null) } }), { ok: true, included: ['座席與建置'], excluded: ['外撥服務', '通話費', '結案報告'] })
  assert.deepEqual(scopeOf({ content, fieldValues: { ...BOXED, report: boxedValue(1) } }).included, ['座席與建置', '結案報告'])
})
