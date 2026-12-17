// 信件解碼與轉寄區塊的測試（步驟 2 里程碑 2-a）。執行：node --test
// 規則：INT-01、INT-08、CORE-05；設計 R-2、AC-2。只用虛構公司與 example.test 信箱（TECH-03）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseEmail } from './email.js'

const OWN = 'own.example.test'
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64')
const word = (s) => `=?utf-8?b?${b64(s)}?=`
const bytes = (...parts) => new Uint8Array(Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'utf8') : p))))
const mail = ({ from = `${word('王測試')} <wang@client.example.test>`, date = 'Mon, 12 Oct 2026 13:25:00 +0800', subject = word('測試需求'), type = 'text/plain; charset="utf-8"', cte = 'base64', body }) =>
  bytes(`From: ${from}\nTo: sales@${OWN}\nDate: ${date}\nSubject: ${subject}\nContent-Type: ${type}\nContent-Transfer-Encoding: ${cte}\nMIME-Version: 1.0\n\n`, body)
const BODY = '您好，\n我們想找人幫忙。\n王測試'
const fwd = (from, date = '2026年10月1日 下午5:45', body = '您好，這是客戶原文。') =>
  `請幫忙處理，謝謝。\n\n---------- 轉寄的郵件 ----------\n寄件者：${from}\n日期：${date}\n主旨：原本的主旨\n\n${body}\n`
const staff = `${word('業務甲')} <a@${OWN}>`
const parse = (b) => parseEmail(b, { ownDomain: OWN })

test('base64 內文、編碼過的主旨與寄件人都解成中文，日期是台灣時間（INT-01）', () => {
  assert.deepEqual(parse(mail({ body: b64(BODY).replace(/(.{20})/g, '$1\r\n') })), {
    ok: true, kind: 'email', date: '2026-10-12', time: '13:25', noise: null,
    content: { text: BODY, from: { name: '王測試', email: 'wang@client.example.test' }, subject: '測試需求', forward_note: null, forwarded_by: null, missing_original: false, to: ['sales@own.example.test'], sent_at: '2026-10-12 13:25' },
  })
})

test('其他時區的日期換成台灣時間，可能跨到隔天', () => {
  const r = parse(mail({ date: 'Mon, 12 Oct 2026 18:30:00 +0000 (UTC)', body: b64(BODY) }))
  assert.deepEqual([r.date, r.time], ['2026-10-13', '02:30'])
})

test('quoted-printable、8bit、Big5、換行是 CRLF 都讀得到同樣的內文', () => {
  const qp = [...Buffer.from(BODY, 'utf8')].map((c) => (c === 10 ? '\n' : `=${c.toString(16).toUpperCase().padStart(2, '0')}`)).join('').replace(/((?:=..){20})/g, '$1=\n')
  assert.equal(parse(mail({ cte: 'quoted-printable', body: qp })).content.text, BODY)
  assert.equal(parse(mail({ cte: '8bit', body: BODY })).content.text, BODY)
  const big5 = Buffer.from([0xb1, 0x7a, 0xa6, 0x6e]) // 「您好」的 Big5
  assert.equal(parse(mail({ type: 'text/plain; charset=big5', cte: '8bit', body: big5 })).content.text, '您好')
  assert.equal(parse(mail({ type: 'text/plain', cte: '8bit', body: big5 })).content.text, '您好', '沒寫編碼時也試 Big5')
  const crlf = Buffer.from(mail({ body: b64(BODY) })).toString('latin1').replace(/\n/g, '\r\n')
  assert.equal(parse(new Uint8Array(Buffer.from(crlf, 'latin1'))).content.text, BODY)
})

test('一個字被切在兩段編碼標題中間也不會變亂碼；標題可以折行', () => {
  const raw = Buffer.from('測試', 'utf8')
  const subject = `Re: =?UTF-8?B?${raw.subarray(0, 4).toString('base64')}?=\n =?UTF-8?B?${raw.subarray(4).toString('base64')}?= =?utf-8?Q?_A=26B?=`
  assert.equal(parse(mail({ subject, body: b64(BODY) })).content.subject, 'Re: 測試 A&B')
})

test('多段信件取純文字那一段，不取網頁版也不取附件', () => {
  const inner = `--in\nContent-Type: text/html; charset=utf-8\n\n<b>網頁版</b>\n--in\nContent-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: base64\n\n${b64(BODY)}\n--in--\n`
  const body = `前言\n--out\nContent-Type: text/plain; charset=utf-8; name="a.txt"\nContent-Disposition: attachment; filename="a.txt"\n\n附件內容\n--out\nContent-Type: multipart/alternative; boundary=in\n\n${inner}\n--out--\n`
  assert.equal(parse(mail({ type: 'multipart/mixed; boundary="out"', cte: '7bit', body })).content.text, BODY)
})

