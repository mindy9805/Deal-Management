// 顯示格式：把日期與金額轉成畫面上的文字（照 mockup js/app.js 的 fmt）。
// 只負責顯示，不做任何計算或四捨五入；金額、日期一律用後端算好的值（CORE-03）。
// 格式讀 Design System 的 token（tokens.css 的 --format-date、--format-money-locale），讀不到時用預設值。

const WEEK = ['日', '一', '二', '三', '四', '五', '六']

function token(name, fallback) {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return fallback
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim().replace(/^"|"$/g, '')
  return v || fallback
}

// 系統顯示的時區：使用者都在台灣。
const DISPLAY_TIME_ZONE = 'Asia/Taipei'
const HAS_OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i

// 拆成年、月、日、時:分。
// - 沒有時區的字串（例 '2026-10-14'、'2026-10-14T09:30'）照字面拆，不做換算。
// - 帶時區的字串（例 資料庫回傳的 '2026-10-13T16:30:00+00:00'）換成台灣時間，
//   否則會早 8 小時、凌晨的時間會變成前一天。不論電腦設在哪個時區，結果都一樣（NFR-01）。
function parts(iso) {
  if (!iso) return null
  const s = String(iso)
  let y, m, d, time
  if (s.length > 10 && HAS_OFFSET.test(s)) {
    const t = new Date(s)
    if (Number.isNaN(t.getTime())) return null
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: DISPLAY_TIME_ZONE,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(t)
        .map((x) => [x.type, x.value]),
    )
    ;[y, m, d] = [Number(p.year), Number(p.month), Number(p.day)]
    time = `${p.hour}:${p.minute}`
  } else {
    ;[y, m, d] = s.slice(0, 10).split('-').map(Number)
    time = s.slice(11, 16)
  }
  if (!y || !m || !d) return null
  // 只用來查星期幾；用 UTC 建日期，不受電腦所在時區影響。
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return { y, m, d, weekday, time }
}

const pad2 = (n) => String(n).padStart(2, '0')

// 金額：千分位，例 80880 → 80,880。小數照原樣顯示，不捨去（四捨五入由後端決定，CORE-03）。
export function money(n) {
  if (n === null || n === undefined || n === '') return ''
  const v = Number(n)
  if (Number.isNaN(v)) return ''
  return new Intl.NumberFormat(token('--format-money-locale', 'zh-TW'), { maximumFractionDigits: 20 }).format(v)
}

// 完整日期：例 2026-10-14 → 2026/10/14（三）。
export function dateFull(iso) {
  const p = parts(iso)
  if (!p) return ''
  return token('--format-date', 'YYYY/MM/DD（ddd）')
    .replace('YYYY', String(p.y))
    .replace('MM', pad2(p.m))
    .replace('DD', pad2(p.d))
    .replace('ddd', WEEK[p.weekday])
}

// 表格短日期：例 2026-10-14 → 10/14。
export function dateShort(iso) {
  const p = parts(iso)
  return p ? `${p.m}/${p.d}` : ''
}

// 短日期加星期：例 2026-10-14 → 10/14（三）。
export function dateShortWeek(iso) {
  const p = parts(iso)
  return p ? `${p.m}/${p.d}（${WEEK[p.weekday]}）` : ''
}

// 日期時間：例 2026-10-14T09:30 → 10/14 09:30。
export function dateTime(iso) {
  const p = parts(iso)
  if (!p) return ''
  return p.time ? `${p.m}/${p.d} ${p.time}` : `${p.m}/${p.d}`
}
