// 用 _private/設定檔/ 的真檔案跑匯入檢查（設計 AC-10、AC-11、AC-13）。執行：node --test
// 檔案只在組員電腦、不進 repo（TECH-03）；找不到就跳過。只讀檔、不印出內容。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readXlsx, toBook } from '../../../tests/helpers/read-xlsx.js'
import { parseConfigBook } from './config-book.js'
import { diffParams } from './params.js'
import { parseRoster } from './roster.js'

const dir = fileURLToPath(new URL('../../../_private/設定檔/', import.meta.url))
const CONFIGS = ['產業設定_客服委外.xlsx', '產業設定_活動製作.xlsx', '產業設定_裝潢.xlsx']
const ROSTER = '試用客戶設定.xlsx'
const skip = [...CONFIGS, ROSTER].some((f) => !existsSync(join(dir, f))) ? '沒有 _private/設定檔/（只在組員電腦）' : false
const load = (file) => toBook(readXlsx(join(dir, file)))

for (const file of CONFIGS) {
  test(`${file}：結構與公式檢查都通過（AC-10）`, { skip }, () => {
    const r = parseConfigBook(load(file))
    assert.deepEqual(r.errors, [])
    const c = r.content
    assert.ok(c.fields.length >= 10 && c.params.length >= 10, '需求欄位或試算參數讀太少，讀檔可能有問題')
    assert.ok(c.derived.length >= 3 && c.items.length >= 5 && c.scope.length >= 9 && c.reminders.length >= 3)
    assert.ok(c.notes.length >= 1)
  })
}

test('把活動製作的一個計價公式改成 max( → 擋下，指出分頁、列號、原因（AC-10）', { skip }, () => {
  const book = load('產業設定_活動製作.xlsx')
  const target = book.計價項目.find((r) => r.row > 1)
  target.values[3] = `max(${target.values[3]}, 0)`
  const r = parseConfigBook(book)
  assert.equal(r.ok, false)
  const e = r.errors.find((x) => x.sheet === '計價項目' && x.row === target.row)
  assert.ok(e, '改過的那一列沒有被擋下')
  assert.match(e.reason, /不支援的函數「max」/)
})

test('改一個試算參數 → 判斷有變動，只列那一個（AC-11）', { skip }, () => {
  const before = parseConfigBook(load('產業設定_活動製作.xlsx')).content
  const book = load('產業設定_活動製作.xlsx')
  const target = book.試算參數.find((r) => r.row > 1)
  target.values[2] = `${target.values[2]}1` // 數值後面多一位，值就不同
  const after = parseConfigBook(book).content
  const changes = diffParams(before.params, after.params)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].code, target.values[0])
  // 同一份檔案再匯入一次 → 沒有變動
  assert.deepEqual(diffParams(before.params, parseConfigBook(load('產業設定_活動製作.xlsx')).content.params), [])
})

test('試用客戶設定：每家只取自己的人，總經理略過，其他照職務帶入（AC-13）', { skip }, () => {
  const book = load(ROSTER)
  // 公司代碼從檔案本身讀，不寫在測試裡
  const header = book.人員.findIndex((r) => r.values.includes('客戶代碼'))
  const codes = [...new Set(book.人員.slice(header + 1).map((r) => r.values[0]).filter(Boolean))]
  assert.equal(codes.length, 3)
  let total = 0
  for (const code of codes) {
    const r = parseRoster(book, { clientCode: code, existing: [], selfEmail: null })
    assert.deepEqual(r.errors, [])
    assert.equal(r.skipped.length, 1, '每家一位總經理要略過')
    assert.ok(r.upserts.length >= 3)
    assert.ok(r.upserts.every((u) => ['sales', 'manager'].includes(u.system_role)))
    total += r.upserts.length + r.skipped.length
  }
  assert.equal(total, 15)
})

test('試用客戶設定：把一列職務改成「經理」（沒有系統角色欄）→ 擋下並列出列號（AC-13）', { skip }, () => {
  const book = load(ROSTER)
  const header = book.人員.findIndex((r) => r.values.includes('客戶代碼'))
  const target = book.人員[header + 1]
  const col = book.人員[header].values.indexOf('職務')
  target.values[col] = '經理'
  const r = parseRoster(book, { clientCode: target.values[0], existing: [], selfEmail: null })
  assert.equal(r.ok, false)
  assert.equal(r.errors[0].row, target.row)
})
