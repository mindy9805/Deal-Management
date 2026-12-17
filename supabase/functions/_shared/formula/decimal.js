// 精確計算用的分數：分子、分母都是整數（BigInt），不用電腦的小數，避開浮點誤差（CALC-03）。
// 例：0.1 + 0.2 用小數算是 0.30000000000000004，用分數算剛好 3/10。
// 純 JavaScript：後端函式（Deno）與 node --test 共用，不依賴其他套件。
// 分數一律約分、分母是正的：{ n: 分子, d: 分母 }。

// 試算算不出來時丟的錯（CALC-09）：reason 是給人看的原因，pos 是公式裡的位置（第幾個字，從 0 算）
export class CalcError extends Error {
  constructor(reason, pos) {
    super(reason)
    this.reason = reason
    this.pos = pos
  }
}

const abs = (x) => (x < 0n ? -x : x)
function gcd(a, b) {
  a = abs(a)
  b = abs(b)
  while (b) [a, b] = [b, a % b]
  return a
}

export function make(n, d = 1n) {
  if (d === 0n) throw new CalcError('除以 0')
  if (d < 0n) {
    n = -n
    d = -d
  }
  const g = gcd(n, d) || 1n
  return { n: n / g, d: d / g }
}

// 整數或小數的文字（"0.15"、"-3"、"1200"）。不接受 1e3、千分位、空白以外的寫法。
const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/
export function fromText(text) {
  const m = String(text).trim().match(DECIMAL)
  if (!m) throw new CalcError(`「${text}」不是數字`)
  const frac = m[3] || ''
  const n = BigInt(m[2] + frac) * (m[1] ? -1n : 1n)
  return make(n, 10n ** BigInt(frac.length))
}

// JavaScript 的數字（需求單的 JSON 值）。整數直接轉；小數用它的十進位寫法（0.5 → "0.5"）。
// NaN、Infinity、會變成科學記號的數字（1e21、1e-7）都不接受。
export function fromNumber(x) {
  if (typeof x !== 'number' || !Number.isFinite(x)) throw new CalcError(`「${x}」不是數字`)
  if (Number.isSafeInteger(x)) return make(BigInt(x))
  const s = String(x)
  if (!DECIMAL.test(s)) throw new CalcError(`「${x}」不是一般寫法的數字`)
  return fromText(s)
}

export const fromInt = (x) => make(BigInt(x))
export const add = (a, b) => make(a.n * b.d + b.n * a.d, a.d * b.d)
export const sub = (a, b) => make(a.n * b.d - b.n * a.d, a.d * b.d)
export const mul = (a, b) => make(a.n * b.n, a.d * b.d)
export function div(a, b) {
  if (b.n === 0n) throw new CalcError('除以 0')
  return make(a.n * b.d, a.d * b.n)
}
export const neg = (a) => ({ n: -a.n, d: a.d })
export const cmp = (a, b) => {
  const x = a.n * b.d - b.n * a.d
  return x < 0n ? -1 : x > 0n ? 1 : 0
}
export const isZero = (a) => a.n === 0n

// 往負無限大取整（BigInt 的除法是往 0 取整，負數要再減 1）
function floorDiv(n, d) {
  const q = n / d
  return n % d !== 0n && n < 0n ? q - 1n : q
}

// ceil：無條件進位到整數（數學上的進位，-4.2 → -4）（試算說明 §4）
export const ceil = (a) => make(-floorDiv(-a.n, a.d))

// round：四捨五入到整數，0.5 一律進位，不用銀行家捨入（CALC-03）。
// 負數照絕對值進位：-2.5 → -3（假設：PRD 沒寫負數，實際金額不會是負的；設計 R-3）
export function round(a) {
  const r = floorDiv(2n * abs(a.n) + a.d, 2n * a.d)
  return make(a.n < 0n ? -r : r)
}

export const isInteger = (a) => a.d === 1n

// 轉成 JavaScript 整數（金額存檔、顯示用）。不是整數或超過安全範圍就算錯，不默默失真。
export function toSafeInteger(a) {
  if (a.d !== 1n) throw new CalcError('金額不是整數')
  const x = Number(a.n)
  if (!Number.isSafeInteger(x)) throw new CalcError('金額太大，超過程式能精確表示的範圍')
  return x
}

// 小數點後 digits 位的文字，四捨五入（0.5 進位，CALC-03）。只給人看，不再拿來計算。
export function toFixed(a, digits) {
  const scale = 10n ** BigInt(digits)
  return formatScaled(round(make(a.n * scale, a.d)).n, digits)
}

// 小數點後 digits 位的文字，多的直接捨去（往 0 取整）。存檔用：不會因為進位跨過門檻（設計「算錢的核心」）。
export function toTruncated(a, digits) {
  const scale = 10n ** BigInt(digits)
  const n = a.n * scale
  const q = n / a.d // 往 0 取整
  return formatScaled(q, digits)
}

// 給人看的十進位文字：除得盡就照實寫，除不盡寫到小數 maxDigits 位（四捨五入）；去掉多餘的 0
export function toDisplay(a, maxDigits = 10) {
  return trimZeros(toFixed(a, maxDigits))
}

function formatScaled(q, digits) {
  const sign = q < 0n ? '-' : ''
  const s = abs(q).toString().padStart(digits + 1, '0')
  const body = digits ? `${s.slice(0, -digits)}.${s.slice(-digits)}` : s
  return sign && /[1-9]/.test(body) ? sign + body : body
}

function trimZeros(s) {
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s
}
