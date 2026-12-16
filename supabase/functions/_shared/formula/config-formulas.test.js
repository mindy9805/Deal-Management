// 用三份真的產業設定檔檢查解析器（CALC-04、CORE-01；設計 AC-10 的解析器部分）。執行：node --test
// 設定檔在 _private/設定檔/，只在組員電腦、不進 repo（TECH-03）；找不到就跳過。
// 這裡只讀檔、不印出內容。讀 xlsx 的小工具在 tests/helpers/read-xlsx.js。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkFormulaRows } from './parser.js'
import { readXlsx } from '../../../../tests/helpers/read-xlsx.js'

const dir = fileURLToPath(new URL('../../../../_private/設定檔/', import.meta.url))
const FILES = ['產業設定_客服委外.xlsx', '產業設定_活動製作.xlsx', '產業設定_裝潢.xlsx']
const missing = FILES.filter((f) => !existsSync(join(dir, f)))
const skip = missing.length ? '沒有 _private/設定檔/（只在組員電腦）' : false

// 依試算說明 §2 的順序：需求欄位、試算參數 → 衍生計算（由上而下）→ 計價項目（由上而下）；範圍項目的條件最後檢查
function formulaRows(book) {
  const body = (name) => book[name].filter((r) => r.row > 1)
  const known = [...body('需求欄位'), ...body('試算參數')].map((r) => r.cells.A).filter(Boolean)
  const rows = [
    ...body('衍生計算').map((r) => ({ sheet: '衍生計算', row: r.row, code: r.cells.A, formula: r.cells.C })),
    ...body('計價項目').map((r) => ({ sheet: '計價項目', row: r.row, code: r.cells.D === undefined ? undefined : r.cells.A, formula: r.cells.D })),
    // 範圍項目：第 1 列是說明、第 2 列是標題
    ...book['範圍項目'].filter((r) => r.row > 2).map((r) => ({ sheet: '範圍項目', row: r.row, formula: r.cells.B })),
  ].filter((r) => r.formula !== undefined)
  return { known, rows }
}

for (const file of FILES) {
  test(`${file}：全部公式都只用 §4 的寫法，用到的代碼都已定義`, { skip }, () => {
    const { known, rows } = formulaRows(readXlsx(join(dir, file)))
    for (const sheet of ['衍生計算', '計價項目', '範圍項目']) {
      const n = rows.filter((r) => r.sheet === sheet).length
      assert.ok(n >= 3, `${sheet} 只讀到 ${n} 個公式，讀檔可能有問題`)
    }
    assert.ok(known.length >= 10, `需求欄位與試算參數只讀到 ${known.length} 個代碼，讀檔可能有問題`)
    // 還原後應該看得到中文（例如文字值），確認沒有留下 &# 代碼
    assert.ok(rows.every((r) => !String(r.formula).includes('&#')), '公式裡還有沒還原的 &# 代碼')
    assert.deepEqual(checkFormulaRows(rows, known), [])
  })
}

test('把活動製作的一個公式改成用 max( → 被擋下，指出分頁與列號（設計 AC-10）', { skip }, () => {
  const { known, rows } = formulaRows(readXlsx(join(dir, '產業設定_活動製作.xlsx')))
  const i = rows.findIndex((r) => r.sheet === '計價項目')
  const target = rows[i]
  const changed = rows.map((r, j) => (j === i ? { ...r, formula: `max(${r.formula}, 0)` } : r))
  const errors = checkFormulaRows(changed, known)
  const hit = errors.find((e) => e.sheet === '計價項目' && e.row === target.row)
  assert.ok(hit, '改過的那一列沒有被擋下')
  assert.match(hit.reason, /不支援的函數「max」/)
})
