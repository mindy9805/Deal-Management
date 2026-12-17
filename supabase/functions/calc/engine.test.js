// 試算流程 runCalc（CALC-01～CALC-03、CALC-09、REQ-14；設計 AC-5～AC-7、INV-2）。執行：node --test
// 只用自製的設定與數字（不放素材裡的公司或案件），預期值在註解裡逐步手算。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { levelOf, priceAt, runCalc } from './engine.js'

// 自製設定：欄位、參數、衍生計算、計價項目的格式照 config-import 的 parseConfigBook 輸出
const CONFIG = Object.freeze({
  fields: [
    { code: 'qty', name: '數量', type: '數字', options: '', required: true },
    { code: 'vip', name: '加急', type: '是否', options: '', required: true },
    { code: 'grade', name: '等級', type: '選項', options: '普通／高級', required: true },
    { code: 'room', name: '場地', type: '選項', options: '大／小', required: false },
    { code: 'start', name: '開始日', type: '日期', options: '', required: true },
    { code: 'end', name: '結束日', type: '日期', options: '', required: true },
    { code: 'rush', name: '追加量', type: '數字', options: '', required: false },
    { code: 'memo', name: '備註', type: '文字', options: '', required: false },
  ],
  params: [
    { code: 'mgmt_rate', value: '0.1' },
    { code: 'target_margin', value: '0.3' },
    { code: 'min_margin', value: '0.15' },
    { code: 'unit', value: '333.5' },
  ],
  derived: [
    { row: 2, code: 'span', name: '天數', formula: 'days_between(start, end) + 1' },
    { row: 3, code: 'units', name: '單位數', formula: 'qty * 1.5' },
  ],
  items: [
    { row: 2, code: 'base', name: '基本費', category: '人力', formula: 'units * unit' },
    { row: 3, code: 'extra', name: '高級加價', category: '人力', formula: 'if(grade == "高級", base * 0.5, rush * 10)' },
    { row: 4, code: 'daily', name: '日費', category: '場地', formula: 'span * 100 + vip * 50' },
  ],
})
// room「中」不在選項內，但沒有任何公式引用 room → 不擋（REQ-14「被公式引用」）
const VALUES = Object.freeze({ qty: 3, vip: 1, grade: '高級', room: '中', start: '2026-10-14', end: '2026-10-16', rush: 2, memo: '自製' })

const config = (patch = {}) => ({ ...structuredClone(CONFIG), ...patch })
const values = (patch = {}) => {
  const v = { ...VALUES, ...patch }
  for (const k of Object.keys(v)) if (v[k] === undefined) delete v[k]
  return v
}
// 失敗時只有 ok 與 error，error 裡沒有任何算出來的金額（CALC-09、INV-2）
function assertFailedWithoutAmounts(r) {
  assert.equal(r.ok, false)
  assert.deepEqual(Object.keys(r).sort(), ['error', 'ok'])
  assert.deepEqual(Object.keys(r.error).sort(), ['code', 'missing_fields', 'problems', 'reason', 'row', 'sheet'])
  assert.doesNotMatch(JSON.stringify(r), /"(amount|cost|mgmt_fee|cost_plus_mgmt|suggested_price|floor_price|price_with_tax|tax|margin|margin_pct_1dp|value)"/)
}

test('照設定檔由上而下算出每個中間值與報價（CALC-01、CALC-02；試算說明 §2）', () => {
  const r = runCalc({ content: config(), fieldValues: values() })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  // span = (2026-10-16 − 2026-10-14) + 1 = 3；units = 3 × 1.5 = 4.5（衍生值不四捨五入，R-1）
  assert.deepEqual(r.derived.map((d) => [d.code, d.value]), [['span', '3'], ['units', '4.5']])
  // base = 4.5 × 333.5 = 1500.75 → 1501
  // extra = 1501 × 0.5 = 750.5 → 751（引用的是四捨五入後的 base；用 1500.75 會得 750.375 → 750，AC-7）
  // daily = 3 × 100 + 1 × 50 = 350
  assert.deepEqual(r.items.map((it) => [it.code, it.amount, it.manual]), [['base', 1501, false], ['extra', 751, false], ['daily', 350, false]])
  // 成本 2602；管理費 round(260.2) = 260；成本＋管理費 2862
  assert.equal(r.cost, 2602)
  assert.equal(r.mgmt_fee, 260)
  assert.equal(r.cost_plus_mgmt, 2862)
  // 建議報價 round(2862 / 0.7) = round(4088.571…) = 4089；底價 round(2862 / 0.85) = round(3367.058…) = 3367
  assert.equal(r.suggested_price, 4089)
  assert.equal(r.floor_price, 3367)
  // 含稅 round(4089 × 1.05) = round(4293.45) = 4293；稅額 204
  assert.equal(r.price_with_tax, 4293)
  assert.equal(r.tax, 204)
  // 毛利率 (4089 − 2862) / 4089 = 1227 / 4089 = 0.30007336…
  assert.equal(r.margin_pct_1dp, '30.0')
  assert.match(r.margin, /^0\.30007336/)
  assert.deepEqual(r.params, { mgmt_rate: '0.1', target_margin: '0.3', min_margin: '0.15' })
})

