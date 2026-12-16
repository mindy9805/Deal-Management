// 公式解析器的測試（CALC-04、CORE-01；設計 AC-10 的解析器部分）。執行：node --test
// 只檢查語法、不計算。範例公式用假的代碼與數字，不照抄素材或設定檔（TECH-03）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { parseFormula, collectRefs, checkFormulaRows, SUPPORTED_FUNCTIONS } from './parser.js'

// 把語法樹寫成好比對的字串：(+ a (* b c))
function show(node) {
  switch (node.type) {
    case 'number': return node.raw
    case 'string': return JSON.stringify(node.value)
    case 'ref': return node.name
    case 'unary': return `(${node.op} ${show(node.arg)})`
    case 'binary': return `(${node.op} ${show(node.left)} ${show(node.right)})`
    case 'call': return `(${node.name} ${node.args.map(show).join(' ')})`
    default: throw new Error('不認得的節點 ' + node.type)
  }
}

function ok(text) {
  const r = parseFormula(text)
  assert.equal(r.ok, true, `「${text}」應該通過，卻被擋下：${r.error && r.error.reason}`)
  return show(r.ast)
}

function bad(text) {
  const r = parseFormula(text)
  assert.equal(r.ok, false, `「${text}」應該被擋下，卻通過了`)
  assert.equal(typeof r.error.reason, 'string')
  assert.equal(typeof r.error.pos, 'number')
  return r.error
}

// ---- §4 認得的寫法（CALC-04） ----

test('數字、代碼、文字', () => {
  assert.equal(ok('1'), '1')
  assert.equal(ok('0.75'), '0.75')
  assert.equal(ok('unit_price'), 'unit_price')
  assert.equal(ok('"中"'), '"中"')
})

test('數字保留原本的寫法，給步驟 5 做精確計算（CALC-03）', () => {
  const r = parseFormula('0.1 + 1.0')
  assert.equal(r.ast.left.raw, '0.1')
  assert.equal(r.ast.right.raw, '1.0')
})

test('四則運算：先乘除後加減、由左到右、括號優先', () => {
  assert.equal(ok('a + b * c'), '(+ a (* b c))')
  assert.equal(ok('a - b - c'), '(- (- a b) c)')
  assert.equal(ok('a / b / 60'), '(/ (/ a b) 60)')
  assert.equal(ok('(a + b) * 0.15'), '(* (+ a b) 0.15)')
  assert.equal(ok('a*b+c/d'), '(+ (* a b) (/ c d))')
})

test('負號（§4 的「-」）', () => {
  assert.equal(ok('-a'), '(- a)')
  assert.equal(ok('a * -0.5'), '(* a (- 0.5))')
})

test('六種比較', () => {
  for (const op of ['==', '!=', '<', '<=', '>', '>=']) {
    assert.equal(ok(`qty ${op} 50`), `(${op} qty 50)`)
  }
  assert.equal(ok('grade=="中"'), '(== grade "中")')
  assert.equal(ok('a + 1 > b * 2'), '(> (+ a 1) (* b 2))')
})

test('if 可以巢狀', () => {
  assert.equal(ok('if(qty <= 50, 1, if(qty <= 500, 2, 3))'), '(if (<= qty 50) 1 (if (<= qty 500) 2 3))')
  assert.equal(ok('if(kind=="甲", 1.0, if(kind=="乙", 2.0, 3.5))'), '(if (== kind "甲") 1.0 (if (== kind "乙") 2.0 3.5))')
  assert.equal(ok('flag * if(size == 1, p_s, p_l) * factor'), '(* (* flag (if (== size 1) p_s p_l)) factor)')
})

test('ceil、round、days_between', () => {
  assert.equal(ok('ceil(a * b / 60 / c)'), '(ceil (/ (/ (* a b) 60) c))')
  assert.equal(ok('round(4.5)'), '(round 4.5)')
  assert.equal(ok('days_between(start_day, end_day)'), '(days_between start_day end_day)')
})

test('支援的函數只有 if、ceil、round、days_between', () => {
  assert.deepEqual(Object.keys(SUPPORTED_FUNCTIONS).sort(), ['ceil', 'days_between', 'if', 'round'])
})

