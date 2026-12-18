// CORE-05、FUP-04、FUP-05：日期用 YYYY-MM-DD，不用瀏覽器時區或寄信紀錄的時間戳。
export function isDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

export function shiftDay(value, count) {
  const day = new Date(value)
  day.setUTCDate(day.getUTCDate() + count)
  return day.toISOString().slice(0, 10)
}

// FUP-09：日期超出假日表涵蓋的範圍時，只排除週末（公司自訂放假日照樣排除），由 uncoveredNote 標註。
// 假日表完全沒有資料時不估，回 null（期限待確認）。
export function addWorkdays(start, count, official, custom = new Set()) {
  if (!isDay(start) || !Number.isInteger(count) || count < 1 || !official?.size) return null
  let date = start
  for (let remaining = count; remaining > 0;) {
    date = shiftDay(date, 1)
    const weekday = new Date(date).getUTCDay()
    const holiday = official.has(date) ? official.get(date) !== 0 : false
    if (weekday !== 0 && weekday !== 6 && !holiday && !custom.has(date)) remaining -= 1
  }
  return date
}

// FUP-09：從 start 的隔天到 due，有哪些日子不在假日表裡。全在表內回 null。
export function uncoveredNote(start, due, official) {
  if (!isDay(start) || !isDay(due) || !official?.size) return null
  let first = null
  let last = null
  for (let date = shiftDay(start, 1); date <= due; date = shiftDay(date, 1)) {
    if (official.has(date)) continue
    first ??= date
    last = date
  }
  if (!first) return null
  return `假日表未涵蓋 ${first === last ? first : `${first}～${last}`}，只排除週末`
}

export function trackingStatus(due, baseDate, official, custom) {
  if (!isDay(due) || !isDay(baseDate)) return 'due_unknown'
  if (baseDate === due) return 'due_today'
  if (baseDate < due) return 'waiting'
  // 只需要知道到期後的第一個工作天。後面的週末不會把已逾期變回等待。
  const overdueFrom = addWorkdays(due, 1, official, custom)
  if (!overdueFrom) return 'due_unknown'
  return baseDate >= overdueFrom ? 'overdue' : 'waiting'
}
