// 公式解譯器（CALC-04、CALC-03、CALC-09；設計 AC-5）。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { parseFormula } from './parser.js'
import { fromNumber, toDisplay } from './decimal.js'
import { CalcError, dayNumber, evaluate, num, str } from './evaluate.js'

const n = (x) => num(fromNumber(x))
function calc(formula, scope = {}) {
  const p = parseFormula(formula)
  assert.equal(p.ok, true, `解析失敗：${formula}`)
  const v = evaluate(p.ast, scope)
  if (v.kind === 'num') return toDisplay(v.r)
  if (v.kind === 'str') return v.s
  return v.b
}
const fails = (formula, scope, pattern) => {
  const p = parseFormula(formula)
  assert.equal(p.ok, true, `解析失敗：${formula}`)
  assert.throws(() => evaluate(p.ast, scope), (e) => e instanceof CalcError && pattern.test(e.reason), formula)
}

test('四則運算與括號，用分數精確計算（CALC-03）', () => {
  assert.equal(calc('(a + b) * 0.15', { a: n(100), b: n(20) }), '18')
  assert.equal(calc('0.1 + 0.2'), '0.3')
  assert.equal(calc('-3 + 10 / 4'), '-0.5')
  assert.equal(calc('guests / 100 * staff_per_100', { guests: n(180), staff_per_100: n(2) }), '3.6')
})

test('§4 的函數：ceil、round、if（可巢狀）、days_between', () => {
  assert.equal(calc('ceil(4.2)'), '5')
  assert.equal(calc('round(4.5)'), '5')
  assert.equal(calc('if(outdoor == 1, 1.1, 1)', { outdoor: n(0) }), '1')
  assert.equal(calc('if(guests <= 200, 1, if(guests <= 800, 2, 3))', { guests: n(180) }), '1')
  assert.equal(calc('if(guests <= 200, 1, if(guests <= 800, 2, 3))', { guests: n(801) }), '3')
  assert.equal(calc('days_between(start_date, target_finish_date)', { start_date: str('2026-11-02'), target_finish_date: str('2026-12-01') }), '29')
  assert.equal(calc('days_between(a, b)', { a: str('2026-12-31'), b: str('2027-01-01') }), '1')
  assert.equal(calc('days_between(a, b)', { a: str('2028-03-01'), b: str('2028-02-28') }), '-2') // 閏年
})

test('文字只能用 == 或 != 和文字比（§4 例：material_grade == "中"）', () => {
  assert.equal(calc('if(material_grade == "中", 1.3, 1)', { material_grade: str('中') }), '1.3')
  assert.equal(calc('if(material_grade != "中", 1.3, 1)', { material_grade: str('中') }), '1')
  fails('if(material_grade < "中", 1, 2)', { material_grade: str('高') }, /兩邊都是文字/)
  fails('if(material_grade == 1, 1, 2)', { material_grade: str('高') }, /兩邊要都是數字/)
  fails('material_grade + 1', { material_grade: str('高') }, /要是數字/)
})

test('if 只算成立或不成立的那一邊：沒走到的那邊就算除以 0 也不影響', () => {
  assert.equal(calc('if(x > 0, 10 / x, 1 / 0)', { x: n(2) }), '5')
  assert.equal(calc('if(need_stage, 100, 0)', { need_stage: n(1) }), '100') // 是否型 1／0 可以當條件
  fails('if(name, 1, 2)', { name: str('文字') }, /if 的條件/)
})

test('算不出來就丟 CalcError：除以 0、找不到代碼、不是日期（CALC-09）', () => {
  fails('10 / (a - a)', { a: n(3) }, /除以 0/)
  fails('a + b', { a: n(1) }, /找不到代碼「b」/)
  fails('days_between(a, b)', { a: str('2026-02-30'), b: str('2026-03-01') }, /要是日期/)
  fails('days_between(a, b)', { a: n(1), b: str('2026-03-01') }, /要是日期/)
  fails('ceil(x)', { x: str('3') }, /要是數字/)
})

test('日期換算：不是真的日期就不算', () => {
  assert.equal(dayNumber('1970-01-02'), 1)
  assert.equal(dayNumber('2026-02-29'), null)
  assert.equal(dayNumber('2026-1-5'), null)
  assert.equal(dayNumber(20260105), null)
})

test('解譯器不執行任意程式碼：原始碼沒有 eval、new Function、動態 import（CALC-04）', () => {
  for (const file of ['./evaluate.js', './decimal.js']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /\beval\s*\(|new\s+Function|\bimport\s*\(/, file)
  }
})