test('同一份資料每次結果完全一樣（NFR-01）', () => {
  assert.deepEqual(runCalc({ content: config(), fieldValues: values() }), runCalc({ content: config(), fieldValues: values() }))
})

test('數字欄位寫成文字也能算；是否型只收 1、0（試算說明 §4）', () => {
  const r = runCalc({ content: config(), fieldValues: values({ qty: ' 3 ', vip: '1' }) })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  assert.equal(r.suggested_price, 4089)
  const bad = runCalc({ content: config(), fieldValues: values({ vip: '是' }) })
  assertFailedWithoutAmounts(bad)
  assert.deepEqual(bad.error.missing_fields, ['vip'])
})

test('手動項目的金額計入成本（QUOTE-02）', () => {
  const r = runCalc({ content: config(), fieldValues: values(), manualItems: [{ key: 'm1', name: '加購', amount: 98 }] })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  assert.deepEqual(r.items.at(-1), { key: 'm1', code: null, name: '加購', category: '手動項目', formula: null, amount: 98, manual: true, author_person_id: null })
  // 成本 2700；管理費 270；2970；建議 round(4242.857…) = 4243；底價 round(3494.117…) = 3494
  assert.equal(r.cost, 2700)
  assert.equal(r.cost_plus_mgmt, 2970)
  assert.equal(r.suggested_price, 4243)
  assert.equal(r.floor_price, 3494)
  for (const amount of [-1, 1.5, '98', null]) {
    assertFailedWithoutAmounts(runCalc({ content: config(), fieldValues: values(), manualItems: [{ key: 'm1', name: '加購', amount }] }))
  }
})

test('缺公式引用的欄位 → 整案算不出來，列出缺的欄位，沒有任何金額（CALC-09、AC-6）', () => {
  const r = runCalc({ content: config(), fieldValues: values({ qty: undefined }) })
  assertFailedWithoutAmounts(r)
  assert.deepEqual(r.error.missing_fields, ['qty'])
  assert.match(r.error.reason, /欄位「數量」需求單沒有填/)
  // 空白也算沒填
  assert.deepEqual(runCalc({ content: config(), fieldValues: values({ qty: '  ' }) }).error.missing_fields, ['qty'])
  // 沒被引用的欄位沒填不影響（memo 是文字、沒有公式用到）
  assert.equal(runCalc({ content: config(), fieldValues: values({ memo: undefined }) }).ok, true)

  const invalidNumber = runCalc({ content: config(), fieldValues: values({ qty: 1e-7, rush: undefined }) })
  assertFailedWithoutAmounts(invalidNumber)
  assert.deepEqual(invalidNumber.error.missing_fields, ['qty', 'rush'])
  assert.equal(invalidNumber.error.sheet, '需求欄位')
})

test('需求單只讀自身欄位，缺欄不能由物件原型補上（CALC-09）', () => {
  const c = config()
  c.fields.push({ code: 'constructor', name: '自訂欄', type: '文字' })
  c.items[0].formula = 'if(constructor == "小", 100, 200)'
  const r = runCalc({ content: c, fieldValues: values() })
  assertFailedWithoutAmounts(r)
  assert.deepEqual(r.error.missing_fields, ['constructor'])
  assert.equal(runCalc({ content: c, fieldValues: values({ constructor: '小' }) }).ok, true)
})

test('if 沒走到的那一邊引用的欄位也要有值（設計 R-6 的假設）', () => {
  const r = runCalc({ content: config(), fieldValues: values({ rush: undefined }) })
  assertFailedWithoutAmounts(r)
  assert.deepEqual(r.error.missing_fields, ['rush'])
})

