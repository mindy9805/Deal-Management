// W10 設定的規則測試（PERM-04、R-9、INV-9；設計 1-c、AC-7）。執行：node --test
// 這裡只測畫面怎麼顯示與輸入檢查；真正擋資料的是資料庫的列級權限與觸發器（supabase test db）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  tabsFor, resolveTab, canEditPerson, lockedFields, roleOptions, validatePerson, validateAlias, validateCustomHoliday,
  percentToDecimal, decimalToPercent, parseAmount, coverageEnd, officialHolidays, groupAliases,
  WEEKDAY_OPTIONS, SEND_MODE_OPTIONS, testModeLabel,
} from './w10-core.js'

const keys = (items) => items.map((t) => t.key)
const open = (items) => items.filter((t) => !t.disabled).map((t) => t.key)

// ---- 頁籤（R-9、設計「W10 設定」表；mockup w10.js） ----

test('業務主管：核准門檻反灰，其他頁籤都能開', () => {
  const items = tabsFor('manager', 'people')
  assert.deepEqual(keys(items), ['configs', 'people', 'aliases', 'holidays', 'thresholds', 'system'])
  assert.deepEqual(open(items), ['configs', 'people', 'aliases', 'holidays', 'system'])
  assert.equal(items.find((t) => t.key === 'thresholds').label, '核准門檻（唯讀）')
  assert.deepEqual(items.filter((t) => t.selected).map((t) => t.key), ['people'])
})

test('總經理：只能開產業設定檔與核准門檻，其他反灰', () => {
  const items = tabsFor('gm', 'thresholds')
  assert.deepEqual(open(items), ['configs', 'thresholds'])
  assert.deepEqual(items.filter((t) => t.selected).map((t) => t.key), ['thresholds'])
})

test('頁籤用網址 ?tab= 切換', () => {
  const items = tabsFor('manager', 'configs')
  assert.equal(items.find((t) => t.key === 'aliases').to, '/settings?tab=aliases')
  assert.equal(items.find((t) => t.key === 'thresholds').to, undefined)
})

test('網址的頁籤不能開（反灰、打錯、沒給）時回到產業設定檔', () => {
  assert.equal(resolveTab('manager', 'thresholds'), 'configs')
  assert.equal(resolveTab('gm', 'people'), 'configs')
  assert.equal(resolveTab('manager', 'nope'), 'configs')
  assert.equal(resolveTab('manager', null), 'configs')
  assert.equal(resolveTab('manager', 'holidays'), 'holidays')
  assert.equal(resolveTab('gm', 'thresholds'), 'thresholds')
  assert.equal(resolveTab('sales', 'people'), 'configs')
})

// ---- 人員名單（R-9、PERM-04、CORE-07；A-024） ----

test('業務主管不能改總經理那一列，其他人可以改', () => {
  assert.equal(canEditPerson('manager', { system_role: 'sales' }), true)
  assert.equal(canEditPerson('manager', { system_role: 'manager' }), true)
  assert.equal(canEditPerson('manager', { system_role: 'gm' }), false)
  assert.equal(canEditPerson('gm', { system_role: 'sales' }), false)
  assert.equal(canEditPerson('sales', { system_role: 'sales' }), false)
})

test('業務主管能選的系統角色只有業務、業務主管（不能把人改成總經理）', () => {
  assert.deepEqual(roleOptions('manager'), [
    { value: 'sales', label: '業務' },
    { value: 'manager', label: '業務主管' },
  ])
})

test('自己那一列不能改系統角色、不能停用（避免公司沒有業務主管、自己被鎖在外面）', () => {
  const me = { id: 'p1' }
  assert.deepEqual(lockedFields({ id: 'p1', system_role: 'manager' }, me), ['system_role', 'active'])
  assert.deepEqual(lockedFields({ id: 'p2', system_role: 'manager' }, me), [])
  assert.deepEqual(lockedFields({ system_role: 'sales' }, me), []) // 新增的人還沒有 id
  assert.deepEqual(lockedFields({ id: 'p1' }, null), [])
})

test('人員資料檢查：姓名、信箱必填，信箱格式，系統角色只能三種', () => {
  assert.deepEqual(validatePerson({ name: '範例人員', title: '', email: 'a@example.com', system_role: 'sales' }), {})
  const e = validatePerson({ name: '  ', email: 'not-an-email', system_role: 'boss' })
  assert.deepEqual(Object.keys(e).sort(), ['email', 'name', 'system_role'])
  assert.ok(validatePerson({ name: 'x', email: '', system_role: 'sales' }).email)
  assert.ok(validatePerson({ name: 'x', email: 'a @example.com', system_role: 'sales' }).email)
})

