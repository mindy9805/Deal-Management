// 收回信的資料讀寫（步驟 9；PERM-02）。用假的 fetch，不連網路。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createReplyData } from './data.js'
import { createSentMail } from './sent-mail.js'

function fake(rows = []) {
  const calls = []
  const fetcher = async (url, init = {}) => {
    const u = new URL(url)
    calls.push({ path: u.pathname.replace('/rest/v1/', ''), params: Object.fromEntries(u.searchParams), method: init.method ?? 'GET', headers: init.headers })
    const data = typeof rows === 'function' ? rows(calls.length) : rows
    return { ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) }
  }
  return { calls, fetcher, options: { url: 'http://db.test', anonKey: 'anon', serviceKey: 'service', fetcher } }
}

test('讀案件、追問、待整理、寫收信時間都帶公司條件（PERM-02）', async () => {
  const { calls, options } = fake()
  const db = createReplyData(options)
  await db.cases('T1', ['c1'])
  await db.followups('T1', ['c1'])
  await db.pendingBuilds('T1')
  await db.markBuilt('T1', ['i1'])
  await db.noteFailure('T1', ['i1'], '原因')
  await db.touch('T1', '2026-12-21T00:00:00Z')
  for (const c of calls) assert.ok(c.params.client_code === 'eq.T1' || (c.path === 'clients' && c.params.code === 'eq.T1'), c.path)
})

test('只有認身分用登入者的權杖', async () => {
  const { calls, options } = fake()
  await createReplyData(options).whoami('tok')
  assert.equal(calls[0].headers.Authorization, 'Bearer tok')
  assert.equal(calls[0].headers.apikey, 'anon')
})

test('寄信紀錄分頁讀完，只發讀取', async () => {
  const { calls, options } = fake((n) => (n === 1 ? Array.from({ length: 1000 }, () => ({})) : [{}]))
  assert.equal((await createSentMail(options)()).length, 1001)
  assert.ok(calls.every((c) => c.method === 'GET' && c.params.status === 'eq.sent'))
})