test('被引用的選項型填了選項外的值 → 算不出來「選項外，待業務歸類」；沒被引用的不擋（REQ-14、AC-6）', () => {
  const r = runCalc({ content: config(), fieldValues: values({ grade: '特級' }) })
  assertFailedWithoutAmounts(r)
  assert.match(r.error.reason, /選項外，待業務歸類/)
  assert.equal(r.error.code, 'grade')
  assert.deepEqual(r.error.missing_fields, [])
  // 選項的分隔寫成半形斜線也認得
  const slash = config()
  slash.fields.find((f) => f.code === 'grade').options = '普通/高級'
  assert.equal(runCalc({ content: slash, fieldValues: values() }).ok, true)
})

test('日期格式不對 → 算不出來（試算說明 §4）', () => {
  const r = runCalc({ content: config(), fieldValues: values({ start: '2026/10/14' }) })
  assertFailedWithoutAmounts(r)
  assert.deepEqual(r.error.missing_fields, ['start'])
  assert.match(r.error.reason, /YYYY-MM-DD/)
})

test('衍生計算引用下面才定義的代碼 → 算不出來，指出分頁與列號（試算說明 §2、AC-7）', () => {
  const c = config()
  c.derived[0].formula = 'units + 1'
  const r = runCalc({ content: c, fieldValues: values() })
  assertFailedWithoutAmounts(r)
  assert.equal(r.error.sheet, '衍生計算')
  assert.equal(r.error.row, 2)
  assert.match(r.error.reason, /還沒定義的代碼「units」/)
})

test('計價項目引用下面的項目或不存在的代碼 → 算不出來（CALC-09）', () => {
  const forward = config()
  forward.items[0].formula = 'daily + 1'
  const a = runCalc({ content: forward, fieldValues: values() })
  assertFailedWithoutAmounts(a)
  assert.deepEqual([a.error.sheet, a.error.row, a.error.code], ['計價項目', 2, 'base'])

  const unknown = config()
  unknown.items[2].formula = 'span * no_such_code'
  const b = runCalc({ content: unknown, fieldValues: values() })
  assertFailedWithoutAmounts(b)
  assert.deepEqual([b.error.sheet, b.error.row], ['計價項目', 4])

  const syntax = config()
  syntax.items[1].formula = 'base * (0.5'
  assertFailedWithoutAmounts(runCalc({ content: syntax, fieldValues: values() }))
})

test('公式算出文字、或混用文字與數字 → 算不出來（試算說明 §4）', () => {
  const text = config()
  text.items[0].formula = 'grade'
  const a = runCalc({ content: text, fieldValues: values() })
  assertFailedWithoutAmounts(a)
  assert.equal(a.error.code, 'base')

  const mixed = config()
  mixed.items[0].formula = 'grade + 1'
  assertFailedWithoutAmounts(runCalc({ content: mixed, fieldValues: values() }))
})

test('除以 0 → 算不出來，不給部分結果（CALC-09）', () => {
  const c = config()
  c.items[2].formula = 'span / (vip - 1)'
  const r = runCalc({ content: c, fieldValues: values() })
  assertFailedWithoutAmounts(r)
  assert.deepEqual([r.error.sheet, r.error.row], ['計價項目', 4])
})

test('試算參數缺必要代碼、不是數字、或毛利率參數達 1 → 算不出來（CALC-02）', () => {
  for (const code of ['mgmt_rate', 'target_margin', 'min_margin']) {
    const c = config()
    c.params = c.params.filter((p) => p.code !== code)
    const r = runCalc({ content: c, fieldValues: values() })
    assertFailedWithoutAmounts(r)
    assert.equal(r.error.code, code)
  }
  const notNumber = config()
  notNumber.params[3].value = '三百'
  assertFailedWithoutAmounts(runCalc({ content: notNumber, fieldValues: values() }))

  const badMargins = config()
  Object.assign(badMargins.params[1], { row: 3, value: '1' })
  Object.assign(badMargins.params[2], { row: 4, value: '1.15' })
  const r = runCalc({ content: badMargins, fieldValues: values() })
  assertFailedWithoutAmounts(r)
  assert.deepEqual([r.error.sheet, r.error.row, r.error.code], ['試算參數', 3, 'target_margin'])
  assert.deepEqual(r.error.problems.map(({ code, row }) => [code, row]), [['target_margin', 3], ['min_margin', 4]])
})

