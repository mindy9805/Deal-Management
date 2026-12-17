// 精確計算與 0.5 進位（CALC-03；設計 AC-4）。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { add, ceil, CalcError, cmp, div, fromInt, fromNumber, fromText, mul, round, sub, toDisplay, toFixed, toSafeInteger, toTruncated } from './decimal.js'

const t = fromText
const int = (a) => toSafeInteger(a)

test('0.1 + 0.2 剛好等於 0.3，沒有浮點誤差（CALC-03）', () => {
  assert.equal(cmp(add(t('0.1'), t('0.2')), t('0.3')), 0)
  assert.notEqual(0.1 + 0.2, 0.3) // 對照：一般小數算會錯
})

test('round 一律 0.5 進位，不用銀行家捨入（CALC-03、試算說明 §4）', () => {
  assert.equal(int(round(t('4.5'))), 5)
  assert.equal(int(round(t('5.5'))), 6)
  assert.equal(int(round(t('2.5'))), 3)
  assert.equal(int(round(t('73312.5'))), 73313)
  assert.equal(int(round(t('4.4999'))), 4)
  assert.equal(int(round(t('-2.5'))), -3) // 負數照絕對值進位（設計 R-3，假設）
  assert.equal(int(round(t('-2.4'))), -2)
})

test('round(1.005 × 100) ＝ 101；用一般小數算會得到 100（設計 AC-4）', () => {
  assert.equal(int(round(mul(t('1.005'), fromInt(100)))), 101)
  assert.equal(Math.round(1.005 * 100), 100) // 對照：浮點誤差少 1
})

test('ceil 無條件進位到整數（試算說明 §4）', () => {
  assert.equal(int(ceil(t('4.2'))), 5)
  assert.equal(int(ceil(t('4'))), 4)
  assert.equal(int(ceil(t('-4.2'))), -4)
  // 算例 A 的執行人員：ceil(180 ÷ 100 × 2) ＝ 4
  assert.equal(int(ceil(mul(div(fromInt(180), fromInt(100)), fromInt(2)))), 4)
})

test('除以 0 是試算錯誤（CALC-09）', () => {
  assert.throws(() => div(fromInt(1), fromInt(0)), CalcError)
})

test('數字的寫法：整數、小數可以；1e3、千分位、NaN 不行', () => {
  assert.equal(cmp(fromNumber(0.5), t('0.5')), 0)
  assert.equal(cmp(fromNumber(180), fromInt(180)), 0)
  assert.equal(cmp(t('-0.25'), sub(fromInt(0), t('0.25'))), 0)
  for (const bad of ['1e3', '1,000', '', 'abc', '.5']) assert.throws(() => fromText(bad), CalcError, bad)
  for (const bad of [NaN, Infinity, 1e21, 1e-7]) assert.throws(() => fromNumber(bad), CalcError, String(bad))
})

test('顯示與存檔用的文字：四捨五入、捨去、去掉多餘的 0', () => {
  assert.equal(toFixed(t('30'), 1), '30.0')
  assert.equal(toFixed(t('14.95'), 1), '15.0')
  assert.equal(toFixed(div(fromInt(1), fromInt(3)), 4), '0.3333')
  assert.equal(toTruncated(div(fromInt(2), fromInt(3)), 4), '0.6666')
  assert.equal(toTruncated(t('0.3'), 20), '0.30000000000000000000')
  assert.equal(toDisplay(t('1.30')), '1.3')
  assert.equal(toDisplay(fromInt(29)), '29')
  assert.equal(toDisplay(div(fromInt(2), fromInt(3)), 4), '0.6667')
})

test('金額轉回整數：不是整數或太大就算錯，不默默失真', () => {
  assert.throws(() => toSafeInteger(t('1.5')), CalcError)
  assert.throws(() => toSafeInteger(fromText('9007199254740993')), CalcError)
  assert.equal(toSafeInteger(fromText('9007199254740991')), Number.MAX_SAFE_INTEGER)
})
