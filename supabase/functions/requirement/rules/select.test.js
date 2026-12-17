// 選值與衝突的測試（REQ-01～REQ-04；設計 R-5）。只用虛構的素材與值。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pickValue, sameText } from './select.js'

// 一筆已經換算好的候選：kind 信 email／錄音 recording／筆記 note
let seq = 0
const c = (value, kind, date, extra = {}) => ({
  field_code: 'f',
  value,
  raw: String(value),
  approx: false,
  off_option: false,
  speaker: 'customer',
  is_guess: false,
  order: seq++,
  source: { material_id: extra.mid ?? `${kind}-${date}-${extra.file ?? 'a'}`, file_name: extra.file ?? `${kind}_${date}`, date, kind, excerpt: `原句${value}` },
  ...extra,
})
const pick = (cands, type = '數字', opts = {}) => pickValue(cands, { type, ...opts })

test('來信 > 錄音 > 筆記（REQ-02）', () => {
  const r = pick([c(3, 'note', '2026-10-10'), c(2, 'recording', '2026-10-09'), c(1, 'email', '2026-10-08')])
  assert.equal(r.value, 1)
  assert.deepEqual(r.dropped.map((d) => [d.cand.value, d.rule]), [[2, 'source_priority'], [3, 'source_priority']])
})

test('同類型取日期新的（REQ-02）', () => {
  const r = pick([c(12, 'note', '2026-10-05'), c(6, 'note', '2026-10-07')])
  assert.equal(r.value, 6)
  assert.deepEqual(r.dropped.map((d) => [d.cand.value, d.rule]), [[12, 'newer_date']])
  assert.equal(r.needs_check, false)
})

test('值相同不算衝突，出處合併（REQ-02）', () => {
  const r = pick([c(5, 'note', '2026-10-05'), c(5, 'email', '2026-10-06')])
  assert.equal(r.value, 5)
  assert.equal(r.dropped.length, 0)
  assert.equal(r.sources.length, 2)
})

test('同一份素材內：客戶說的優先於業務說的，再取後面講的，不算衝突（REQ-01）', () => {
  const same = { mid: 'm1', file: 'rec', date: '2026-10-07' }
  const r = pick([
    c(35, 'recording', '2026-10-07', { ...same, speaker: 'staff', approx: true }),
    c(30, 'recording', '2026-10-07', { ...same }),
    c(32, 'recording', '2026-10-07', { ...same }),
  ])
  assert.equal(r.value, 32)
  assert.equal(r.approx, false)
  assert.equal(r.dropped.length, 0, '同一份素材內不列衝突')
})

test('業務推測永遠排最後：有客戶說法就採客戶的，推測列進衝突（REQ-04）', () => {
  const r = pick([c('中', 'note', '2026-10-08', { speaker: 'staff', is_guess: true }), c('高', 'recording', '2026-10-06')], '選項')
  assert.equal(r.value, '高')
  assert.deepEqual(r.dropped.map((d) => [d.cand.value, d.rule]), [['中', 'guess_last']])
})

test('只有業務推測、沒有客戶說法 → 不採用，欄位留空，顯示那句推測（REQ-04）', () => {
  const g = c('中', 'note', '2026-10-08', { speaker: 'staff', is_guess: true })
  const r = pick([g], '選項')
  assert.equal(r.adopted, null)
  assert.equal(r.value, null)
  assert.equal(r.guess_only, g)
})

test('較舊的來信贏過較新的錄音或筆記：仍取來信，標待確認（REQ-02）', () => {
  const r = pick([c(8, 'email', '2026-10-01'), c(9, 'recording', '2026-10-09')])
  assert.equal(r.value, 8)
  assert.equal(r.needs_check, true)
  // 來信比較新就不用待確認
  assert.equal(pick([c(8, 'email', '2026-10-09'), c(9, 'recording', '2026-10-01')]).needs_check, false)
})

