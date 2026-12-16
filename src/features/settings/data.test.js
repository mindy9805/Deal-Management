// 資料庫錯誤轉白話訊息的測試（PERM-04、AC-7）。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { noRowsError, readableError } from './data.js'

test('重複：資料庫觸發器有白話訊息就照原文，沒有才用畫面給的說法', () => {
  assert.equal(readableError({ code: '23505', message: '這個信箱和展示帳號重複' }, '信箱重複'), '這個信箱和展示帳號重複')
  assert.equal(readableError({ code: '23505', message: 'duplicate key value violates unique constraint "people_email_key"' }, '信箱重複'), '信箱重複')
  assert.equal(readableError({ code: '23505' }), '這筆資料已經有了，不能重複')
})

test('權限被擋：有白話訊息照原文，否則用通用說法', () => {
  assert.equal(readableError({ code: '42501', message: '人員名單由業務主管維護' }), '人員名單由業務主管維護')
  assert.equal(readableError({ code: '42501', message: 'permission denied for table people' }), '沒有權限做這件事（PERM-04）')
  assert.equal(readableError(null), null)
})

test('修改、刪除沒改到任何一列＝被列級權限擋下', () => {
  assert.ok(noRowsError([]))
  assert.equal(noRowsError([{ id: 'x' }]), null)
  assert.equal(noRowsError(null), null)
})
