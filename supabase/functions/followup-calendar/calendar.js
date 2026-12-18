// FUP-05：由政府資料開放平臺的資料集取年度下載連結。只接受人事行政總處的辦公日曆 CSV。
const catalog = 'https://data.gov.tw/api/v2/rest/dataset/14718'
const columns = ['西元日期', '星期', '是否放假', '備註']

function csvRows(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  const input = text.replace(/^\ufeff/, '').replaceAll('\r\n', '\n').replaceAll('\r', '\n') + '\n'
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i]
    if (char === '"' && quoted && input[i + 1] === '"') {
      cell += '"'
      i += 1
    } else if (char === '"') {
      quoted = !quoted
    } else if (!quoted && (char === ',' || char === '\n')) {
      row.push(cell.trim())
      cell = ''
      if (char === '\n') {
        if (row.some(Boolean)) rows.push(row)
        row = []
      }
    } else {
      cell += char
    }
  }
  if (quoted) throw new Error('假日表有未關閉的引號')
  return rows
}

export function parseCalendar(text, year) {
  const [header = [], ...rows] = csvRows(text)
  const positions = columns.map((column) => header.indexOf(column))
  if (positions.some((i) => i < 0)) throw new Error('假日表少了必要欄位')
  const dates = new Map()
  for (const row of rows) {
    const [rawDate, weekday, holiday, note] = positions.map((i) => row[i])
    const match = /^(\d{4})[/-]?(\d{2})[/-]?(\d{2})$/.exec(rawDate ?? '')
    if (!match || Number(match[1]) !== year || !weekday || !['0', '2'].includes(holiday)) throw new Error('假日表的日期或放假標記格式有誤')
    const date = `${match[1]}-${match[2]}-${match[3]}`
    if (dates.has(date)) throw new Error('假日表有重複日期')
    dates.set(date, { date, weekday, is_holiday: Number(holiday), note: note || null, source_year: year })
  }
  const result = []
  for (const day = new Date(Date.UTC(year, 0, 1)); day.getUTCFullYear() === year; day.setUTCDate(day.getUTCDate() + 1)) {
    const date = day.toISOString().slice(0, 10)
    if (!dates.has(date)) throw new Error('假日表日期不完整')
    result.push(dates.get(date))
  }
  if (result.length !== dates.size) throw new Error('假日表含無效的日期')
  return result
}

export async function importCalendar(years, { read = fetch, upsert }) {
  const catalogResponse = await read(catalog, { signal: AbortSignal.timeout(10000) })
  if (!catalogResponse.ok) throw new Error('暫時讀不到政府假日表清單')
  const catalogBody = await catalogResponse.json()
  const distribution = catalogBody?.result?.distribution
  if (!catalogBody?.success || !Array.isArray(distribution)) throw new Error('政府假日表清單格式有誤')
  const result = []
  for (const year of years) {
    const title = `${year - 1911}年中華民國政府行政機關辦公日曆表`
    const resource = distribution.find((row) => row.resourceDescription === title && row.resourceFormat === 'CSV')
    if (!resource) {
      result.push({ year, status: 'unpublished' })
      continue
    }
    const url = new URL(resource.resourceDownloadUrl)
    if (url.origin !== 'https://www.dgpa.gov.tw') throw new Error('假日表下載網址有誤')
    const response = await read(url, { redirect: 'error', signal: AbortSignal.timeout(10000) })
    if (!response.ok) throw new Error('暫時下載不到政府假日表')
    const rows = parseCalendar(await response.text(), year)
    await upsert(rows)
    result.push({ year, status: 'imported', days: rows.length })
  }
  return result
}
