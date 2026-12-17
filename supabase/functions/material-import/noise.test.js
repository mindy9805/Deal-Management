// 排除雜訊的測試（步驟 2 里程碑 2-b）。執行：node --test
// 規則：INT-02、INT-03；設計 R-4。只用虛構公司與人名。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseEmail } from './email.js'
import { dedupeKey } from './noise.js'

const eml = ({ from = 'lin@sample-travel.example.test', to = 'a@own.example.test', subject = '詢價', extra = [], body = '您好，想詢價。', date = 'Fri, 02 Oct 2026 09:12:00 +0800' } = {}) =>
  new Uint8Array(Buffer.from([`From: ${from}`, `To: ${to}`, `Date: ${date}`, `Subject: ${subject}`, ...extra, 'Content-Type: text/plain; charset="utf-8"', '', body].join('\n'), 'utf8'))
const read = (o) => parseEmail(eml(o), { ownDomain: 'own.example.test' })
const FORWARD = (subject, text) => `麻煩處理\n\n---------- 轉寄的郵件 ----------\n寄件者：陳測試 <chen@sample-food.example.test>\n日期：2026年10月1日 下午5:45\n主旨：${subject}\n\n${text}`

test('信頭有 List-Unsubscribe 是電子報；只有網頁版、沒有純文字的電子報也認得出來（INT-02）', () => {
  assert.equal(read({ extra: ['List-Unsubscribe: <mailto:x@news.example.test>'] }).noise, 'newsletter')
  const html = new Uint8Array(Buffer.from('From: news@news.example.test\nList-Unsubscribe: <x>\nContent-Type: text/html\n\n<b>特價</b>', 'utf8'))
  const r = parseEmail(html, { ownDomain: 'own.example.test' })
  assert.deepEqual([r.ok, r.noise], [true, 'newsletter'])
})

test('電子報常常也帶 Auto-Submitted：算電子報，不會被當成客戶的自動回覆', () => {
  assert.equal(read({ extra: ['List-Unsubscribe: <x>', 'Auto-Submitted: auto-generated'] }).noise, 'newsletter')
})

test('信頭 Auto-Submitted 或主旨含「自動回覆」是自動回覆；Auto-Submitted: no 不是（INT-02、INT-03）', () => {
  assert.equal(read({ extra: ['Auto-Submitted: auto-replied'] }).noise, 'auto_reply')
  assert.equal(read({ subject: '自動回覆：Re: 需求' }).noise, 'auto_reply')
  assert.equal(read({ extra: ['Auto-Submitted: no'] }).noise, null)
  assert.equal(read().noise, null)
})

test('同事轉寄的自動回覆，看客戶原信的主旨（INT-01、INT-03）', () => {
  const r = read({ from: 'b@own.example.test', subject: 'FW: 休假', body: FORWARD('自動回覆：需求', '我休假到 10/16') })
  assert.deepEqual([r.noise, r.content.from.email, r.content.text], ['auto_reply', 'chen@sample-food.example.test', '我休假到 10/16'])
})

test('內文提到「自動回覆」的一般客戶信不會被排除', () => {
  assert.equal(read({ body: '想請你們做自動回覆的客服。' }).noise, null)
})

test('讀出所有收件人與轉寄時間（INT-06、INT-02）', () => {
  const r = read({ to: '"業務甲" <A@own.example.test>, other@x.example.test', extra: ['Cc: c@own.example.test'] })
  assert.deepEqual(r.content.to, ['a@own.example.test', 'other@x.example.test', 'c@own.example.test'])
  assert.equal(r.content.sent_at, '2026-10-02 09:12')
})

test('原寄件者、原時間、原主旨、內文都相同才是同一封（INT-02）', async () => {
  const key = async (o) => {
    const r = read(o)
    return dedupeKey(r)
  }
  const first = await key({ from: 'b@own.example.test', subject: 'FW: 講座', body: FORWARD('講座', '約 150 人\n預算 6 萬') })
  assert.match(first, /^[0-9a-f]{64}$/)
  assert.equal(await key({ from: 'c@own.example.test', subject: 'Fwd: 講座', date: 'Fri, 02 Oct 2026 11:00:00 +0800', body: `請看\n${FORWARD('講座', '約 150 人  \n\n預算 6 萬')}` }), first, '不同同事轉寄、換行不同，還是同一封')
  assert.equal(await key({ from: 'chen@sample-food.example.test', subject: '講座', date: 'Thu, 01 Oct 2026 17:45:20 +0800', body: '約 150 人\n預算 6 萬' }), first, '客戶直接寄的那一封也算')
  assert.notEqual(await key({ from: 'b@own.example.test', body: FORWARD('講座', '約 160 人\n預算 6 萬') }), first, '內文改一個數字就不是同一封')
  assert.notEqual(await key({ from: 'b@own.example.test', body: FORWARD('講座二', '約 150 人\n預算 6 萬') }), first)
})

test('錄音、筆記、找不到客戶原文的信不比對重複', async () => {
  assert.equal(await dedupeKey({ kind: 'note', date: '2026-10-07', time: null, content: { text: 'x' } }), null)
  assert.equal(await dedupeKey(read({ from: 'b@own.example.test', body: '沒有附原文' })), null)
})