test('同類型、同日期、值不同：取檔名排序在後的，標待確認並列衝突（REQ-02）', () => {
  const r = pick([c(1, 'note', '2026-10-05', { file: '筆記_a_1005' }), c(2, 'note', '2026-10-05', { file: '筆記_b_1005' })])
  assert.equal(r.value, 2)
  assert.equal(r.needs_check, true)
  assert.deepEqual(r.dropped.map((d) => d.rule), ['tie_file_name'])
})

test('只有一種口頭來源：標「僅筆記來源」或「僅錄音來源」；有來信就不標（REQ-02）', () => {
  assert.equal(pick([c(1, 'note', '2026-10-05')]).note, '僅筆記來源')
  assert.equal(pick([c(1, 'recording', '2026-10-05')]).note, '僅錄音來源')
  assert.equal(pick([c(1, 'note', '2026-10-05'), c(1, 'email', '2026-10-05')]).note, '')
  assert.equal(pick([c(1, 'note', '2026-10-05'), c(1, 'recording', '2026-10-05')]).note, '')
})

test('結果和輸入順序無關（NFR-01、INV-6）', () => {
  const list = [c(1, 'note', '2026-10-05', { file: '筆記_a' }), c(2, 'note', '2026-10-05', { file: '筆記_b' }), c(3, 'recording', '2026-10-01'), c(4, 'email', '2026-09-01')]
  const a = pick(list)
  const b = pick([...list].reverse())
  assert.equal(a.value, b.value)
  assert.deepEqual(a.dropped.map((d) => d.cand.value), b.dropped.map((d) => d.cand.value))
})

test('選項外：算一個值；和選項內的值不同就是衝突（REQ-14）', () => {
  const off = c(null, 'email', '2026-10-05', { off_option: true, raw: '展示間' })
  const r = pick([off, c('店面', 'note', '2026-10-06')], '選項')
  assert.equal(r.adopted, off)
  assert.equal(r.dropped.length, 1)
  assert.equal(pick([off, { ...off, source: { ...off.source, kind: 'note', material_id: 'x' } }], '選項').dropped.length, 0)
})

test('文字寫法不同不算衝突，取最完整的寫法（F-3、REQ-02）', () => {
  // 一個包含另一個
  let r = pick([c('甲乙股份有限公司', 'email', '2026-10-05'), c('甲乙', 'note', '2026-10-06')], '文字')
  assert.equal(r.value, '甲乙股份有限公司')
  assert.equal(r.dropped.length, 0)
  // 姓＋稱謂同姓
  r = pick([c('黃小姐', 'note', '2026-10-08'), c('黃詩涵', 'recording', '2026-10-06')], '文字')
  assert.equal(r.value, '黃詩涵')
  assert.equal(r.dropped.length, 0)
  // 完全不同的文字才是衝突
  r = pick([c('甲公司', 'email', '2026-10-05'), c('乙公司', 'note', '2026-10-06')], '文字')
  assert.equal(r.dropped.length, 1)
})

test('sameText：標點與連接詞不影響；依序出現；別名表；信箱電話要完全相同', () => {
  assert.equal(sameText('客服、行銷', '客服 行銷'), true)
  assert.equal(sameText('國語、英語', '國語＋英語'), true)
  assert.equal(sameText('甲乙丙丁', '甲丁'), true, '短的字依序都出現在長的裡面')
  assert.equal(sameText('丁甲', '甲乙丙丁'), false, '順序不對')
  assert.equal(sameText('Shi Corp', '拾公司', [['Shi Corp', '拾公司']]), true, '別名表對得上')
  assert.equal(sameText('a@x.example', 'a@x.example'), true)
  assert.equal(sameText('a@x.example', 'b@x.example'), false)
  assert.equal(sameText('a@x.example', 'a@x.example.tw'), false, '信箱不比對包含')
  assert.equal(sameText('02-2311-0569', '02-2311-0569'), true)
  assert.equal(sameText('02-2311-0569', '02-2311-056'), false, '電話不比對包含')
  assert.equal(sameText('黃小姐', '黃詩涵'), true)
  assert.equal(sameText('黃小姐', '王詩涵'), false)
})
