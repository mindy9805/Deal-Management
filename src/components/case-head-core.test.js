// 案件表頭（W04～W07 共用）的規則測試（步驟 3 里程碑 3-d，T-7）。規則：STG-01、REQ-11
// 只有假資料；node --test 執行。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CASE_TABS, STAGES, caseTabs, stageSteps } from './case-head-core.js'

test('案件階段照 STG-01 的順序，五個階段', () => {
  assert.deepEqual(STAGES, ['可行性評估', '提案', '範圍確認', '議價', '簽約'])
})

test('stageSteps：只有目前階段標「目前」，其他不標（STG-01）', () => {
  const steps = stageSteps('範圍確認')
  assert.deepEqual(steps.map((s) => s.name), STAGES)
  assert.deepEqual(steps.filter((s) => s.current).map((s) => s.name), ['範圍確認'])
})

test('stageSteps：階段不在清單內時，五個都不標「目前」，不猜', () => {
  assert.equal(stageSteps('不存在的階段').some((s) => s.current), false)
  assert.equal(stageSteps(null).some((s) => s.current), false)
})

test('caseTabs：W04～W07 四個頁籤，網址由 roles.js 的 pathOf 產生，帶案件編號', () => {
  const tabs = caseTabs({ caseNo: 'C-001', current: 'w04', locked: false })
  assert.deepEqual(tabs.map((t) => t.key), ['w04', 'w05', 'w06', 'w07'])
  assert.deepEqual(tabs.map((t) => t.to), ['/cases/C-001/requirements', '/cases/C-001/followups', '/cases/C-001/calc', '/cases/C-001/quote'])
  assert.deepEqual(tabs.map((t) => t.label), CASE_TABS.map((t) => t.label))
})

test('caseTabs：目前畫面標選中，其他不標', () => {
  const tabs = caseTabs({ caseNo: 'C-001', current: 'w06', locked: false })
  assert.deepEqual(tabs.filter((t) => t.selected).map((t) => t.key), ['w06'])
})

test('caseTabs：需求單還沒確認（locked）時，只有報價試算、報價單兩個頁籤標鎖頭（REQ-11）', () => {
  const locked = caseTabs({ caseNo: 'C-001', current: 'w04', locked: true })
  assert.deepEqual(locked.filter((t) => t.locked).map((t) => t.key), ['w06', 'w07'])
  const open = caseTabs({ caseNo: 'C-001', current: 'w04', locked: false })
  assert.equal(open.some((t) => t.locked), false)
})

test('caseTabs：案件編號有特殊字元時網址會編碼，不會斷掉', () => {
  const tabs = caseTabs({ caseNo: 'A/B 1', current: 'w04', locked: false })
  assert.equal(tabs[0].to, '/cases/A%2FB%201/requirements')
})
