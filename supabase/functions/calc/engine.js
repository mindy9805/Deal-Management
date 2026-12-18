// 試算的核心：需求單＋產業設定檔 → 計價項目、成本、建議報價、底價、毛利率、含稅總價（CALC-01～CALC-03）。
// 只照設定檔的欄位與公式算，不用產業名稱判斷（CORE-01）；公式只經過解析器與解譯器（CALC-04）。
// 算不出來就整案不出任何算出來的金額，也不給部分結果（CALC-09）。
// 純 JavaScript：後端函式 calc（Deno）與 node --test 共用；前端不算金額（CORE-03、TECH-02）。
import { checkFormulaRows, collectRefs, parseFormula } from '../_shared/formula/parser.js'
import { add, CalcError, cmp, div, fromInt, fromText, mul, round, sub, toDisplay, toFixed, toSafeInteger, toTruncated } from '../_shared/formula/decimal.js'
import { dayNumber, evaluate, num, str } from '../_shared/formula/evaluate.js'

// 試算參數裡一定要有的三個代碼（CALC-02、試算說明 §3：管理費率、目標毛利率、最低毛利率）
export const REQUIRED_PARAMS = Object.freeze(['mgmt_rate', 'target_margin', 'min_margin'])
// 含稅總價 ＝ 報價未稅 × 1.05（CALC-02、試算說明 §3）
const TAX_FACTOR = fromText('1.05')
// 報價單上稅額那一列的名稱，和上面的稅率一起改（QUOTE-01：金額只列未稅、稅額、含稅）
export const TAX_LABEL = '營業稅 5%'
const ONE = fromInt(1)
const HUNDRED = fromInt(100)
const NUMBER_TEXT = /^-?\d+(\.\d+)?$/

// 需求單欄位的值（REQ-01）。步驟 3 把每個欄位存成 { raw, value, basis, sources, … }，試算、報價單要用的是裡面的 value；
// 舊資料或匯入案件可能直接就是純值，也照樣讀。只在讀的時候拆開，存下去的 field_values 不改：
// 核准時資料庫會逐字比對需求單和試算存的輸入（APV-05）。
export const plainValue = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v)

const isBlank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '')
const splitOptions = (text) => String(text ?? '').split(/[／/]/).map((s) => s.trim()).filter(Boolean)

// 失敗：只有原因與位置，沒有任何金額鍵（CALC-09、設計 INV-2）
function failed({ reason, sheet = null, row = null, code = null, missing_fields = [], problems = [] }) {
  return { ok: false, error: { reason, sheet, row, code, missing_fields, problems } }
}

// 需求單的值 → 解譯器的值（試算說明 §4；設計 R-5）。
// 回傳 { value } 或 { problem: 'missing' | 'bad' | 'option', reason }
function readField(field, raw) {
  if (isBlank(raw)) return { problem: 'missing', reason: '需求單沒有填' }
  switch (field.type) {
    case '數字': {
      const text = typeof raw === 'number' || typeof raw === 'string' ? String(raw).trim() : ''
      if (NUMBER_TEXT.test(text)) return { value: num(fromText(text)) }
      return { problem: 'bad', reason: '不是數字' }
    }
    case '是否':
      // 是＝1、否＝0（§4）
      if (raw === 1 || raw === 0 || raw === '1' || raw === '0') return { value: num(fromInt(Number(raw))) }
      return { problem: 'bad', reason: '是否型要填 1（是）或 0（否）' }
    case '日期':
      if (dayNumber(raw) !== null) return { value: str(raw) }
      return { problem: 'bad', reason: '日期要寫成 YYYY-MM-DD' }
    case '選項': {
      const options = splitOptions(field.options)
      if (typeof raw !== 'string') return { problem: 'bad', reason: '選項要是文字' }
      // 被公式引用的選項外的值算不出來（REQ-14「被公式引用」；推論，設計 R-5）
      if (options.length && !options.includes(raw.trim())) return { problem: 'option', reason: `「${raw}」不在選項內（${options.join('／')}）：選項外，待業務歸類` }
      return { value: str(raw.trim()) }
    }
    default:
      // 文字型照原文
      return { value: str(String(raw)) }
  }
}

