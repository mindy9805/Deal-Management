// 產業設定檔的結構與公式檢查測試（CORE-01、CALC-04、CALC-09；設計 R-10、INV-10、AC-10）。執行：node --test
// 這裡用自己編的小設定檔（代碼、數字都是範例），不放真設定檔的內容；真檔案的測試在 config-files.test.js。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseConfigBook, CONFIG_SHEETS, cellText, configNameOf } from './config-book.js'

const rows = (list, first = 1) => list.map((values, i) => ({ row: first + i, values }))

// 範例設定檔：七個分頁都有，第 1 列是標題（範圍項目第 1 列是說明、第 2 列是標題）
function sampleBook() {
  return {
    說明: rows([['範例設定檔，只給測試用']]),
    需求欄位: rows([
      ['欄位代碼', '欄位名稱', '共通維度', '型別', '單位', '選項', '必填', '線索三要素', '說明'],
      ['contact', '窗口', '基本', '文字', null, null, '是', '窗口', null],
      ['start_date', '開始日', '時間', '日期', null, null, '是', '啟動時間', null],
      ['budget', '預算', '預算', '數字', '元', null, '否', '預算', null],
      ['area', '面積', '規模', '數字', '平方公尺', null, '是', null, '未提及填 1'],
      ['grade', '等級', '品質標準', '選項', null, '一般/進階', '否', '', null],
    ]),
    試算參數: rows([
      ['參數代碼', '參數名稱', '數值', '單位', '說明'],
      ['unit_cost', '單價', '120', '元', null],
      ['extra_rate', '加成', 0.25, null, '數字格'],
    ]),
    衍生計算: rows([
      ['代碼', '名稱', '公式'],
      ['area_cost', '面積成本', 'area * unit_cost'],
    ]),
    計價項目: rows([
      ['項目代碼', '項目名稱', '類別', '金額公式（四捨五入到元）'],
      ['base_fee', '基本費', '人力', 'round(area_cost * (1 + extra_rate))'],
      ['setup_fee', '前置費', '前置', 'if(grade == "進階", 500, 200)'],
    ]),
    範圍項目: rows([
      ['範圍項目的說明列'],
      ['項目', '條件', '條件成立時', '條件不成立時'],
      ['基本服務', 1, '包含', null],
      ['大面積加派人力', 'area > 50', '包含', '不包含'],
    ]),
    提醒設定: rows([
      ['代碼', '名稱', '數值', '單位'],
      ['remind_days', '提醒天數', '3', '天'],
    ]),
  }
}

// 改一格：分頁、第幾列（檔案的列號）、第幾欄（A＝0）
function setCell(book, sheet, row, col, value) {
  book[sheet].find((r) => r.row === row).values[col] = value
  return book
}
const find = (errors, sheet, row) => errors.find((e) => e.sheet === sheet && e.row === row)

test('七個分頁都對：通過，內容照分頁整理，列號照檔案', () => {
  const r = parseConfigBook(sampleBook())
  assert.deepEqual(r.errors, [])
  assert.equal(r.ok, true)
  assert.deepEqual(r.content.notes, ['範例設定檔，只給測試用'])
  assert.deepEqual(r.content.fields.map((f) => [f.row, f.code, f.type, f.required, f.lead_key]), [
    [2, 'contact', '文字', true, '窗口'],
    [3, 'start_date', '日期', true, '啟動時間'],
    [4, 'budget', '數字', false, '預算'],
    [5, 'area', '數字', true, ''],
    [6, 'grade', '選項', false, ''],
  ])
  assert.equal(r.content.fields[3].note, '未提及填 1')
  // 試算參數的數值存成文字，不經過浮點（CALC-03）；Excel 的數字格也接受
  assert.deepEqual(r.content.params.map((p) => [p.row, p.code, p.value]), [[2, 'unit_cost', '120'], [3, 'extra_rate', '0.25']])
  assert.deepEqual(r.content.derived, [{ row: 2, code: 'area_cost', name: '面積成本', formula: 'area * unit_cost' }])
  assert.deepEqual(r.content.items.map((i) => [i.row, i.code, i.category]), [[2, 'base_fee', '人力'], [3, 'setup_fee', '前置']])
  assert.deepEqual(r.content.scope.map((s) => [s.row, s.item, s.condition, s.when_true, s.when_false]), [
    [3, '基本服務', '1', '包含', ''],
    [4, '大面積加派人力', 'area > 50', '包含', '不包含'],
  ])
  assert.deepEqual(r.content.reminders, [{ row: 2, code: 'remind_days', name: '提醒天數', value: '3', unit: '天' }])
})