// ---- 公司別名（INT-04） ----

test('別名檢查：正式名稱、別名都必填，兩個不能一樣', () => {
  assert.deepEqual(validateAlias({ canonical_name: '範例公司', alias: '範例' }), {})
  assert.deepEqual(Object.keys(validateAlias({ canonical_name: '', alias: ' ' })).sort(), ['alias', 'canonical_name'])
  assert.ok(validateAlias({ canonical_name: '範例公司', alias: ' 範例公司 ' }).alias)
})

test('別名依正式名稱分組，照正式名稱排序', () => {
  const groups = groupAliases([
    { id: '1', canonical_name: '乙公司', alias: '乙' },
    { id: '2', canonical_name: '甲公司', alias: '甲' },
    { id: '3', canonical_name: '乙公司', alias: 'B Co' },
  ])
  assert.deepEqual(groups.map((g) => [g.canonical_name, g.rows.map((r) => r.alias)]), [
    ['乙公司', ['乙', 'B Co']],
    ['甲公司', ['甲']],
  ].sort((a, b) => a[0].localeCompare(b[0], 'zh-Hant')))
})

// ---- 假日表（FUP-05） ----

test('自訂放假日檢查：日期必填而且是真的日期', () => {
  assert.deepEqual(validateCustomHoliday({ date: '2026-12-31', note: '盤點' }), {})
  assert.ok(validateCustomHoliday({ date: '', note: '' }).date)
  assert.ok(validateCustomHoliday({ date: '2026-02-30', note: '' }).date)
  assert.ok(validateCustomHoliday({ date: '2026/12/31', note: '' }).date)
})

test('官方假日表只列放假的日子，照日期排序；涵蓋到最後一天', () => {
  const rows = [
    { date: '2026-10-26', is_holiday: 2 },
    { date: '2026-10-09', is_holiday: 2 },
    { date: '2026-12-31', is_holiday: 0 },
  ]
  assert.deepEqual(officialHolidays(rows).map((r) => r.date), ['2026-10-09', '2026-10-26'])
  assert.equal(coverageEnd(rows), '2026-12-31')
  assert.equal(coverageEnd([]), null)
})

// ---- 核准門檻（APV-02、APV-03）：輸入換算，不做金額計算（CORE-03） ----

test('毛利率門檻用百分比輸入，存成小數字串（不經過浮點）', () => {
  assert.equal(percentToDecimal('15'), '0.15')
  assert.equal(percentToDecimal('15%'), '0.15')
  assert.equal(percentToDecimal(' 14.96 '), '0.1496')
  assert.equal(percentToDecimal('0'), '0')
  assert.equal(percentToDecimal('100'), '1')
  assert.equal(percentToDecimal('7.5'), '0.075')
  for (const bad of ['', 'abc', '-1', '100.1', '1e2', '15.']) assert.equal(percentToDecimal(bad), null, bad)
})

test('小數顯示成百分比（不經過浮點）', () => {
  assert.equal(decimalToPercent(0.15), '15')
  assert.equal(decimalToPercent('0.1496'), '14.96')
  assert.equal(decimalToPercent('0.075'), '7.5')
  assert.equal(decimalToPercent(1), '100')
  assert.equal(decimalToPercent(0), '0')
  assert.equal(decimalToPercent(null), '')
})

test('金額門檻：可以有千分位逗號，要是正整數', () => {
  assert.equal(parseAmount('2,000,000'), 2000000)
  assert.equal(parseAmount(' 1500000 '), 1500000)
  for (const bad of ['', '0', '-5', '1.5', '二百萬', '1,00,0x']) assert.equal(parseAmount(bad), null, bad)
})

// ---- 系統設定（FLOW-03、RPT-01） ----

test('追問信寄出方式與週報產出日的選項和資料庫的值一致', () => {
  assert.deepEqual(SEND_MODE_OPTIONS.map((o) => o.value), ['preview', 'auto'])
  assert.deepEqual(WEEKDAY_OPTIONS.map((o) => o.value), [1, 2, 3, 4, 5, 6, 7])
  assert.equal(WEEKDAY_OPTIONS[2].label, '週三')
})

test('測試信箱模式照系統設定顯示（DEMO-01）', () => {
  assert.equal(testModeLabel(true), '開')
  assert.equal(testModeLabel(false), '關')
})