test('轉寄信：寄件人、日期、主旨、內文都用客戶原信，轉寄人寫的話另外放（INT-01）', () => {
  const r = parse(mail({ from: staff, date: 'Fri, 02 Oct 2026 09:12:00 +0800', body: b64(fwd('陳客戶 <chen@client.example.test>')) }))
  assert.deepEqual([r.date, r.time], ['2026-10-01', '17:45'])
  assert.deepEqual(r.content, {
    text: '您好，這是客戶原文。', from: { name: '陳客戶', email: 'chen@client.example.test' }, subject: '原本的主旨',
    forward_note: '請幫忙處理，謝謝。', forwarded_by: { name: '業務甲', email: `a@${OWN}` }, missing_original: false, to: ['sales@own.example.test'], sent_at: '2026-10-02 09:12',
  })
})

test('轉寄日期的其他寫法：上午、中午 12 點、帶星期、英文 Gmail', () => {
  const at = (date) => { const r = parse(mail({ from: staff, body: b64(fwd('陳客戶 <chen@client.example.test>', date)) })); return `${r.date} ${r.time}` }
  assert.equal(at('2026年10月5日 上午12:05'), '2026-10-05 00:05')
  assert.equal(at('2026年10月5日 下午12:20'), '2026-10-05 12:20')
  assert.equal(at('2026年10月5日 週一 下午4:20'), '2026-10-05 16:20')
  assert.equal(at('2026年10月5日 16:20'), '2026-10-05 16:20')
  assert.equal(at('Mon, Oct 5, 2026 at 4:20 PM'), '2026-10-05 16:20')
})

test('英文的轉寄區塊也認得', () => {
  const body = 'FYI\n\n---------- Forwarded message ---------\nFrom: Chen <chen@client.example.test>\nDate: Mon, Oct 5, 2026 at 4:20 PM\nSubject: Hello\nTo: <a@own.example.test>\n\nOriginal text\n'
  const r = parse(mail({ from: staff, body: b64(body) }))
  assert.deepEqual([r.content.text, r.content.from.email, r.content.subject, r.content.forward_note], ['Original text', 'chen@client.example.test', 'Hello', 'FYI'])
})

test('同事轉同事再轉一次：找到第一個不是自己公司的寄件人', () => {
  const inner = fwd('陳客戶 <chen@client.example.test>')
  const r = parse(mail({ from: staff, body: b64(fwd(`業務乙 <b@${OWN}>`, '2026年10月2日 上午9:00', inner)) }))
  assert.deepEqual([r.content.from.email, r.date, r.content.text], ['chen@client.example.test', '2026-10-01', '您好，這是客戶原文。'])
})

test('自己公司寄的、又找不到客戶原文：讀得進來，但標出來，不把同事當客戶（R-2）', () => {
  const r = parse(mail({ from: staff, body: b64('請看附件') }))
  assert.equal(r.ok, true)
  assert.equal(r.content.missing_original, true)
  assert.equal(r.content.from, null)
  assert.equal(r.content.forwarded_by.email, `a@${OWN}`)
})

test('網域要整段相同，不會把長得像的網域當成自己公司', () => {
  const r = parse(mail({ from: 'x <x@not-own.example.test>', body: b64(BODY) }))
  assert.equal(r.content.missing_original, false)
  const sub = parse(mail({ from: `x <x@MAIL.${OWN.toUpperCase()}>`, body: b64(BODY) }))
  assert.equal(sub.content.missing_original, true, '子網域算自己公司，大小寫不分')
})

test('讀不進來的信回錯誤，不當掉、不留亂碼（INT-08）', () => {
  const codes = (b) => { const r = parse(b); assert.equal(r.ok, false); assert.match(r.error.message, /[一-鿿]/); assert.equal(r.content, undefined); return r.error.code }
  assert.equal(codes(mail({ body: '這不是 base64 !!!' })), 'decode')
  assert.equal(codes(mail({ cte: '8bit', body: Buffer.from([0xff, 0xfe, 0xff]) })), 'decode')
  assert.equal(codes(mail({ type: 'text/plain; charset=x-unknown-9', body: b64(BODY) })), 'decode')
  assert.equal(codes(mail({ type: 'text/html; charset=utf-8', body: b64('<p>hi</p>') })), 'no_text')
  assert.equal(codes(mail({ body: '' })), 'no_text')
  assert.equal(codes(mail({ date: 'not a date', body: b64(BODY) })), 'date')
  assert.equal(codes(mail({ from: staff, body: b64(fwd('陳客戶 <chen@client.example.test>', '上個月')) })), 'date')
  assert.equal(codes(bytes('隨便的文字，不是信')), 'not_email')
  assert.equal(codes(new Uint8Array(0)), 'not_email')
})

test('亂改信件的任何一段都不會當掉，只會讀到內容或回錯誤', () => {
  const base = Buffer.from(mail({ from: staff, body: b64(fwd('陳客戶 <chen@client.example.test>')) }))
  let seed = 7
  const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
  for (let i = 0; i < 400; i++) {
    const b = Buffer.from(base)
    for (let k = 0; k < 5; k++) b[rnd(b.length)] = rnd(256)
    const r = parse(new Uint8Array(b.subarray(0, 1 + rnd(b.length))))
    assert.equal(typeof r.ok, 'boolean')
    if (r.ok) assert.ok(!r.content.text.includes('�'))
  }
})
