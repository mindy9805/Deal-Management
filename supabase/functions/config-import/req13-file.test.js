// REQ-13 版客服委外設定檔的檢查（設計「REQ-13 要改的格子」、AC-10、AC-14；REQ-13、CORE-01）。執行：node --test
// REQ-13 只改設定檔、不改程式（CORE-01）：這裡只確認檔案改對了、而且匯入檢查會過。
// 檔案只在組員電腦、不進 repo（TECH-03）；沒有 _private/設定檔/ 就跳過。只讀檔、不印出內容。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readXlsx, toBook } from '../../../tests/helpers/read-xlsx.js'
import { CONFIG_SHEETS, cellText, parseConfigBook } from './config-book.js'
import { diffParams } from './params.js'

const dir = fileURLToPath(new URL('../../../_private/設定檔/', import.meta.url))
const ORIGINAL = '產業設定_客服委外.xlsx'
const REQ13 = '產業設定_客服委外_REQ-13.xlsx'
// 原檔在，才算在組員電腦上；這時 REQ-13 版不存在就要失敗（還沒做）
const skip = existsSync(join(dir, ORIGINAL)) ? false : '沒有 _private/設定檔/（只在組員電腦）'
const load = (file) => {
  assert.ok(existsSync(join(dir, file)), `找不到 _private/設定檔/${file}`)
  return toBook(readXlsx(join(dir, file)))
}

// 一列 → 去掉前後空白的文字陣列，尾端的空格子去掉（比內容，不比格式）
const rowText = (values) => {
  const t = values.map(cellText)
  while (t.length && t[t.length - 1] === '') t.pop()
  return t
}
// 分頁 → 每一列的文字（不含列號、略過整列空白）
const sheetText = (rows) => rows.map((r) => rowText(r.values)).filter((t) => t.length)

// 設計「REQ-13 要改的格子」的四處，照原檔推出 REQ-13 版應該長什麼樣子
function expectedFrom(original) {
  const sheets = Object.fromEntries(CONFIG_SHEETS.map((s) => [s, sheetText(original[s])]))

  // 需求欄位 1：peak_calls_per_hour 改欄位名稱與說明（其他格不變）
  const fields = sheets.需求欄位
  const calls = fields.findIndex((t) => t[0] === 'peak_calls_per_hour')
  assert.ok(calls > 0, '原檔找不到 peak_calls_per_hour')
  const header = fields[0]
  const col = (name) => header.indexOf(name)
  const callsRow = [...fields[calls]]
  while (callsRow.length < header.length) callsRow.push('')
  callsRow[col('欄位名稱')] = '尖峰每小時電話進線量'
  callsRow[col('說明')] = '只算電話；channel == "文字" 時填 0'
  fields[calls] = callsRow

  // 需求欄位 2：緊接在下面新增 peak_msgs_per_hour（必填，REQ-13 沒講比例時要列待補）
  const msgs = Object.assign(Array(header.length).fill(''), {
    [col('欄位代碼')]: 'peak_msgs_per_hour',
    [col('欄位名稱')]: '尖峰每小時訊息量',
    [col('共通維度')]: '規模',
    [col('型別')]: '數字',
    [col('單位')]: '則',
    [col('必填')]: '是',
    [col('說明')]: '只算文字；channel == "電話" 時填 0',
  })
  fields.splice(calls + 1, 0, msgs)

  // 衍生計算 3、4：seats 上面新增 peak_total；seats 改用 peak_total
  const derived = sheets.衍生計算
  const seats = derived.findIndex((t) => t[0] === 'seats')
  assert.ok(seats > 0, '原檔找不到 seats')
  derived[seats] = [derived[seats][0], derived[seats][1], 'ceil(peak_total * avg_handle_min / 60 / occupancy)']
  derived.splice(seats, 0, ['peak_total', '尖峰總量（電話＋文字）', 'peak_calls_per_hour + peak_msgs_per_hour'])

  for (const s of CONFIG_SHEETS) sheets[s] = sheets[s].map((t) => rowText(t))
  return sheets
}

test('原檔不動：客服委外原檔還是改之前的樣子（設計「REQ-13 要改的格子」）', { skip }, () => {
  const book = load(ORIGINAL)
  const codes = sheetText(book.需求欄位).map((t) => t[0])
  assert.ok(!codes.includes('peak_msgs_per_hour'), '原檔被改到了：已經有 peak_msgs_per_hour')
  const seats = sheetText(book.衍生計算).find((t) => t[0] === 'seats')
  assert.match(seats[2], /peak_calls_per_hour/, '原檔被改到了：seats 已經不用 peak_calls_per_hour')
})

test('REQ-13 版只改了四處，其他分頁、其他格子都和原檔一樣（AC-14；REQ-13、CORE-01）', { skip }, () => {
  const expected = expectedFrom(load(ORIGINAL))
  const actual = load(REQ13)
  assert.deepEqual(Object.keys(actual), Object.keys(load(ORIGINAL)), '分頁和原檔不一樣')
  for (const s of CONFIG_SHEETS) {
    assert.deepEqual(sheetText(actual[s]), expected[s], `「${s}」分頁和預期不同`)
  }
})

test('REQ-13 版匯入檢查通過：結構與公式都沒有錯誤（AC-10、AC-14；CALC-04）', { skip }, () => {
  const r = parseConfigBook(load(REQ13))
  assert.deepEqual(r.errors, [])
  assert.equal(r.ok, true)
})

test('REQ-13 版沒有改試算參數：匯入後直接生效，不用總經理覆核（PERM-04；設計 R-10）', { skip }, () => {
  const before = parseConfigBook(load(ORIGINAL)).content
  const after = parseConfigBook(load(REQ13)).content
  assert.deepEqual(diffParams(before.params, after.params), [])
})
