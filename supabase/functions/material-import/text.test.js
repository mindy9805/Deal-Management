// 錄音逐字稿與業務筆記的測試（步驟 2 里程碑 2-a）。執行：node --test
// 規則：INT-01、INT-08、CORE-05、NFR-01；設計 R-3、AC-2。只用虛構資料。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseText } from './text.js'

const BASE = '2026-10-14'
const buf = (s) => new Uint8Array(Buffer.from(s, 'utf8'))
const parse = (text, fileName, baseDate = BASE) => parseText(typeof text === 'string' ? buf(text) : text, { fileName, baseDate })
const when = (r) => [r.kind, r.date, r.time]

test('錄音：日期、時間、錄音者讀檔頭，括號裡的說明拿掉', () => {
  const text = '錄音逐字稿（自動轉寫）\n錄音日期：2026-10-08 14:00\n錄音者：業務甲（電話）\n\n[00:00] 業務甲：您好'
  assert.deepEqual(parse(text, '錄音_0101_0000.txt'), { ok: true, kind: 'recording', date: '2026-10-08', time: '14:00', content: { text, author: '業務甲' } })
})

test('筆記：姓名和月日讀檔名，年份用基準日推（CORE-05）', () => {
  const r = parse('客戶來電', '筆記_某甲_1007.txt')
  assert.deepEqual([...when(r), r.content.author], ['note', '2026-10-07', null, '某甲'])
  assert.equal(parse('x', '筆記_某甲_1014.txt').date, '2026-10-14', '基準日當天算今年')
  assert.equal(parse('x', '筆記_某甲_1015.txt').date, '2025-10-15', '晚於基準日就是去年，不會跑到未來')
  assert.equal(parse('x', '筆記_某甲_0229.txt').date, '2024-02-29', '往回找到真的有 2/29 的那一年')
})

test('檔名沒有月日時看內文前兩行；檔名優先', () => {
  assert.equal(parse('某公司 王先生 10/5 電話\n活動日 12/12', '備忘.txt').date, '2026-10-05')
  assert.equal(parse('第一行\n2026/9/30 拜訪', '備忘.txt').date, '2026-09-30')
  assert.equal(parse('10/5 電話', '筆記_某甲_1007.txt').date, '2026-10-07')
  assert.equal(parse('第一行\n第二行\n10/5 電話', '備忘.txt').ok, false, '第三行以後的日期可能是活動日，不採用')
})

test('同一份檔案、同一個基準日，結果完全一樣（NFR-01）', () => {
  assert.deepEqual(parse('客戶來電', '筆記_某甲_1007.txt'), parse('客戶來電', '筆記_某甲_1007.txt'))
})

test('UTF-8（含檔頭記號）和 Big5 都讀得到', () => {
  assert.equal(parse('﻿您好', '筆記_某甲_1007.txt').content.text, '您好')
  assert.equal(parse(new Uint8Array([0xb1, 0x7a, 0xa6, 0x6e]), '筆記_某甲_1007.txt').content.text, '您好')
})

test('讀不到就回錯誤，不猜（INT-08）', () => {
  const code = (...a) => { const r = parse(...a); assert.equal(r.ok, false); assert.match(r.error.message, /[一-鿿]/); return r.error.code }
  assert.equal(code('沒有日期', '備忘.txt'), 'date')
  assert.equal(code('x', '筆記_某甲_1332.txt'), 'date')
  assert.equal(code('錄音日期：下午\n錄音者：甲', '錄音.txt'), 'date')
  assert.equal(code('錄音日期：2026-02-30 10:00', '錄音.txt'), 'date')
  assert.equal(code('  \n ', '筆記_某甲_1007.txt'), 'no_text')
  assert.equal(code(new Uint8Array([0xff, 0xff, 0x00, 0x01]), '筆記_某甲_1007.txt'), 'decode')
})
