// 換算數字（REQ-07～REQ-10、CALC-03；設計 R-3）。AI 只抄原句，數字由這裡算（CORE-03）。
// 認得：阿拉伯數字、千分位、國字數字、萬、幾成幾、年換月、單位換算、個半天；看不懂就 ok:false，留空請業務填，不猜。
// 純 JavaScript：後端函式（Deno）與 node --test 共用。不用產業名稱或欄位代碼判斷（CORE-01）：一律看欄位的單位與說明欄換算。
import { div, fromText, make, mul, round, toDisplay } from '../../_shared/formula/decimal.js'

// 「約」的說法（REQ-08）；「以內」是上限，直接當數字，不標約
const APPROX = /大概|大約|左右|上下|差不多|將近|接近|約/g
// 不影響數字的說法：稅別、貨幣、上下限
const NOISE = /新台幣|台幣|NT\$|NTD|不含稅|含稅|未稅|以內|以下|以上|至少|最多|至多/g
// 已知但不會換算的長度、面積單位：沒有說明欄的換算就看不懂，不亂換（REQ-10）
const FOREIGN_UNIT = /^(平方公尺|平方米|平方公里|公頃|公尺|公里|公斤|公克|㎡)/

const DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
const SMALL = { 十: 10n, 百: 100n, 千: 1000n }
const NUMERAL = /[0-9]+(?:\.[0-9]+)?|[零〇一二兩三四五六七八九十百千萬億]+/

// 國字數字 → BigInt。省略單位的尾數照上一個單位退一位：一千二＝1200、一萬二＝12000、一百一十五＝115、一千零五＝1005
function chineseToInt(s) {
  let total = 0n
  let section = 0n
  let digit = null
  let lastUnit = 1n
  let sawZero = false
  const flush = () => {
    if (digit === null) return
    section += BigInt(digit) * (sawZero || lastUnit <= 10n ? 1n : lastUnit / 10n)
    digit = null
  }
  for (const c of s) {
    if (c in DIGIT) {
      if (DIGIT[c] === 0) { sawZero = true; continue }
      digit = DIGIT[c]
    } else if (c in SMALL) {
      section += BigInt(digit ?? 1) * SMALL[c]
      digit = null
      lastUnit = SMALL[c]
      sawZero = false
    } else if (c === '萬' || c === '億') {
      flush()
      const mult = c === '萬' ? 10000n : 100000000n
      total += (section === 0n ? 1n : section) * mult
      section = 0n
      lastUnit = mult
      sawZero = false
    }
  }
  flush()
  return total + section
}

// 整數的文字（阿拉伯或國字）→ 整數；不是整數就回 null。日期的月、日用（REQ-05）
export function intFromText(text) {
  const t = String(text).normalize('NFKC')
  if (/^[0-9]+$/.test(t)) return Number(t)
  if (/^[零〇一二兩三四五六七八九十百千]+$/.test(t)) return Number(chineseToInt(t))
  return null
}

// 第一個數字 → { r: 分數, end: 在文字裡結束的位置, chinese: 是不是國字 }
function firstNumber(s) {
  const m = NUMERAL.exec(s)
  if (!m) return null
  const text = m[0]
  const arabic = /^[0-9]/.test(text)
  const r = arabic ? fromText(text) : make(chineseToInt(text))
  return { r, end: m.index + text.length, chinese: !arabic, text }
}

const out = (r, approx) => {
  const shown = Number(toDisplay(r))
  return Number.isFinite(shown) ? { ok: true, value: shown, approx } : fail()
}
const fail = () => ({ ok: false, value: null, approx: false })

// 阿拉伯數字後面接萬、億時乘上去（國字已經在 chineseToInt 處理過）
function withMultiplier(num, s) {
  const next = s[num.end]
  if (num.chinese) return { r: num.r, end: num.end }
  if (next === '萬') return { r: mul(num.r, make(10000n)), end: num.end + 1 }
  if (next === '億') return { r: mul(num.r, make(100000000n)), end: num.end + 1 }
  return { r: num.r, end: num.end }
}

// 個半天（REQ-10）：前一天下午＝1、前一天整天＝2、當天＝0；用單位觸發，不看欄位代碼
function halfDays(s) {
  if (/前一天.*整天|前一天.*全天|整天/.test(s)) return 2
  if (/前一天.*(下午|上午|早上|晚上|半天)/.test(s)) return 1
  if (/當天|當日/.test(s)) return 0
  const m = /([0-9零〇一二兩三四五六七八九十]+)個?半天/.exec(s)
  if (m) return /^[0-9]+$/.test(m[1]) ? Number(m[1]) : Number(chineseToInt(m[1]))
  return null
}

// 幾成幾（REQ-09）：九成＝90、八成五＝85
function tenths(s) {
  const m = /([0-9零〇一二兩三四五六七八九十]+)成([0-9零〇一二三四五六七八九])?/.exec(s)
  if (!m) return null
  const whole = /^[0-9]+$/.test(m[1]) ? BigInt(m[1]) : chineseToInt(m[1])
  let r = make(whole * 10n)
  if (m[2]) r = make(whole * 10n + (/^[0-9]$/.test(m[2]) ? BigInt(m[2]) : BigInt(DIGIT[m[2]])))
  return r
}

// field：{ unit, conv: { from, to, factor } }；回傳 { ok, value, approx }
export function parseNumber(text, field = {}) {
  if (text === null || text === undefined) return fail()
  let s = String(text).normalize('NFKC').replace(/\s+/g, '').replace(/(?<=\d),(?=\d)/g, '')
  if (s === '') return fail()
  const approx = APPROX.test(s)
  APPROX.lastIndex = 0
  s = s.replace(APPROX, '').replace(NOISE, '')
  const unit = field.unit || ''

  if (unit === '個半天') {
    const v = halfDays(s)
    return v === null ? fail() : { ok: true, value: v, approx }
  }

  if (unit === '%') {
    const t = tenths(s)
    if (t) return out(t, approx)
    const m = /([0-9]+(?:\.[0-9]+)?)%/.exec(s)
    return m ? out(fromText(m[1]), approx) : fail()
  }

  const first = firstNumber(s)
  if (!first) return fail()
  const { r, end } = withMultiplier(first, s)
  const rest = s.slice(end)

  if (unit === '月') {
    const y = /^年(半)?/.exec(rest)
    if (y) return out(add12(r, y[1]), approx)
    return out(r, approx)
  }

  const conv = field.conv
  if (conv && rest.startsWith(conv.to)) {
    // 四捨五入到整數，0.5 進位（CALC-03）
    return out(round(div(r, fromText(conv.factor))), approx)
  }
  if (FOREIGN_UNIT.test(rest)) return fail()
  return out(r, approx)
}

// 年換月：N 年＝12N 個月，「年半」多 6 個月
function add12(r, half) {
  const months = mul(r, make(12n))
  return half ? make(months.n + 6n * months.d, months.d) : months
}
