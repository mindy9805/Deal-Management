// format.js 的測試。執行：node --test src/lib/
// 只測「顯示」：把資料轉成畫面上的文字，不做任何計算（CORE-03）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dateFull, dateShort, dateShortWeek, dateTime, money } from './format.js'

test('money：千分位', () => {
  assert.equal(money(80880), '80,880')
  assert.equal(money(1234567), '1,234,567')
  assert.equal(money(0), '0')
})

test('money：沒有值時顯示空字串，不顯示 NaN', () => {
  assert.equal(money(null), '')
  assert.equal(money(undefined), '')
})

test('dateFull：YYYY/MM/DD（星期）', () => {
  assert.equal(dateFull('2026-10-14'), '2026/10/14（三）')
  assert.equal(dateFull('2026-01-05'), '2026/01/05（一）')
})

test('dateShort、dateShortWeek：月/日', () => {
  assert.equal(dateShort('2026-10-14'), '10/14')
  assert.equal(dateShort('2026-01-05'), '1/5')
  assert.equal(dateShortWeek('2026-10-14'), '10/14（三）')
})

test('dateTime：月/日 時:分', () => {
  assert.equal(dateTime('2026-10-14T09:30'), '10/14 09:30')
  assert.equal(dateTime('2026-10-14T09:30:00+08:00'), '10/14 09:30')
})

test('日期照字面顯示，不受時區影響（凌晨的時間不會變前一天）', () => {
  assert.equal(dateShort('2026-10-14T00:30:00+08:00'), '10/14')
  assert.equal(dateFull('2026-10-14T00:30:00+08:00'), '2026/10/14（三）')
})

test('帶時區的時間（資料庫常回傳 UTC）換成台灣時間顯示', () => {
  assert.equal(dateTime('2026-10-13T16:30:00+00:00'), '10/14 00:30')
  assert.equal(dateTime('2026-10-13T16:30:00Z'), '10/14 00:30')
  assert.equal(dateShort('2026-10-13T16:30:00Z'), '10/14')
  assert.equal(dateFull('2026-10-13T16:30:00.123456+00:00'), '2026/10/14（三）')
})

test('dateTime：只有日期時不留多餘空白', () => {
  assert.equal(dateTime('2026-10-14'), '10/14')
})

test('money：不捨去小數，不是數字時顯示空字串', () => {
  assert.equal(money(1234.56789), '1,234.56789')
  assert.equal(money(NaN), '')
  assert.equal(money('abc'), '')
})

test('日期沒有值時顯示空字串', () => {
  assert.equal(dateFull(''), '')
  assert.equal(dateShort(null), '')
  assert.equal(dateTime(undefined), '')
})