// content：產業設定檔（config-import 存的 industry_configs.content）
// fieldValues：已確認需求單的值，以欄位代碼為鍵（requirement_versions.field_values）
// manualItems：業務手動新增的計價項目 [{ key, name, amount（整數元）, author_person_id? }]（QUOTE-02）
export function runCalc({ content, fieldValues = {}, manualItems = [] }) {
  try {
    return calculate(content ?? {}, fieldValues ?? {}, manualItems ?? [])
  } catch (e) {
    if (e instanceof CalcError) return failed({ reason: e.reason })
    throw e
  }
}

// QUOTE-02（步驟 6 設計 R-3）：範圍項目的條件用「和這次試算相同的值」算：需求欄位、試算參數、衍生計算、計價項目。
// conditions：範圍項目的列 [{ row, condition }]；只算條件直接或間接用到的列，這些列引用的欄位要有值，缺了就和試算一樣回錯誤（CALC-09）。
// 回傳 { ok: true, lookup }（代碼 → 解譯器的值），或和 runCalc 一樣的失敗；不回傳任何金額（CORE-03）。
export function valuesOf({ content, fieldValues = {}, manualItems = [], conditions = [] }) {
  try {
    return calculate(content ?? {}, fieldValues ?? {}, manualItems ?? [], conditions ?? [])
  } catch (e) {
    if (e instanceof CalcError) return failed({ reason: e.reason })
    throw e
  }
}

// 範圍條件直接或間接引用到的列（衍生計算、計價項目），加上條件本身；保持原本由上而下的順序
function rowsNeededBy(rows) {
  const byCode = new Map(rows.filter((r) => r.code).map((r) => [r.code, r]))
  const keep = new Set()
  const stack = rows.filter((r) => r.sheet === '範圍項目')
  while (stack.length) {
    const r = stack.pop()
    if (keep.has(r)) continue
    keep.add(r)
    for (const code of collectRefs(r.ast)) if (byCode.has(code)) stack.push(byCode.get(code))
  }
  return rows.filter((r) => keep.has(r))
}

