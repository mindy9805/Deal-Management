// roles.js 的測試。執行：node --test src/lib/
// 角色、選單與按鈕權限照 mockup 的 js/roles.js（PERM-01、PERM-03、PERM-04）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canAccess, can, getRole, isReadOnly, menuFor, pathOf, ROLE_KEYS } from './roles.js'

test('三種角色', () => {
  assert.deepEqual(ROLE_KEYS, ['sales', 'manager', 'gm'])
  assert.equal(getRole('sales').label, '業務')
  assert.equal(getRole('manager').label, '業務主管')
  assert.equal(getRole('gm').label, '總經理')
  assert.equal(getRole('nobody'), null)
})

test('選單項目與順序和 mockup 一樣', () => {
  const labels = (r) => menuFor(r).map((m) => m.label)
  assert.deepEqual(labels('sales'), ['今日待辦', '進件匣', '案件清單'])
  assert.deepEqual(labels('manager'), ['今日待辦（全公司）', '進件匣', '案件清單', '核准匣', '主管週報', '設定'])
  assert.deepEqual(labels('gm'), ['今日待辦', '核准匣', '案件清單', '主管週報', '設定'])
  assert.deepEqual(menuFor('nobody'), [])
})

test('選單每一項都有網址', () => {
  for (const r of ROLE_KEYS) for (const m of menuFor(r)) assert.equal(m.path, pathOf(m.page))
  assert.equal(pathOf('w01'), '/w01')
  assert.equal(pathOf('login'), '/login')
})

test('可以進哪些畫面、哪些唯讀', () => {
  assert.equal(canAccess('sales', 'w07'), true)
  assert.equal(canAccess('sales', 'w08'), false)
  assert.equal(canAccess('gm', 'w02'), false)
  assert.equal(isReadOnly('manager', 'w04'), true)
  assert.equal(isReadOnly('sales', 'w04'), false)
  assert.equal(isReadOnly('gm', 'w08'), false)
})

test('動作權限：edit 只有業務、reassign 只有業務主管', () => {
  assert.equal(can('edit', 'sales'), true)
  assert.equal(can('edit', 'manager'), false)
  assert.equal(can('edit', 'gm'), false)
  assert.equal(can('reassign', 'manager'), true)
  assert.equal(can('reassign', 'sales'), false)
  assert.equal(can('reassign', 'gm'), false)
  assert.equal(can('unknown', 'sales'), false)
})
