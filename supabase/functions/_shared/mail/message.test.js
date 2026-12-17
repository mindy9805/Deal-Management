// 測試信箱模式與組信的測試（m-a，T-2；設計 AC-1、AC-4、AC-6）。執行：node --test
// 把要交給 Gmail 的原始信件拆開檢查，不看「應該會寄給誰」（INV-2；審查必補 3）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildMessage, onlyTo, recipientsOf, recipientsFor } from './message.js'
import { followup, mailData, quote, weekly } from './fixtures.js'

const BOX = 'box@example.test'
const build = (mail, data) => buildMessage(mail, recipientsFor(mail.kind, data), BOX, mail.kind === 'quote' ? { fileName: `${data.ref.quote_no}.pdf`, bytes: data.attachment.bytes } : null)

// 照信件標準拆信：標頭、解碼後的主旨、內文、附件
function open(raw) {
  const split = (s) => { const i = s.indexOf('\r\n\r\n'); return [s.slice(0, i), s.slice(i + 4)] }
  const headers = (s) => Object.fromEntries(s.replace(/\r\n[ \t]+/g, ' ').split('\r\n').map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]))
  const word = (s) => s.replace(/\?= +=\?/g, '?==?').replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_, b) => Buffer.from(b, 'base64').toString('latin1'))
  const [h, body] = split(raw)
  const head = headers(h)
  const subject = Buffer.from(word(head.subject), 'latin1').toString('utf8')
  const boundary = head['content-type'].match(/boundary="([^"]+)"/)?.[1]
  const parts = (boundary ? body.split(`--${boundary}`).slice(1, -1).map((p) => split(p.replace(/^\r\n/, '').replace(/\r\n$/, ''))) : [[h, body]])
    .map(([ph, pb]) => ({ head: headers(ph), bytes: Buffer.from(pb, 'base64') }))
  return { head, subject, boundary, parts, text: parts[0].bytes.toString('utf8') }
}

test('追問信：原始信件的收件類標頭只有測試信箱，主旨有「[測試]」，內文前三行寫原收件人與原副本（AC-1、DEMO-01）', () => {
  const m = build(followup, mailData())
  const o = open(m.raw)
  assert.deepEqual([o.head.to, o.head.cc], [BOX, BOX])
  for (const h of ['bcc', 'reply-to', 'sender', 'from']) assert.equal(o.head[h], undefined, h)
  assert.deepEqual(recipientsOf(m.raw), { to: [BOX], cc: [BOX], other: [] })
  assert.equal(o.subject, '[測試] T1-001 想再跟您確認幾件事')
  assert.deepEqual(o.text.split('\r\n').slice(0, 6), [
    '【測試信箱模式】這封信實際寄到組內測試信箱。', '原收件人：王小明 <window@client.example.test>', '原副本：業務一號 <t1-sales@example.test>', '', '您好：', '想請您補充預計日期與預算。',
  ])
  assert.equal(m.subject, o.subject)
  assert.equal(m.text.replaceAll('\n', '\r\n'), o.text, '預覽看到的就是實際寄出的')
})

test('週報寄主管、副本總經理；有兩位主管都列出來（RPT-04）', () => {
  const o = open(build(weekly, mailData({ kind: 'weekly_report', managers: [{ name: '主管甲', email: 'a@example.test' }, { name: '主管乙', email: 'b@example.test' }] })).raw)
  assert.match(o.text, /原收件人：主管甲 <a@example\.test>、主管乙 <b@example\.test>\r\n原副本：總經理一號 <t1-gm@example\.test>/)
  assert.deepEqual([o.head.to, o.head.cc], [BOX, BOX])
})

test('沒有窗口信箱寫「沒有登記窗口信箱」；沒有總經理就沒有副本（FUP-03）', () => {
  const o = open(build(followup, mailData({ contactEmail: null })).raw)
  assert.match(o.text, /原收件人：沒有登記窗口信箱\r\n原副本：業務一號/)
  const w = open(build(weekly, mailData({ kind: 'weekly_report', gms: [] })).raw)
  assert.match(w.text, /原副本：無\r\n/)
  assert.equal(w.head.cc, undefined)
})

test('窗口姓名夾帶換行或信箱，也進不了標頭', () => {
  const data = mailData()
  data.caseRow.contact_name = '王小明\r\nBcc: evil@example.test'
  const m = build(followup, data)
  assert.deepEqual(recipientsOf(m.raw), { to: [BOX], cc: [BOX], other: [] })
  assert.equal(open(m.raw).text.split('\r\n')[1], '原收件人：王小明 Bcc: evil@example.test <window@client.example.test>')
})

test('最後檢查：任何收件類標頭出現別的信箱就不放行（AC-4、INV-2）', () => {
  const raw = build(followup, mailData()).raw
  assert.equal(onlyTo(raw, BOX), true)
  for (const h of ['Bcc: x@example.test', 'bcc:x@example.test', 'Reply-To: x@example.test', 'Sender: x@example.test', 'Resent-To: x@example.test', 'To: x@example.test', `Cc: ${BOX},\r\n x@example.test`, 'Disposition-Notification-To: x@example.test', 'Return-Path: <x@example.test>']) {
    assert.equal(onlyTo(`${h}\r\n${raw}`, BOX), false, h)
  }
  assert.equal(onlyTo(raw.replace(`To: ${BOX}\r\n`, ''), BOX), false, '沒有收件人')
  assert.equal(onlyTo(raw.replace(`To: ${BOX}`, `To: ${BOX}, ${BOX}x`), BOX), false)
  assert.equal(onlyTo(raw, 'other@example.test'), false)
  assert.equal(onlyTo(raw, null), false)
})

test('很長的中文主旨：每行都在標準長度內，解開後一字不差', () => {
  const subject = `T1-001 ${'請確認場地與日期🎪'.repeat(12)}`
  const raw = build({ ...followup, subject }, mailData()).raw
  assert.equal(open(raw).subject, `[測試] ${subject}`)
  for (const line of raw.split('\r\n')) assert.ok(line.length <= 78, line)
  assert.doesNotMatch(raw, /[^\r]\n|[^\x00-\x7f]/, '整封信只有英數字，換行都是標準寫法') // oxlint-disable-line no-control-regex
})

test('報價信：只有一個 PDF 附件，檔名是單號，內容一致（AC-6、QUOTE-06）', () => {
  const data = mailData({ kind: 'quote' })
  const o = open(build(quote, data).raw)
  assert.equal(o.parts.length, 2)
  assert.match(o.parts[1].head['content-type'], /^application\/pdf/)
  assert.match(o.parts[1].head['content-disposition'], /^attachment; filename="Q-T1-261014-01\.pdf"/)
  assert.deepEqual(new Uint8Array(o.parts[1].bytes), data.attachment.bytes)
  assert.match(o.text, /含稅 84,924 元/)
})

test('中文檔名與分隔線：檔名照標準編碼，內文夾帶假的分隔線也拆不開信', () => {
  const data = mailData({ kind: 'quote' })
  const pdf = { fileName: '報價單"\r\nX: 1.pdf', bytes: data.attachment.bytes }
  const a = buildMessage(quote, recipientsFor('quote', data), BOX, pdf).raw
  const b = buildMessage(quote, recipientsFor('quote', data), BOX, pdf).raw
  assert.notEqual(open(a).boundary, open(b).boundary, '每封信的分隔線都不同')
  const name = open(a).parts[1].head['content-disposition'].match(/filename\*=UTF-8''(\S+)/)[1]
  assert.equal(decodeURIComponent(name), '報價單 X 1.pdf')
})