// conditions 是 null：一般試算，回傳完整結果；是陣列：只要試算用的值（valuesOf）
function calculate(content, fieldValues, manualItems, conditions = null) {
  const fields = content.fields ?? []
  const params = content.params ?? []
  const derived = content.derived ?? []
  const items = content.items ?? []
  if (!items.length) return failed({ reason: '設定檔沒有計價項目', sheet: '計價項目' })

  // 1. 公式本身：語法、引用的代碼都已定義、只能引用上面的列（CALC-04、CALC-09；試算說明 §2 由上而下）
  const rows = [
    ...derived.map((d) => ({ sheet: '衍生計算', row: d.row, code: d.code, name: d.name, formula: d.formula })),
    ...items.map((it) => ({ sheet: '計價項目', row: it.row, code: it.code, name: it.name, category: it.category, formula: it.formula })),
    // 範圍項目的條件排在最後，可以引用上面所有的列（和匯入檢查一樣，config-book.js）
    ...(conditions ?? []).filter((s) => String(s?.condition ?? '').trim() !== '')
      .map((s) => ({ sheet: '範圍項目', row: s.row, formula: s.condition })),
  ]
  const known = [...fields, ...params].map((x) => x.code)
  const formulaErrors = checkFormulaRows(rows, known)
  if (formulaErrors.length) {
    const first = formulaErrors[0]
    return failed({ reason: first.reason, sheet: first.sheet, row: first.row, code: first.code ?? null, problems: formulaErrors })
  }
  for (const r of rows) r.ast = parseFormula(r.formula).ast
  // valuesOf（範圍條件）只算條件用得到的列與欄位：匯入案件沒有試算時，計價項目用到、條件用不到的欄位沒填不擋（QUOTE-02、R-3）
  const used = conditions ? rowsNeededBy(rows) : rows

  // 2. 事前檢查（設計 R-6）：公式引用到的欄位都有值、格式對；參數都是數字；三個必要參數都在。
  //    連 if 沒走到的那一邊引用的欄位也要有值（假設：照 REQ-14「被公式引用」的寫法）。
  const scope = new Map()
  const problems = []
  const missing = []
  const referenced = new Set(used.flatMap((r) => collectRefs(r.ast)))
  const inputs = []
  for (const f of fields) {
    if (!referenced.has(f.code)) continue
    const raw = Object.hasOwn(fieldValues, f.code) ? plainValue(fieldValues[f.code]) : undefined // REQ-01：需求單欄位存成 { value, raw… }
    const got = readField(f, raw)
    if (got.problem) {
      problems.push({ sheet: '需求欄位', row: f.row ?? null, code: f.code, name: f.name, reason: got.reason })
      if (got.problem !== 'option') missing.push(f.code)
      continue
    }
    scope.set(f.code, got.value)
    inputs.push({ code: f.code, name: f.name, value: raw })
  }
  const paramValue = Object.create(null)
  for (const p of params) {
    const text = String(p.value ?? '').trim()
    if (!NUMBER_TEXT.test(text)) {
      problems.push({ sheet: '試算參數', row: p.row ?? null, code: p.code, name: p.name, reason: `試算參數「${p.code}」的數值「${p.value}」不是數字` })
      continue
    }
    const rate = fromText(text)
    // CALC-02：以 1 − 毛利率作除數，例如毛利率達 100% 就算不出可用的報價或底價。
    if ((p.code === 'target_margin' || p.code === 'min_margin') && cmp(rate, ONE) >= 0) {
      problems.push({ sheet: '試算參數', row: p.row ?? null, code: p.code, name: p.name, reason: `試算參數「${p.code}」必須小於 1，否則無法計算報價或底價` })
      continue
    }
    paramValue[p.code] = rate
    scope.set(p.code, num(rate))
  }
  for (const code of REQUIRED_PARAMS) {
    if (!params.some((p) => p.code === code)) problems.push({ sheet: '試算參數', row: null, code, reason: `試算參數缺少「${code}」（CALC-02 需要）` })
  }
  // CALC-02、CALC-09（Q-070-1 選 A）：費率與毛利率不能小於 0；最低毛利率不能大於目標毛利率，否則底價會高過建議報價。
  const paramRow = (code) => params.find((p) => p.code === code)
  for (const code of REQUIRED_PARAMS) {
    if (paramValue[code] && cmp(paramValue[code], fromInt(0)) < 0) {
      problems.push({ sheet: '試算參數', row: paramRow(code)?.row ?? null, code, reason: `試算參數「${code}」不能小於 0` })
    }
  }
  const { target_margin: target, min_margin: minimum } = paramValue
  if (target && minimum && cmp(minimum, fromInt(0)) >= 0 && cmp(minimum, target) > 0) {
    problems.push({ sheet: '試算參數', row: paramRow('min_margin')?.row ?? null, code: 'min_margin', reason: '試算參數「min_margin」不能大於「target_margin」，否則公司底價會高過建議報價' })
  }
  if (problems.length) {
    // 原因逐項寫出是哪個欄位或參數、哪裡不對，給 W06 直接顯示（CALC-09）
    const reason = problems
      .map((p) => (p.sheet === '需求欄位' ? `欄位「${p.name ?? p.code}」${p.reason}` : p.reason))
      .join('；')
    const first = problems[0]
    return failed({ reason, sheet: first.sheet, row: first.row, code: first.code, missing_fields: missing, problems })
  }
  const lookup = (name) => scope.get(name)

  // 3. 衍生計算由上而下，值不四捨五入（試算說明 §2；設計 R-1）
  const derivedOut = []
  for (const r of used.filter((x) => x.sheet === '衍生計算')) {
    const v = evalRow(r, lookup)
    if (v.failed) return v.failed
    scope.set(r.code, v.value)
    derivedOut.push({ code: r.code, name: r.name, formula: r.formula, value: toDisplay(v.value.r) })
  }

  // 4. 計價項目由上而下，每項四捨五入到元；後面的項目引用的是四捨五入後的金額（試算說明 §2；設計 R-1）
  const itemsOut = []
  let cost = fromInt(0)
  for (const r of used.filter((x) => x.sheet === '計價項目')) {
    const v = evalRow(r, lookup)
    if (v.failed) return v.failed
    const amount = fromInt(v.amount)
    scope.set(r.code, num(amount))
    cost = add(cost, amount)
    itemsOut.push({ key: r.code, code: r.code, name: r.name, category: r.category, formula: r.formula, amount: v.amount, manual: false })
  }

  // 5. 手動項目：業務填的金額計入成本（QUOTE-02）。金額只來自業務輸入，AI 不填（CORE-03）
  for (const m of manualItems) {
    if (!Number.isSafeInteger(m?.amount) || m.amount < 0) {
      return failed({ reason: `手動項目「${m?.name ?? ''}」的金額要是 0 以上的整數元` })
    }
    cost = add(cost, fromInt(m.amount))
    itemsOut.push({ key: m.key, code: null, name: m.name, category: '手動項目', formula: null, amount: m.amount, manual: true, author_person_id: m.author_person_id ?? null })
  }
  if (conditions) return { ok: true, lookup }

  // 6. 成本 → 管理費、建議報價、公司底價、含稅總價（各自四捨五入到元）、毛利率（不四捨五入）（CALC-02）
  const mgmt = round(mul(cost, paramValue.mgmt_rate))
  const cpm = add(cost, mgmt)
  const suggested = round(div(cpm, sub(ONE, paramValue.target_margin)))
  const floor = round(div(cpm, sub(ONE, paramValue.min_margin)))
  if (cmp(suggested, fromInt(0)) <= 0) return failed({ reason: '建議報價是 0 以下，算不出毛利率', sheet: '試算參數' })
  const priced = priceAt({ price: toSafeInteger(suggested), costPlusMgmt: toSafeInteger(cpm) })

  return {
    ok: true,
    inputs,
    params: Object.fromEntries(REQUIRED_PARAMS.map((c) => [c, toDisplay(paramValue[c], 20)])),
    derived: derivedOut,
    items: itemsOut,
    cost: toSafeInteger(cost),
    mgmt_fee: toSafeInteger(mgmt),
    cost_plus_mgmt: toSafeInteger(cpm),
    suggested_price: priced.price_net,
    floor_price: toSafeInteger(floor),
    price_with_tax: priced.gross,
    tax: priced.tax,
    margin: priced.margin,
    margin_pct_1dp: priced.margin_pct_1dp,
  }
}

