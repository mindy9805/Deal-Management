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

export function addWorkdays(start, count, official, custom = new Set()) {
  if (!isDay(start) || !Number.isInteger(count) || count < 1) return null
  let date = start
  for (let remaining = count; remaining > 0;) {
    date = shiftDay(date, 1)
    if (!official.has(date)) return null // FUP-09 的估算和提醒由步驟 8 接續
    const weekday = new Date(date).getUTCDay()
    if (weekday !== 0 && weekday !== 6 && official.get(date) === 0 && !custom.has(date)) remaining -= 1
  }
  return date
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
