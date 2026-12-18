// 寄信出口的讀信入口（步驟 9，EXT-01、TECH-02、TECH-03）。用假的 fetch，不連網路。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGmail, MailError } from './gmail.js'

const b64url = (text) => Buffer.from(text, 'utf8').toString('base64url')
const json = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data })

function fake(answers) {
  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET' })
    if (String(url).includes('oauth2')) return json(200, { access_token: 'token' })
    const hit = answers.find(([part]) => String(url).includes(part))
    return hit ? json(hit[1], hit[2]) : json(404, { error: {} })
  }
  return { calls, gmail: createGmail({ fetch, env: () => 'x' }) }
}

test('讀郵件串：回信件編號與收信時間，只用 GET', async () => {
  const { calls, gmail } = fake([['/threads/t-1?', 200, { messages: [{ id: 'm1', threadId: 't-1', internalDate: '1792000000000' }, { id: 'm2', threadId: 't-1', internalDate: '1792000060000' }] }]])
  assert.deepEqual(await gmail.thread('t-1'), [
    { id: 'm1', threadId: 't-1', receivedAt: 1792000000000 },
    { id: 'm2', threadId: 't-1', receivedAt: 1792000060000 },
  ])
  assert.ok(calls.filter((c) => !c.url.includes('oauth2')).every((c) => c.method === 'GET'))
})

test('郵件串不存在回空清單；搜尋沒結果回空清單', async () => {
  const { gmail } = fake([['/messages?', 200, { resultSizeEstimate: 0 }]])
  assert.deepEqual(await gmail.thread('nothing'), [])
  assert.deepEqual(await gmail.search('subject:"A-1"'), [])
})

test('搜尋帶條件查信件編號', async () => {
  const { calls, gmail } = fake([['/messages?', 200, { messages: [{ id: 'm9', threadId: 't-9' }] }]])
  assert.deepEqual(await gmail.search('subject:"T1-2610-001"'), [{ id: 'm9', threadId: 't-9' }])
  const url = new URL(calls.at(-1).url)
  assert.equal(url.searchParams.get('q'), 'subject:"T1-2610-001"')
})

test('原始信解成位元組，附大小與收信時間', async () => {
  const eml = 'From: a@example.com\r\nSubject: hi\r\n\r\n內文'
  const { gmail } = fake([['/messages/m1?', 200, { id: 'm1', threadId: 't-1', internalDate: '1792000000000', sizeEstimate: 80, raw: b64url(eml) }]])
  const mail = await gmail.raw('m1')
  assert.equal(new TextDecoder().decode(mail.bytes), eml)
  assert.deepEqual([mail.id, mail.threadId, mail.receivedAt, mail.size], ['m1', 't-1', 1792000000000, 80])
})

test('沒有讀信權限：說明要重新授權，訊息不帶規則編號', async () => {
  const { gmail } = fake([['/threads/', 403, { error: { status: 'PERMISSION_DENIED' } }]])
  await assert.rejects(gmail.thread('t-1'), (e) => e instanceof MailError && e.code === 'gmail_read_auth' && !/[（(][A-Z]+-\d+/.test(e.message))
})

test('其他錯誤丟 gmail_read；信不見了（404）讀原始信也是', async () => {
  const { gmail } = fake([['/messages?', 500, {}]])
  await assert.rejects(gmail.search('x'), (e) => e.code === 'gmail_read')
  await assert.rejects(gmail.raw('gone'), (e) => e.code === 'gmail_read')
})

test('搜尋結果超過一頁會接著翻（最多五頁）', async () => {
  const { calls, gmail } = fake([['pageToken=p2', 200, { messages: [{ id: 'b', threadId: 't' }] }], ['/messages?', 200, { messages: [{ id: 'a', threadId: 't' }], nextPageToken: 'p2' }]])
  assert.deepEqual((await gmail.search('q')).map((m) => m.id), ['a', 'b'])
  assert.equal(calls.filter((c) => c.url.includes('/messages?')).length, 2)
})

test('原始信沒有收信時間：當成讀不到，不猜日期', async () => {
  const { gmail } = fake([['/messages/m1?', 200, { id: 'm1', raw: b64url('x') }]])
  await assert.rejects(gmail.raw('m1'), (e) => e.code === 'gmail_read')
})

test('讀信的存取權杖在一分鐘內沿用，不用每讀一次就換一次', async () => {
  const { calls, gmail } = fake([['/messages?', 200, {}]])
  await gmail.search('a')
  await gmail.search('b')
  assert.equal(calls.filter((c) => c.url.includes('oauth2')).length, 1)
})
