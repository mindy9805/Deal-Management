// 換算日期（REQ-05、REQ-06；設計 R-4）。AI 只抄日期原句，日期由這裡算（CORE-03、設計 F-7）。
// 基準日是說話那天（錄音日期、信件 Date、筆記日期；轉寄信用客戶原信日期）。看不懂就 ok:false，留空請業務填。
// 日期一律用 UTC 日曆日計算，不受電腦時區影響（NFR-01）。
import { intFromText } from './numbers.js'

// 春節日期對照表（REQ-06）。不用電腦內建的農曆：Node 對 2027 年算出 2/7，和政府辦公日曆的 2/6 不同（設計 F-2）。
// 超過表的年份就當看不懂，不猜。填表時要對照政府辦公日曆。
export const LUNAR_NEW_YEAR = Object.freeze({
  2026: '2026-02-17',
  2027: '2027-02-06',
  2028: '2028-01-26',
  2029: '2029-02-13',
  2030: '2030-02-03',
})

const FAIL = { ok: false, value: null, approx: false, reason: '看不懂，請業務填' }
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const NUM = '[0-9零〇一二兩三四五六七八九十百]+'
const WEEKDAY = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 0 }
const ORDINAL = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5 }

const pad = (n) => String(n).padStart(2, '0')
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate()

// 真的有這一天才回 'YYYY-MM-DD'，否則 null
function make(y, m, d) {
  if (![y, m, d].every(Number.isInteger) || m < 1 || m > 12 || d < 1 || d > daysIn(y, m)) return null
  return iso(y, m, d)
}

function parseBase(base) {
  const m = typeof base === 'string' ? DATE.exec(base) : null
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  return make(y, mo, d) ? { y, m: mo, d, text: base } : null
}

const done = (value, approx = false) => (value ? { ok: true, value, approx } : FAIL)

// 沒寫年：基準日（含）之後最近的那一天；寫了明年／今年就照寫
function resolveYear(base, yearWord, m, d) {
  if (yearWord === '明年') return make(base.y + 1, m, d)
  if (yearWord === '今年') return make(base.y, m, d)
  for (const y of [base.y, base.y + 1, base.y + 2]) {
    const v = make(y, m, d)
    if (v && v >= base.text) return v
  }
  return null
}

function nthWeekday(y, m, nth, weekday) {
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay()
  const day = 1 + ((weekday - first + 7) % 7) + (nth - 1) * 7
  return make(y, m, day)
}

// text：日期原句；base：'YYYY-MM-DD'；opts.newYear：換掉春節對照表（測試用）
export function parseDate(text, base, opts = {}) {
  const b = parseBase(base)
  if (!b || typeof text !== 'string') return FAIL
  let s = text.normalize('NFKC').replace(/\s+/g, '').replace(/\([^)]*\)/g, '')
  s = s.replace(/(之前|以前|前)$/, '').replace(/(上午|下午|晚上|早上|中午)$/, '')
  if (s === '') return FAIL

  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s)
  if (m) return done(make(Number(m[1]), Number(m[2]), Number(m[3])))

  // 農曆年前、過年前：春節前一天（標約）
  if (/^(農曆年|過年|春節)$/.test(s)) {
    const table = opts.newYear || LUNAR_NEW_YEAR
    for (const y of Object.keys(table).map(Number).sort((a, c) => a - c)) {
      const day = DATE.exec(table[y])
      if (!day || table[y] <= b.text) continue
      const eve = new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]) - 1))
      return done(iso(eve.getUTCFullYear(), eve.getUTCMonth() + 1, eve.getUTCDate()), true)
    }
    return FAIL
  }

  // 這季底：該季最後一天（標約）
  if (/^(這|本)季(底|末)$/.test(s)) {
    const qEnd = Math.ceil(b.m / 3) * 3
    return done(make(b.y, qEnd, daysIn(b.y, qEnd)), true)
  }

  // 下個月第幾個週幾
  m = /^下(?:個)?月第([一二三四五1-5])個(?:週|星期|禮拜)([一二三四五六日天1-7])$/.exec(s)
  if (m) {
    const y = b.m === 12 ? b.y + 1 : b.y
    return done(nthWeekday(y, b.m === 12 ? 1 : b.m + 1, ORDINAL[m[1]], WEEKDAY[m[2]]))
  }

  // 某月初／中／底（標約）：1 日／15 日／月底最後一天（設計 R-4，推論）
  m = new RegExp(`^(明年|今年)?(${NUM})月(初|中|底|末)$`).exec(s)
  if (m) {
    const mo = intFromText(m[2])
    if (!Number.isInteger(mo) || mo < 1 || mo > 12) return FAIL
    const pick = (y) => make(y, mo, m[3] === '初' ? 1 : m[3] === '中' ? 15 : daysIn(y, mo))
    if (m[1] === '明年') return done(pick(b.y + 1), true)
    if (m[1] === '今年') return done(pick(b.y), true)
    for (const y of [b.y, b.y + 1]) {
      const v = pick(y)
      if (v && v >= b.text) return done(v, true)
    }
    return FAIL
  }

  // 幾月幾號／幾月幾日／M/D（可加明年、今年）
  m = new RegExp(`^(明年|今年)?(${NUM})月(${NUM})(?:號|日)?$`).exec(s) || new RegExp('^(明年|今年)?(\\d{1,2})/(\\d{1,2})$').exec(s)
  if (m) {
    const mo = intFromText(m[2])
    const d = intFromText(m[3])
    if (!Number.isInteger(mo) || !Number.isInteger(d)) return FAIL
    return done(resolveYear(b, m[1], mo, d))
  }

  return FAIL
}