test('試算參數範圍不合理 → 算不出來，指出參數與列號（CALC-02、CALC-09；Q-070-1 選 A）', () => {
  const withParams = (patch) => {
    const c = config()
    c.params = c.params.map((p, i) => ({ ...p, row: i + 2, value: patch[p.code] ?? p.value }))
    return c
  }
  // 管理費率、目標毛利率、最低毛利率小於 0
  for (const [code, row] of [['mgmt_rate', 2], ['target_margin', 3], ['min_margin', 4]]) {
    const r = runCalc({ content: withParams({ [code]: '-0.1' }), fieldValues: values() })
    assertFailedWithoutAmounts(r)
    assert.deepEqual([r.error.sheet, r.error.row, r.error.code], ['試算參數', row, code])
    assert.match(r.error.reason, new RegExp(code))
  }
  // 最低毛利率大於目標毛利率 → 底價會高過建議報價
  const r = runCalc({ content: withParams({ min_margin: '0.4' }), fieldValues: values() })
  assertFailedWithoutAmounts(r)
  assert.deepEqual([r.error.sheet, r.error.row, r.error.code], ['試算參數', 4, 'min_margin'])
  assert.match(r.error.reason, /target_margin/)
  // 邊界：0、最低＝目標都可以算；管理費率不設上限（PRD 沒寫，真設定檔是 0.12 一類的值）
  assert.equal(runCalc({ content: withParams({ mgmt_rate: '0', min_margin: '0' }), fieldValues: values() }).ok, true)
  const same = runCalc({ content: withParams({ min_margin: '0.3' }), fieldValues: values() })
  assert.equal(same.ok, true)
  assert.equal(same.floor_price, same.suggested_price)
})

test('單一計價項目超出可精確表示的金額，仍指出分頁與列號（CALC-03、CALC-09）', () => {
  const c = config()
  c.items[0].formula = '9007199254740992'
  const r = runCalc({ content: c, fieldValues: values() })
  assertFailedWithoutAmounts(r)
  assert.deepEqual([r.error.sheet, r.error.row, r.error.code], ['計價項目', 2, 'base'])
})

test('設定檔沒有計價項目 → 算不出來', () => {
  assertFailedWithoutAmounts(runCalc({ content: config({ items: [] }), fieldValues: values() }))
  assertFailedWithoutAmounts(runCalc({ content: null, fieldValues: values() }))
})

test('改價後的含稅與毛利率：含稅 0.5 進位，毛利率用分數精確算（CALC-02、CALC-03）', () => {
  // 4090 × 1.05 = 4294.5 → 4295（用浮點數乘可能變成 4294.4999…）
  assert.deepEqual(priceAt({ price: 4090, costPlusMgmt: 2862 }), {
    price_net: 4090,
    gross: 4295,
    tax: 205,
    margin: '0.30024449877750611246',
    margin_pct_1dp: '30.0',
    margin_pct_2dp: '30.02',
    below_floor: null,
  })
  // 報價低於成本 → 負毛利；(2000 − 2862) / 2000 = −0.431 → −43.1
  assert.equal(priceAt({ price: 2000, costPlusMgmt: 2862 }).margin_pct_1dp, '-43.1')
  assert.throws(() => priceAt({ price: 0, costPlusMgmt: 2862 }))
  assert.throws(() => priceAt({ price: 100.5, costPlusMgmt: 2862 }))
})

// ── 核准層級 levelOf（APV-02～APV-04；設計 R-11、AC-11、INV-4）──
// 門檻照 approval_thresholds 的預設值（APV-02：毛利率 15%、含稅 2,000,000）；毛利率一律用分數比，不用四捨五入後的值。
const DEFAULT_THRESHOLDS = Object.freeze({ margin_min: '0.15', gross_limit: 2000000 })
const level = (args) => levelOf({ thresholds: DEFAULT_THRESHOLDS, ...args })

test('含稅恰好 2,000,000 要加總經理；1,999,999 且毛利率夠只需主管（APV-02、APV-03）', () => {
  // 1,904,762 × 1.05 = 2,000,000.1 → 2,000,000；毛利率 904,762 ÷ 1,904,762 ≈ 47.5%
  const at = level({ price: 1904762, costPlusMgmt: 1000000 })
  assert.equal(at.level, 'manager_gm')
  assert.equal(at.label, '業務主管＋總經理')
  assert.deepEqual(at.reasons, ['毛利率 47.50% 不低於門檻 15%；含稅 2,000,000 達 2,000,000 → 業務主管＋總經理'])
  assert.deepEqual(at.thresholds, { margin_min: '0.15', gross_limit: 2000000 })
  // 1,904,761 × 1.05 = 1,999,999.05 → 1,999,999
  const below = level({ price: 1904761, costPlusMgmt: 1000000 })
  assert.equal(below.level, 'manager')
  assert.equal(below.label, '只需業務主管')
  assert.deepEqual(below.reasons, ['毛利率 47.50% 不低於門檻 15%；含稅 1,999,999 未達 2,000,000 → 只需業務主管'])
})

