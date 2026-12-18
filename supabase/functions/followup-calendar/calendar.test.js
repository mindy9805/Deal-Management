import { test } from 'node:test'
import assert from 'node:assert/strict'
import { importCalendar, parseCalendar } from './calendar.js'

function officialCsv(year) {
  const rows = ['西元日期,星期,是否放假,備註']
  for (const day = new Date(Date.UTC(year, 0, 1)); day.getUTCFullYear() === year; day.setUTCDate(day.getUTCDate() + 1)) {
    const date = day.toISOString().slice(0, 10).replaceAll('-', '')
    rows.push(`${date},五,${date.endsWith('1009') ? '2,"補假,國慶日"' : '0,'}`)
  }
  return '\ufeff' + rows.join('\r\n') + '\r\n'
}

test('FUP-05：日曆完整才匯入，支援 BOM、引號與閏日', () => {
  const rows = parseCalendar(officialCsv(2028), 2028)
  assert.equal(rows.length, 366)
  assert.ok(rows.some((row) => row.date === '2028-02-29'))
  assert.deepEqual(rows.find((row) => row.date === '2028-10-09'), { date: '2028-10-09', weekday: '五', is_holiday: 2, note: '補假,國慶日', source_year: 2028 })
  assert.throws(() => parseCalendar(officialCsv(2028).replace(/^20280102.*\r\n/m, ''), 2028))
})

test('FUP-05：挑官方辦公日曆，反覆匯入使用同一組日期，未公布年度保留舊表', async () => {
  const csv = 'https://www.dgpa.gov.tw/FileConversion?file=sample.csv'
  const read = async (url) => String(url).includes('data.gov.tw')
    ? Response.json({ success: true, result: { distribution: [{ resourceDescription: '115年中華民國政府行政機關辦公日曆表', resourceFormat: 'CSV', resourceDownloadUrl: csv }] } })
    : new Response(officialCsv(2026))
  const saved = new Map()
  const upsert = (rows) => rows.forEach((row) => saved.set(row.date, row))
  await importCalendar([2026, 2027], { read, upsert })
  const results = await importCalendar([2026, 2027], { read, upsert })
  assert.equal(saved.size, 365)
  assert.deepEqual(results.map(({ status }) => status), ['imported', 'unpublished'])
})
