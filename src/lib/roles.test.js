// roles.js 的測試。執行：node --test src/lib/
// 角色、選單與按鈕權限照 mockup 的 js/roles.js（PERM-01、PERM-03、PERM-04）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canAccess, can, getRole, isReadOnly, menuFor, pathOf, ROLE_KEYS, routePath } from './roles.js'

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
  assert.equal(pathOf('login'), '/login')
})

test('正式網址照路由表（步驟 1-b 定案；TECH-03 hash 網址）', () => {
  assert.equal(pathOf('w01'), '/todo')
  assert.equal(pathOf('w02'), '/inbox')
  assert.equal(pathOf('w03'), '/cases')
  assert.equal(pathOf('w08'), '/approvals')
  assert.equal(pathOf('w09'), '/reports')
  assert.equal(pathOf('w10'), '/settings')
  // 案件內的畫面（W04～W07）網址帶案件編號
  assert.equal(routePath('w04'), '/cases/:caseNo/requirements')
  assert.equal(routePath('w05'), '/cases/:caseNo/followups')
  assert.equal(routePath('w06'), '/cases/:caseNo/calc')
  assert.equal(routePath('w07'), '/cases/:caseNo/quote')
  assert.equal(pathOf('w06', { caseNo: 'C-001' }), '/cases/C-001/calc')
  assert.equal(pathOf('w07', { caseNo: 'A B/1' }), '/cases/A%20B%2F1/quote')
  assert.equal(routePath('w01'), '/todo')
  assert.equal(pathOf('nope'), '/')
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
