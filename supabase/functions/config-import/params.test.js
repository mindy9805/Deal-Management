// 試算參數變動判斷的測試（PERM-04、INV-10；設計 R-10 第 4 步、AC-11）。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { diffParams, normalizeDecimal } from './params.js'

const p = (code, value) => ({ row: 2, code, name: code, value, unit: '', note: '' })

test('數值寫法不同但相等，不算變動（0.10 和 0.1）', () => {
  assert.equal(normalizeDecimal('0.10'), '0.1')
  assert.equal(normalizeDecimal('1.0'), '1')
  assert.equal(normalizeDecimal('010'), '10')
  assert.equal(normalizeDecimal('-0.50'), '-0.5')
  assert.equal(normalizeDecimal('0.0'), '0')
  assert.equal(normalizeDecimal('-0'), '0')
  assert.equal(normalizeDecimal(' 12 '), '12')
})

test('改了一個參數 → 列出代碼、舊值、新值（AC-11：0.1 → 0.12）', () => {
  const old = [p('rate_a', '0.1'), p('unit_b', '120')]
  const now = [p('rate_a', '0.12'), p('unit_b', '120.0')]
  assert.deepEqual(diffParams(old, now), [{ code: 'rate_a', old: '0.1', new: '0.12' }])
})

test('新增、刪除參數也算變動；照新檔的順序，刪除的排最後', () => {
  const old = [p('a', '1'), p('gone', '5'), p('b', '2')]
  const now = [p('b', '2'), p('added', '3'), p('a', '1')]
  assert.deepEqual(diffParams(old, now), [
    { code: 'added', old: null, new: '3' },
    { code: 'gone', old: '5', new: null },
  ])
})

test('完全一樣 → 沒有變動', () => {
  assert.deepEqual(diffParams([p('a', '1')], [p('a', '1')]), [])
})

test('還沒有生效版（第一次匯入）→ 沒有可比較的，回空陣列', () => {
  assert.deepEqual(diffParams(null, [p('a', '1')]), [])
  assert.deepEqual(diffParams(undefined, [p('a', '1')]), [])
})
