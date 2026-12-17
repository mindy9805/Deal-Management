// 換算數字的測試（REQ-07～REQ-10、CALC-03；設計 R-3）。只用虛構的說法，不放素材原文。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseNumber } from './numbers.js'

const f = (unit, conv) => ({ type: '數字', unit, conv })
const ok = (text, field, value, approx = false) => {
  const r = parseNumber(text, field)
  assert.deepEqual({ ok: r.ok, value: r.value, approx: r.approx }, { ok: true, value, approx }, `「${text}」`)
}

test('阿拉伯數字、千分位、全形數字（REQ-07）', () => {
  ok('100 通', f('通'), 100)
  ok('1,200 人', f('人'), 1200)
  ok('１５０ 人', f('人'), 150)
  ok('3.5 分鐘', f('分鐘'), 3.5)
})

test('國字數字：十、百、千、兩、省略單位的尾數（REQ-07）', () => {
  ok('十通', f('通'), 10)
  ok('十五通', f('通'), 15)
  ok('二十五坪', f('坪'), 25)
  ok('兩百人', f('人'), 200)
  ok('一百一十人', f('人'), 110)
  ok('三百五十人', f('人'), 350)
  ok('一千二', f('人'), 1200)
  ok('一千零五', f('人'), 1005)
})

test('萬：阿拉伯數字與國字都認得，金額換成元（REQ-07）', () => {
  ok('150 萬', f('元'), 1500000)
  ok('6 萬元', f('元'), 60000)
  ok('新台幣 600 萬元（未稅）', f('元'), 6000000)
  ok('一千七百萬', f('元'), 17000000)
  ok('二十六萬', f('元'), 260000)
  ok('一百二十萬', f('元'), 1200000)
  ok('1.5 萬', f('元'), 15000)
  ok('1,500,000 元', f('元'), 1500000)
})

test('「大概、左右、上下、差不多、約」標約；「以內」是上限，不標約（REQ-08）', () => {
  ok('大概 20 則', f('則'), 20, true)
  ok('一千七百萬左右', f('元'), 17000000, true)
  ok('三百五十人上下', f('人'), 350, true)
  ok('差不多十通', f('通'), 10, true)
  ok('約 150 人', f('人'), 150, true)
  ok('一千二上下', f('人'), 1200, true)
  ok('二十六萬以內', f('元'), 260000, false)
  ok('一百一十萬以內，未稅', f('元'), 1100000, false)
})

test('年換成月：單位是月的欄位才換（REQ-09）', () => {
  ok('一年', f('月'), 12)
  ok('兩年', f('月'), 24)
  ok('一年半', f('月'), 18)
  ok('12 個月', f('月'), 12)
  ok('6 個月', f('月'), 6)
  // 單位不是月的欄位不套用
  assert.equal(parseNumber('一年', f('人')).value, 1)
})

test('幾成幾：單位是 % 的欄位（REQ-09）', () => {
  ok('九成', f('%'), 90)
  ok('八成五', f('%'), 85)
  ok('至少九成', f('%'), 90)
  ok('85%', f('%'), 85)
  ok('大概八成', f('%'), 80, true)
})

test('單位換算：說明欄寫的換算與四捨五入到整數（REQ-10、CALC-03）', () => {
  const ping = f('坪', { from: '坪', to: '平方公尺', factor: '3.3058' })
  ok('115 平方公尺', ping, 35)
  ok('一百一十五平方公尺', ping, 35)
  ok('35 坪', ping, 35)
  ok('大概三十五坪左右', ping, 35, true)
  // 0.5 一律進位：9 ÷ 2 = 4.5 → 5（不是銀行家的 4）
  ok('9 平方公尺', f('坪', { from: '坪', to: '平方公尺', factor: '2' }), 5)
  // 沒有換算設定的欄位，不認得的單位就看不懂，不亂換
  assert.equal(parseNumber('115 平方公尺', f('坪')).ok, false)
})

test('個半天：前一天下午＝1、前一天整天＝2、當天＝0；用單位判斷，不看欄位代碼（REQ-10）', () => {
  const half = { type: '數字', unit: '個半天' }
  ok('前一天整天', half, 2)
  ok('前一天下午', half, 1)
  ok('前一天上午', half, 1)
  ok('當天', half, 0)
  ok('當天早上進場', half, 0)
  ok('2 個半天', half, 2)
  ok('兩個半天', half, 2)
})

test('看不懂就回 ok:false，留空請業務填，不猜（REQ-10）', () => {
  for (const t of ['很多', '視情況', '', '再問老闆']) {
    const r = parseNumber(t, f('人'))
    assert.equal(r.ok, false, `「${t}」`)
    assert.equal(r.value, null)
  }
})

test('同樣輸入每次結果一樣（NFR-01）', () => {
  const a = parseNumber('大概二十坪', f('坪'))
  const b = parseNumber('大概二十坪', f('坪'))
  assert.deepEqual(a, b)
})