// 算一列公式；結果要是數字（衍生計算與計價項目都是數值，§4）
function evalRow(r, lookup) {
  try {
    const v = evaluate(r.ast, lookup)
    if (v.kind !== 'num') return { failed: failed({ reason: '這一列算出來不是數字', sheet: r.sheet, row: r.row, code: r.code }) }
    if (r.sheet === '計價項目') return { amount: toSafeInteger(round(v.r)) }
    return { value: v }
  } catch (e) {
    if (e instanceof CalcError) return { failed: failed({ reason: e.reason, sheet: r.sheet, row: r.row, code: r.code }) }
    throw e
  }
}

// 某個報價（未稅、整數元）下的含稅、稅額與毛利率（CALC-02）。
// 毛利率用分數精確算；margin 存檔用（截到 20 位小數），比門檻時要用整數重算，不用這個文字（APV-02）。
export function priceAt({ price, costPlusMgmt, floorPrice = null }) {
  if (!Number.isSafeInteger(price) || price <= 0) throw new CalcError('報價要是大於 0 的整數元')
  if (!Number.isSafeInteger(costPlusMgmt)) throw new CalcError('成本＋管理費要是整數元')
  const p = fromInt(price)
  const gross = round(mul(p, TAX_FACTOR))
  const margin = div(sub(p, fromInt(costPlusMgmt)), p)
  return {
    price_net: price,
    gross: toSafeInteger(gross),
    tax: toSafeInteger(sub(gross, p)),
    margin: toTruncated(margin, 20),
    margin_pct_1dp: toFixed(mul(margin, HUNDRED), 1),
    margin_pct_2dp: toFixed(mul(margin, HUNDRED), 2),
    below_floor: floorPrice === null ? null : price < floorPrice,
  }
}

// CALC-06、CORE-04：提示只比較已確認的預算與本次試算的底價、建議報價。
export function negotiationOf({ budget, floor, suggested }) {
  const text = typeof budget === 'string' || typeof budget === 'number' ? String(budget).trim() : ''
  if (!NUMBER_TEXT.test(text)) return { kind: 'none', label: '需求單沒有預算', amount: null }
  const available = fromText(text)
  const minimum = fromInt(floor)
  if (cmp(available, minimum) < 0) {
    return { kind: 'below_floor', label: '預算低於底價', amount: Number(toDisplay(sub(minimum, available), 20)) }
  }
  if (cmp(available, fromInt(suggested)) < 0) {
    return { kind: 'room', label: '可議價空間', amount: Number(toDisplay(sub(available, minimum), 20)) }
  }
  return { kind: 'enough', label: '預算充足', amount: null }
}