// ---- §4 以外的寫法一律擋下（CALC-04、CORE-01） ----

test('§4 沒有的函數被擋下，指出函數名稱', () => {
  const e = bad('max(a, b)')
  assert.match(e.reason, /不支援的函數「max」/)
  assert.equal(e.pos, 0)
  assert.match(bad('a + min(b, 1)').reason, /不支援的函數「min」/)
  assert.match(bad('IF(a == 1, 1, 2)').reason, /不支援的函數「IF」/)
  assert.match(bad('sum(a)').reason, /不支援的函數「sum」/)
})

test('函數的參數個數不對', () => {
  assert.match(bad('round(a, 2)').reason, /round 要 1 個參數/)
  assert.match(bad('ceil()').reason, /ceil 要 1 個參數/)
  assert.match(bad('if(a == 1, 2)').reason, /if 要 3 個參數/)
  assert.match(bad('days_between(a)').reason, /days_between 要 2 個參數/)
})

test('§4 沒有的符號被擋下，指出符號與位置', () => {
  const e = bad('a ^ 2')
  assert.match(e.reason, /不認得的符號「\^」/)
  assert.equal(e.pos, 2)
  for (const t of ['a % 2', 'a && b', 'a || b', 'a[0]', 'a; b', 'Math.max(1)', '`a`', 'a ? 1 : 2', '!a', '1.2.3']) {
    bad(t)
  }
})

test('單一個等號要改寫成 ==', () => {
  assert.match(bad('a = 1').reason, /「==」/)
})

test('全形符號擋下（常見的打字錯誤）', () => {
  bad('grade == “中”')
  bad('a ＊ b')
  bad('（a + b）')
})

test('文字少了結尾的雙引號', () => {
  assert.match(bad('grade == "中').reason, /雙引號/)
})

test('括號不成對', () => {
  assert.match(bad('(a + b').reason, /右括號/)
  bad('a + b)')
  bad('ceil(a')
})

test('公式是空的或不完整', () => {
  assert.match(bad('').reason, /空的/)
  assert.match(bad('   ').reason, /空的/)
  bad('a +')
  bad('* a')
  bad('a b')
  bad('if')
  bad('if(a == 1, , 2)')
})

test('比較不能連著寫', () => {
  assert.match(bad('a < b < c').reason, /比較/)
})

test('括號太深也不會讓程式當掉', () => {
  const deep = '('.repeat(5000) + 'a' + ')'.repeat(5000)
  bad(deep)
})

test('不是文字也不是數字的輸入回傳錯誤，不丟例外', () => {
  for (const v of [null, undefined, {}, Number.NaN]) {
    const r = parseFormula(v)
    assert.equal(r.ok, false)
  }
})