test('毛利率 14.96% 要加總經理；剛好 15% 只需主管（APV-02）', () => {
  // (10,000 − 8,504) ÷ 10,000 = 0.1496
  const low = level({ price: 10000, costPlusMgmt: 8504 })
  assert.equal(low.level, 'manager_gm')
  assert.deepEqual(low.reasons, ['毛利率 14.96% 低於門檻 15%；含稅 10,500 未達 2,000,000 → 業務主管＋總經理'])
  // (100,000 − 85,000) ÷ 100,000 = 0.15，不是「低於」
  assert.equal(level({ price: 100000, costPlusMgmt: 85000 }).level, 'manager')
})

test('以底價報價、實際毛利率 14.99…%：四捨五入後看起來是 15.00%，仍要加總經理（APV-02）', () => {
  // 底價 = round(85,001 ÷ 0.85) = round(100,001.176…) = 100,001；毛利率 15,000 ÷ 100,001 = 0.149998…
  const floor = 100001
  assert.equal(priceAt({ price: floor, costPlusMgmt: 85001 }).margin_pct_2dp, '15.00')
  const at = level({ price: floor, costPlusMgmt: 85001, floorPrice: floor })
  assert.equal(at.level, 'manager_gm')
  // 顯示文字不能寫成「15.00% 低於門檻 15%」：改寫未四捨五入的前幾位
  assert.deepEqual(at.reasons, ['毛利率 14.9998…%（未四捨五入）低於門檻 15%；含稅 105,001 未達 2,000,000 → 業務主管＋總經理'])
})

test('低於公司底價但毛利率不低於門檻，只需主管，並註明兩者不同（APV-04）', () => {
  // (230,000 − 190,000) ÷ 230,000 ≈ 17.39%；底價 250,000
  const at = level({ price: 230000, costPlusMgmt: 190000, floorPrice: 250000 })
  assert.equal(at.level, 'manager')
  assert.deepEqual(at.reasons, [
    '毛利率 17.39% 不低於門檻 15%；含稅 241,500 未達 2,000,000 → 只需業務主管',
    '低於公司底價不等於低於毛利率門檻',
  ])
})

test('兩個條件都達到；門檻照設定值，不寫死（APV-02、PRD 0.2）', () => {
  // (2,000,000 − 1,800,000) ÷ 2,000,000 = 10%；含稅 2,100,000
  assert.deepEqual(level({ price: 2000000, costPlusMgmt: 1800000 }).reasons,
    ['毛利率 10.00% 低於門檻 15%；含稅 2,100,000 達 2,000,000 → 業務主管＋總經理'])
  // 總經理在 W10 改成 20%、500,000：15% 的案子就要加總經理
  const custom = levelOf({ price: 1000, costPlusMgmt: 850, thresholds: { margin_min: '0.2', gross_limit: 500000 } })
  assert.equal(custom.level, 'manager_gm')
  assert.deepEqual(custom.thresholds, { margin_min: '0.2', gross_limit: 500000 })
  assert.deepEqual(custom.reasons, ['毛利率 15.00% 低於門檻 20%；含稅 1,050 未達 500,000 → 業務主管＋總經理'])
})

test('門檻缺少或格式不對就不判定，不用預設值代替（APV-02）', () => {
  assert.throws(() => levelOf({ price: 1000, costPlusMgmt: 850 }))
  assert.throws(() => levelOf({ price: 1000, costPlusMgmt: 850, thresholds: { margin_min: 'abc', gross_limit: 2000000 } }))
  assert.throws(() => levelOf({ price: 1000, costPlusMgmt: 850, thresholds: { margin_min: '0.15', gross_limit: 0 } }))
  assert.throws(() => levelOf({ price: 1000, costPlusMgmt: 850, thresholds: { margin_min: '1.2', gross_limit: 2000000 } }))
  assert.throws(() => levelOf({ price: 0, costPlusMgmt: 850, thresholds: DEFAULT_THRESHOLDS }))
  // 資料庫存的毛利率截到 20 位小數；門檻超過 20 位小數時兩邊可能判得不一樣，所以不接受
  assert.throws(() => levelOf({ price: 1000, costPlusMgmt: 850, thresholds: { margin_min: '0.150000000000000000001', gross_limit: 2000000 } }))
  assert.equal(levelOf({ price: 1000, costPlusMgmt: 850, thresholds: { margin_min: '0.15000000000000000001', gross_limit: 2000000 } }).level, 'manager_gm')
})
