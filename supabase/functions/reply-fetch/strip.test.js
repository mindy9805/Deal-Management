// 去掉回信裡引用的舊內容（步驟 9 R-3；EXT-01、CORE-03）。虛構內容。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stripQuoted } from './strip.js'

const quoted = '> 【測試信箱模式】原收件人：window@example.com\n> 1. 預算大約多少？您先前說約三十萬。\n> 2. 人數？'

test('Gmail 中文引用：「於…寫道：」以下整段拿掉', () => {
  assert.equal(stripQuoted(`您好，預算 120 萬。\n\n千早 <a@b.example> 於 2026年12月21日 週一 下午2:05寫道：\n\n${quoted}\n`), '您好，預算 120 萬。')
})

test('「寫道：」換到下一行、英文 On … wrote: 也認得', () => {
  assert.equal(stripQuoted(`人數 200。\n\n千早 <a@b.example> 於 2026年12月21日 週一 下午2:05\n寫道：\n${quoted}`), '人數 200。')
  assert.equal(stripQuoted(`ok\n\nOn Mon, Dec 21, 2026 at 2:05 PM Chihaya\n<a@b.example> wrote:\n${quoted}`), 'ok')
  assert.equal(stripQuoted(`ok\n\nOn Mon, Dec 21, 2026 Chihaya <a@b.example> wrote:\n${quoted}`), 'ok')
})

test('夾在引用中間的逐題回答要留下，引用行拿掉', () => {
  const text = '回覆如下\n\n千早 於 2026年12月21日 寫道：\n> 1. 預算大約多少？\n120 萬\n> 2. 人數？\n200 人\n> 謝謝'
  assert.equal(stripQuoted(text), '回覆如下\n\n120 萬\n200 人')
})

test('Outlook 的原始郵件、底線分隔、寄件者標頭以下拿掉', () => {
  assert.equal(stripQuoted('好的\n-----Original Message-----\nFrom: x\n舊內容'), '好的')
  assert.equal(stripQuoted('好的\n-------- 原始郵件 --------\n舊內容'), '好的')
  assert.equal(stripQuoted('好的\n________________________________\n寄件者: 千早\n舊內容'), '好的')
  assert.equal(stripQuoted('好的\n\n寄件者: 千早 <a@b.example>\n寄件日期: 2026年12月21日\n收件者: x\n舊內容'), '好的')
})

test('沒有引用就原樣；只有引用就是空的', () => {
  assert.equal(stripQuoted('預算 120 萬\n他寫道很多事'), '預算 120 萬\n他寫道很多事')
  assert.equal(stripQuoted(quoted), '')
})