// CALC-07、STG-05：既有案件沒有試算，從匯入的原價和毛利率倒推成本基礎。
export function importedBasisOf({ price, margin, minMargin }) {
  if (!Number.isSafeInteger(price) || price <= 0 || isBlank(margin) || isBlank(minMargin)) {
    throw new CalcError('匯入報價缺少原價、毛利率或設定檔的最低毛利率')
  }
  const minimum = fromText(minMargin)
  const importedMargin = fromText(margin)
  if (cmp(minimum, ONE) >= 0 || cmp(importedMargin, ONE) > 0) {
    throw new CalcError('匯入報價的毛利率或設定檔的最低毛利率無法用來推算底價')
  }
  const cost = round(mul(fromInt(price), sub(ONE, importedMargin)))
  return {
    cost_plus_mgmt: toSafeInteger(cost),
    floor_price: toSafeInteger(round(div(cost, sub(ONE, minimum)))),
    suggested_price: price,
  }
}

// 核准層級（APV-02～APV-04；設計 R-11）：毛利率（未四捨五入）低於門檻，或含稅 ≥ 金額門檻 → 業務主管＋總經理；否則只需業務主管。
// 門檻讀這家公司的 approval_thresholds（總經理在 W10 維護，PRD 0.2），不寫死、缺了也不補預設值。
// 計價項目已含合約月數的產業，含稅就是整約總價，直接比、不再相乘（APV-03）。
// 低於公司底價和低於毛利率門檻是兩回事：只顯示提示，不改層級（APV-04）。
const LEVEL_LABEL = Object.freeze({ manager: '只需業務主管', manager_gm: '業務主管＋總經理' })
const amountText = (n) => n.toLocaleString('en-US')

export function levelOf({ price, costPlusMgmt, floorPrice = null, thresholds }) {
  const marginMin = String(thresholds?.margin_min ?? '').trim()
  const grossLimit = thresholds?.gross_limit
  // 最多 20 位小數：資料庫存的毛利率截到 20 位，送核時資料庫用它再比一次，位數更多兩邊可能判得不一樣
  if (!/^\d+(\.\d{1,20})?$/.test(marginMin) || cmp(fromText(marginMin), ONE) > 0
    || !Number.isSafeInteger(grossLimit) || grossLimit <= 0) {
    throw new CalcError('核准門檻設定不正確，請總經理到 W10 確認')
  }
  const priced = priceAt({ price, costPlusMgmt })
  const minimum = fromText(marginMin)
  // 用分數比，不用四捨五入或截位後的值（APV-02）
  const margin = div(sub(fromInt(price), fromInt(costPlusMgmt)), fromInt(price))
  const marginLow = cmp(margin, minimum) < 0
  const grossHigh = priced.gross >= grossLimit
  const level = marginLow || grossHigh ? 'manager_gm' : 'manager'

  const minimumPct = toDisplay(mul(minimum, HUNDRED))
  // 低於門檻、四捨五入後卻顯示成門檻的數字（例：14.9998…% 顯示成 15.00%）→ 改寫未四捨五入的前幾位，避免「15.00% 低於 15%」
  const shown = marginLow && cmp(fromText(priced.margin_pct_2dp), mul(minimum, HUNDRED)) >= 0
    ? `${toTruncated(mul(margin, HUNDRED), 4)}…%（未四捨五入）`
    : `${priced.margin_pct_2dp}% `
  const reasons = [
    `毛利率 ${shown}${marginLow ? '低於' : '不低於'}門檻 ${minimumPct}%；` +
    `含稅 ${amountText(priced.gross)} ${grossHigh ? '達' : '未達'} ${amountText(grossLimit)} → ${LEVEL_LABEL[level]}`,
  ]
  if (level === 'manager' && Number.isSafeInteger(floorPrice) && price < floorPrice) {
    reasons.push('低於公司底價不等於低於毛利率門檻')
  }
  return { level, label: LEVEL_LABEL[level], reasons, thresholds: { margin_min: marginMin, gross_limit: grossLimit } }
}