test('解析器不執行任意程式碼（CALC-04）', () => {
  const src = readFileSync(new URL('./parser.js', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /\beval\s*\(|new\s+Function|\bFunction\s*\(|\bimport\s*\(/)
})

// ---- 用到的代碼（CALC-04、CALC-09） ----

test('collectRefs 列出用到的代碼，不含函數名稱，不重複', () => {
  const r = parseFormula('if(kind == "甲", p * qty, ceil(p * qty / 2)) + days_between(d1, d2)')
  assert.deepEqual(collectRefs(r.ast), ['kind', 'p', 'qty', 'd1', 'd2'])
})

test('checkFormulaRows：全部正確時回傳空陣列', () => {
  const rows = [
    { row: 2, code: 'size', formula: 'if(qty <= 50, 1, 2)' },
    { row: 3, code: 'staff', formula: 'ceil(qty / 100 * per_100)' },
    { row: 4, code: 'cost', formula: 'staff * daily * size' },
  ]
  assert.deepEqual(checkFormulaRows(rows, ['qty', 'per_100', 'daily']), [])
})

test('checkFormulaRows：用到還沒定義的代碼（含後面才定義、引用自己）', () => {
  const rows = [
    { row: 2, code: 'a', formula: 'b + 1' },
    { row: 3, code: 'b', formula: 'qty * 2' },
    { row: 4, code: 'c', formula: 'c + qty' },
    { row: 5, code: 'd', formula: 'nothing_here' },
  ]
  const errors = checkFormulaRows(rows, ['qty'])
  assert.deepEqual(errors.map((e) => e.row), [2, 4, 5])
  assert.match(errors[0].reason, /還沒定義的代碼「b」/)
  assert.match(errors[1].reason, /還沒定義的代碼「c」/)
  assert.match(errors[2].reason, /還沒定義的代碼「nothing_here」/)
})

test('checkFormulaRows：語法錯誤帶列號，而且一次列出全部錯誤', () => {
  const rows = [
    { row: 2, code: 'a', formula: 'max(qty, 1)' },
    { row: 3, code: 'b', formula: 'qty * 2' },
    { row: 4, code: 'c', formula: 'qty ^ 2' },
  ]
  const errors = checkFormulaRows(rows, ['qty'])
  assert.deepEqual(errors.map((e) => e.row), [2, 4])
  assert.match(errors[0].reason, /max/)
  assert.equal(errors[0].code, 'a')
})

test('checkFormulaRows：語法錯的那列不算定義成功，後面引用它也要列出', () => {
  const rows = [
    { row: 2, code: 'a', formula: 'max(qty, 1)' },
    { row: 3, code: 'b', formula: 'a * 2' },
  ]
  assert.deepEqual(checkFormulaRows(rows, ['qty']).map((e) => e.row), [2, 3])
})

test('checkFormulaRows：沒有代碼的列（範圍項目的條件）只檢查，不新增代碼', () => {
  const rows = [
    { row: 3, formula: '1' },
    { row: 4, formula: 'channel != "電話"' },
    { row: 5, formula: 'flag == 1' },
  ]
  const errors = checkFormulaRows(rows, ['channel'])
  assert.deepEqual(errors.map((e) => e.row), [5])
})

test('checkFormulaRows：公式格是數字（Excel 存成數字）也可以', () => {
  assert.deepEqual(checkFormulaRows([{ row: 3, formula: 1 }], []), [])
})

test('checkFormulaRows：代碼像 constructor、__proto__ 也只看清單', () => {
  const errors = checkFormulaRows([{ row: 2, code: 'x', formula: 'constructor + __proto__' }], [])
  assert.equal(errors.length, 1)
  assert.match(errors[0].reason, /「constructor」、「__proto__」/)
})

test('很長的公式回傳錯誤，不會讓檢查當掉（審查發現）', () => {
  const long = 'a' + ' + a'.repeat(20000)
  const r = parseFormula(long)
  assert.equal(r.ok, false)
  assert.match(r.error.reason, /太長/)
  const errors = checkFormulaRows([{ row: 2, code: 'x', formula: long }], ['a'])
  assert.equal(errors.length, 1)
  assert.match(errors[0].reason, /太長/)
})

test('一般長度的長公式仍然通過', () => {
  assert.equal(parseFormula('a' + ' + a'.repeat(200)).ok, true)
})

// Q-033-1 選 A（Hsuan，2026-12-16）：比較只能放在 if 的條件，或整個公式就是一個比較（範圍項目的條件）；
// 其他位置擋下，不把比較當數字用（CALC-04、CORE-01「不擴充解析器」）。
test('比較可以是整個公式或 if 的條件（外面多包括號也可以）', () => {
  assert.equal(ok('flag == 1'), '(== flag 1)')
  assert.equal(ok('(a < b)'), '(< a b)')
  assert.equal(ok('if((a < b), 1, 2)'), '(if (< a b) 1 2)')
  assert.equal(ok('if(a < b, 1, 2) < 3'), '(< (if (< a b) 1 2) 3)')
  assert.equal(ok('if(a < b, if(c >= d, 1, 2), 3)'), '(if (< a b) (if (>= c d) 1 2) 3)')
})

test('比較放在其他位置被擋下（Q-033-1 選 A）', () => {
  for (const t of ['(a < b) + 1', '(a < b) < c', 'a * (b == 1)', 'if(a < b, c == d, 2)', 'if(a < b, 1, c != d)',
    'ceil(a < b)', 'round(a == 1)', '-(a < b)', 'days_between(a < b, c)']) {
    assert.match(bad(t).reason, /比較.*只能放在 if 的條件/, t)
  }
  assert.equal(bad('(a < b) + 1').pos, 3)
})