test('空白列略過，列號還是照檔案', () => {
  const book = sampleBook()
  book.試算參數.splice(2, 0, { row: 3, values: [null, null, null] })
  book.試算參數[3].row = 4
  const r = parseConfigBook(book)
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.content.params.map((p) => p.row), [2, 4])
})

test('少了分頁 → 擋下，說缺哪一頁', () => {
  const book = sampleBook()
  delete book.提醒設定
  const r = parseConfigBook(book)
  assert.equal(r.ok, false)
  assert.equal(r.content, null)
  const e = r.errors.find((x) => x.sheet === '提醒設定')
  assert.match(e.reason, /缺少分頁/)
})

test('七個分頁的名稱固定', () => {
  assert.deepEqual(CONFIG_SHEETS, ['說明', '需求欄位', '試算參數', '衍生計算', '計價項目', '範圍項目', '提醒設定'])
})

test('標題列被改 → 擋下，指出分頁與欄名', () => {
  const r = parseConfigBook(setCell(sampleBook(), '需求欄位', 1, 1, '名稱'))
  assert.equal(r.ok, false)
  const e = r.errors.find((x) => x.sheet === '需求欄位')
  assert.equal(e.field, '標題列')
  assert.match(e.reason, /欄位代碼、欄位名稱、共通維度/)
})

test('型別、必填、線索三要素的值不合法 → 各自擋下，列出列號', () => {
  const book = sampleBook()
  setCell(book, '需求欄位', 2, 3, '金額')
  setCell(book, '需求欄位', 3, 6, '要')
  setCell(book, '需求欄位', 4, 7, '價格')
  const r = parseConfigBook(book)
  assert.equal(find(r.errors, '需求欄位', 2).field, '型別')
  assert.equal(find(r.errors, '需求欄位', 2).step, 'structure')
  assert.equal(find(r.errors, '需求欄位', 3).field, '必填')
  assert.equal(find(r.errors, '需求欄位', 4).field, '線索三要素')
  assert.equal(r.errors.length, 3, '三個錯誤都要列出來，不是只列第一個')
})

test('試算參數、提醒設定的數值不是數字 → 擋下', () => {
  const book = sampleBook()
  setCell(book, '試算參數', 2, 2, '一百二')
  setCell(book, '提醒設定', 2, 2, '')
  const r = parseConfigBook(book)
  assert.equal(find(r.errors, '試算參數', 2).field, '數值')
  assert.equal(find(r.errors, '提醒設定', 2).field, '數值')
})

test('代碼重複（需求欄位、試算參數、衍生、項目共用同一組代碼）→ 擋下後面那一列', () => {
  const r = parseConfigBook(setCell(sampleBook(), '試算參數', 3, 0, 'area'))
  const e = find(r.errors, '試算參數', 3)
  assert.equal(e.field, '代碼')
  assert.match(e.reason, /area.*重複/)
})

test('代碼不是英文、數字、底線 → 擋下（公式認不得）', () => {
  const r = parseConfigBook(setCell(sampleBook(), '需求欄位', 5, 0, '面積'))
  assert.equal(find(r.errors, '需求欄位', 5).field, '代碼')
})

test('必填的格子空白 → 擋下（名稱、公式、類別、範圍條件）', () => {
  const book = sampleBook()
  setCell(book, '衍生計算', 2, 2, null)
  setCell(book, '計價項目', 2, 2, ' ')
  setCell(book, '範圍項目', 3, 1, null)
  setCell(book, '需求欄位', 6, 1, null)
  const r = parseConfigBook(book)
  assert.equal(find(r.errors, '衍生計算', 2).field, '公式')
  assert.equal(find(r.errors, '計價項目', 2).field, '類別')
  assert.equal(find(r.errors, '範圍項目', 3).field, '條件')
  assert.equal(find(r.errors, '需求欄位', 6).field, '欄位名稱')
})

test('公式用到 §4 沒有的函數 → 擋下，寫分頁、列號、原因、怎麼改（CALC-04、AC-10）', () => {
  const r = parseConfigBook(setCell(sampleBook(), '計價項目', 2, 3, 'max(area_cost, 100)'))
  assert.equal(r.ok, false)
  assert.equal(r.content, null)
  const e = find(r.errors, '計價項目', 2)
  assert.equal(e.field, '金額公式')
  assert.match(e.reason, /不支援的函數「max」/)
  assert.match(e.suggestion, /§4/)
  assert.equal(e.step, 'formula')
})

test('公式引用還沒定義的代碼 → 擋下（CALC-09，由上而下）', () => {
  const r = parseConfigBook(setCell(sampleBook(), '衍生計算', 2, 2, 'area * unit_cost + later_code'))
  assert.match(find(r.errors, '衍生計算', 2).reason, /later_code/)
})

test('範圍項目的條件寫錯 → 擋下', () => {
  const r = parseConfigBook(setCell(sampleBook(), '範圍項目', 4, 1, 'area >'))
  assert.equal(find(r.errors, '範圍項目', 4).field, '條件')
})

test('範圍項目「條件成立時／不成立時」只能是包含、不包含或空白', () => {
  const r = parseConfigBook(setCell(sampleBook(), '範圍項目', 4, 3, '另計'))
  assert.equal(find(r.errors, '範圍項目', 4).field, '條件不成立時')
})

test('結構有錯時，公式照樣檢查，一次列出全部錯誤', () => {
  const book = sampleBook()
  setCell(book, '需求欄位', 2, 3, '金額')
  setCell(book, '計價項目', 3, 3, 'max(1, 2)')
  const r = parseConfigBook(book)
  assert.ok(find(r.errors, '需求欄位', 2))
  assert.ok(find(r.errors, '計價項目', 3))
})

test('不是七個分頁的活頁簿（例如試用客戶設定）→ 擋下並說明', () => {
  const r = parseConfigBook({ 客戶: rows([['客戶代碼']]), 人員: rows([['客戶代碼']]) })
  assert.equal(r.ok, false)
  assert.equal(r.errors.filter((e) => /缺少分頁/.test(e.reason)).length, 7)
})

test('Excel 數字格轉成文字：去掉浮點尾數、不用科學記號（CALC-03 參數存文字）', () => {
  assert.equal(cellText(0.07000000000000001), '0.07')
  assert.equal(cellText(0.1 + 0.2), '0.3')
  assert.equal(cellText(25), '25')
  assert.equal(cellText(-1.5), '-1.5')
  assert.equal(cellText(1e-7), '0.0000001')
  assert.equal(cellText(0), '0')
  assert.equal(cellText(' 文字 '), '文字')
  assert.equal(cellText(true), 'true')
})

test('設定名稱：去掉 .xlsx 與前後空白，帶不帶副檔名都是同一份（CORE-01；試用客戶設定的「產業設定檔」欄帶 .xlsx）', () => {
  assert.equal(configNameOf('設定甲.xlsx'), '設定甲')
  assert.equal(configNameOf('設定甲'), '設定甲')
  assert.equal(configNameOf(' 設定甲.XLSX '), '設定甲')
  assert.equal(configNameOf('設定甲.xlsx.bak'), '設定甲.xlsx.bak') // 只去掉結尾的 .xlsx
  assert.equal(configNameOf(null), '')
  assert.equal(configNameOf(undefined), '')
})
