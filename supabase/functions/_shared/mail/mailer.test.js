// 寄出流程的測試（m-b，T-5；設計 AC-4、AC-10、AC-12）。Gmail 和資料庫都是假的，不會寄出任何信。執行：node --test
// 用真的資料庫跑的在 tests/acceptance/mail.js。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createGmail } from './gmail.js'
import { createMailer } from './mailer.js'
import { buildMessage } from './message.js'
import { followup, mailData, quote, weekly } from './fixtures.js'

const ID = '11111111-1111-4111-8111-111111111111'
const SECRETS = { GMAIL_CLIENT_ID: 'fake-client-7001', GMAIL_CLIENT_SECRET: 'fake-secret-7002', GMAIL_REFRESH_TOKEN: 'fake-refresh-7003' }
const json = (status, body) => new Response(JSON.stringify(body), { status })
const OK = () => json(200, { id: 'gm-1', threadId: 'th-1' })

function setup({ data = mailData(), send = OK, token = () => json(200, { access_token: 'fake-access-7004' }), store = {}, secret = 'cron-7005', build } = {}) {
  const sent = []
  const logs = []
  const fetch = async (url, init) => {
    if (String(url).includes('oauth2')) return token()
    sent.push(init.body)
    return send(sent.length)
  }
  const ref = { ...data.ref, id: ID, case_id: ID, client_code: 'T1' }
  const mailer = createMailer({
    cronSecret: () => secret,
    build,
    gmail: createGmail({ fetch, env: (n) => SECRETS[n], timeoutMs: 50 }),
    store: {
      whoami: async () => ({ personId: 'p1', clientCode: 'T1', role: 'manager' }), refForUser: async () => ref, refForSystem: async () => ref, isOwner: async () => true,
      load: async () => data, findLog: async () => logs.find((l) => ['sending', 'sent'].includes(l.status)) ?? null,
      insertLog: async (row) => { const r = { id: `log-${logs.length + 1}`, ...row }; logs.push(r); return r },
      updateLog: async (id, patch) => { Object.assign(logs.find((l) => l.id === id), patch) },
      ...store,
    },
  })
  return { ...mailer, sent, logs }
}
const mail = { ...followup, refId: ID, token: 'jwt-7006' }

// 測試時不讓錯誤紀錄洗版，同時收集起來檢查有沒有洩漏密鑰
const printed = []
console.error = (...args) => printed.push(args.join(' '))

test('寄成功：一筆 sent，實際收件人與副本都是測試信箱，寄出日是基準日（AC-8 的流程部分）', async () => {
  const m = setup()
  const r = await m.sendMail(mail)
  assert.deepEqual(r, { ok: true, mailLogId: 'log-1', gmailMessageId: 'gm-1', gmailThreadId: 'th-1', sentOn: '2026-10-14' })
  assert.equal(m.logs.length, 1)
  const { status, actual_to, actual_cc, original_to, original_cc, sent_on, gmail_thread_id, sent_by_person_id, ref_id } = m.logs[0]
  assert.deepEqual({ status, actual_to, actual_cc, original_to, original_cc, sent_on, gmail_thread_id, sent_by_person_id, ref_id }, {
    status: 'sent', actual_to: ['box@example.test'], actual_cc: ['box@example.test'], original_to: ['window@client.example.test'], original_cc: ['t1-sales@example.test'],
    sent_on: '2026-10-14', gmail_thread_id: 'th-1', sent_by_person_id: 'p1', ref_id: ID,
  })
})

test('測試信箱沒設定好、測試模式沒開、檢查沒過 → 沒有呼叫 Gmail，留一筆 failed（AC-4、R-6）', async () => {
  for (const [code, data] of [['test_mailbox_invalid', mailData({ settings: { test_mailbox: 'a@x.example.test,b@x.example.test' } })], ['test_mode_off', mailData({ settings: { test_mode: false } })], ['no_owner', mailData({ owner: null })]]) {
    const m = setup({ data })
    const r = await m.sendMail(mail)
    assert.deepEqual([r.ok, r.code, r.unknown, r.mailLogId], [false, code, false, 'log-1'])
    assert.equal(m.sent.length, 0)
    assert.deepEqual([m.logs.length, m.logs[0].status, m.logs[0].error_code, m.logs[0].actual_to], [1, 'failed', code, []])
  }
})

test('組好的信被夾帶別的收件人 → recipient_blocked，沒有呼叫 Gmail（AC-4、INV-2）', async () => {
  const extra = (line) => (...args) => { const m = buildMessage(...args); return { ...m, raw: `${line}\r\n${m.raw}` } }
  for (const line of ['Bcc: window@client.example.test', 'Cc: window@client.example.test', 'Reply-To: window@client.example.test']) {
    const m = setup({ build: extra(line) })
    const r = await m.sendMail(mail)
    assert.deepEqual([r.ok, r.code, m.sent.length, m.logs.length, m.logs[0].status, m.logs[0].actual_to], [false, 'recipient_blocked', 0, 1, 'failed', []], line)
  }
})

test('Gmail 明確拒絕 → failed，可以再寄；授權失效 → gmail_auth，沒有寄出（AC-10、FUP-08）', async () => {
  const m = setup({ send: (n) => (n === 1 ? json(400, { error: { status: 'INVALID_ARGUMENT' } }) : OK()) })
  assert.deepEqual([(await m.sendMail(mail)).code, m.logs[0].status, m.logs[0].sent_on], ['gmail_rejected', 'failed', null])
  assert.equal((await m.sendMail(mail)).ok, true)

  for (const token of [() => json(400, { error: 'invalid_grant' }), () => { throw new Error('offline') }, () => json(200, {})]) {
    const a = setup({ token })
    const r = await a.sendMail(mail)
    assert.deepEqual([r.code, r.unknown, a.sent.length, a.logs[0].status], ['gmail_auth', false, 0, 'failed'])
  }
  assert.equal((await setup({ send: () => json(401, {}) }).sendMail(mail)).code, 'gmail_auth')
})

test('逾時、斷線、5xx、說成功卻沒有信件編號 → 結果不明，維持 sending，再按也不會再寄（AC-10、INV-5）', async () => {
  for (const send of [() => json(503, {}), () => { throw new Error('reset') }, () => json(200, {}), () => new Response('x', { status: 502 }), () => json(408, {})]) {
    const data = mailData()
    const m = setup({ data, send })
    const r = await m.sendMail(mail)
    assert.deepEqual([r.ok, r.code, r.unknown, r.mailLogId, m.logs[0].status], [false, 'send_unknown', true, 'log-1', 'sending'])
    assert.equal(m.logs[0].sent_on, '2026-10-14', '留著寄出日，之後改成已寄出時用得到')
    data.log = m.logs[0]
    const again = await m.sendMail(mail)
    assert.deepEqual([again.code, again.unknown, again.mailLogId, m.sent.length], ['send_unknown', true, 'log-1', 1])
  }
})

test('寫不進「寄送中」→ 沒有呼叫 Gmail；資料庫說重複 → 不寄（AC-9、AC-10）', async () => {
  const down = setup({ store: { insertLog: async () => { throw new Error('db') } } })
  assert.deepEqual([(await down.sendMail(mail)).code, down.sent.length], ['log_failed', 0])
  const load = setup({ store: { load: async () => { throw new Error('db') } } })
  assert.deepEqual([(await load.sendMail(mail)).code, load.sent.length], ['log_failed', 0])
  for (const [status, code, unknown] of [['sent', 'already_sent', false], ['sending', 'send_unknown', true]]) {
    const dup = setup({ store: { insertLog: async () => { throw Object.assign(new Error(), { duplicate: true }) }, findLog: async () => ({ id: 'log-0', status, sent_on: '2026-10-12' }) } })
    const r = await dup.sendMail(mail)
    assert.deepEqual([r.code, r.unknown, r.mailLogId, r.sentOn, dup.sent.length], [code, unknown, 'log-0', '2026-10-12', 0])
  }
})

test('信寄出了但紀錄更新失敗 → 重試寫紀錄、不重寄，仍回報已寄出', async () => {
  let tries = 0
  const m = setup({ store: { updateLog: async () => { tries += 1; throw new Error('db') } } })
  const r = await m.sendMail(mail)
  assert.deepEqual([r.ok, tries, m.sent.length, m.logs[0].status], [true, 3, 1, 'sending'])
  assert.ok(printed.some((l) => l.includes('log-1') && l.includes('gm-1')), '信件編號留在後端紀錄')
})

test('沒有權限：預覽和寄出都只有代碼和固定訊息，不讀其他資料、不寫紀錄（INV-7、AC-7）', async () => {
  const no = { whoami: async () => null }
  const cases = [[no, mail], [{ refForUser: async () => null }, mail], [{ isOwner: async () => false }, mail],
    [{ whoami: async () => ({ personId: 'p', clientCode: 'T1', role: 'sales' }) }, { ...weekly, refId: ID, token: 'x' }], [{ whoami: async () => ({ personId: 'p', clientCode: 'T1', role: 'gm' }) }, { kind: 'test', subject: 'a', text: 'b', token: 'x' }],
    [{}, { ...mail, token: '' }], [{}, { ...mail, token: null }],
    [{}, { ...weekly, refId: ID, cronSecret: 'wrong' }], [{}, { ...weekly, refId: ID, cronSecret: null }], [{}, { ...mail, token: undefined, cronSecret: 'cron-7005' }]]
  for (const [store, m] of cases) {
    let loaded = 0
    const s = setup({ store: { load: async () => { loaded += 1 }, ...store } })
    for (const run of [s.previewMail, s.sendMail]) {
      const r = await run(m)
      assert.deepEqual(r, { ok: false, code: 'not_allowed', message: '找不到這筆資料，或你沒有權限寄這封信' })
    }
    assert.deepEqual([loaded, s.logs.length, s.sent.length], [0, 0, 0])
  }
})

test('排程：密鑰正確可以寄週報，按的人是空的；沒設定密鑰就一律不行（審查必補 7）', async () => {
  const data = mailData({ kind: 'weekly_report' })
  const m = setup({ data })
  const job = { ...weekly, refId: ID, cronSecret: 'cron-7005' }
  assert.equal((await m.sendMail(job)).ok, true)
  assert.equal(m.logs[0].sent_by_person_id, null)
  for (const secret of ['', undefined]) assert.equal((await setup({ data, secret }).sendMail({ ...job, cronSecret: secret ?? '' })).code, 'not_allowed')
})

test('預覽：看到原收件人、實際內容、寄出日；不寄、不留紀錄（R-8）', async () => {
  const m = setup()
  const p = await m.previewMail(mail)
  assert.deepEqual([p.ok, p.sentOn, p.problems], [true, '2026-10-14', []])
  assert.deepEqual(p.to, [{ name: '王小明', email: 'window@client.example.test' }])
  assert.deepEqual(p.cc, [{ name: '業務一號', email: 't1-sales@example.test' }])
  assert.match(p.subject, /^\[測試\] /)
  assert.match(p.text, /原收件人：王小明/)
  assert.deepEqual([m.sent.length, m.logs.length], [0, 0])
  const bad = await setup({ data: mailData({ owner: null }) }).previewMail(mail)
  assert.deepEqual([bad.ok, bad.code, bad.to.length], [false, 'no_owner', 1])
})

test('報價信附上 PDF；傳不能傳的欄位 → bad_input，什麼都沒做（AC-5、AC-6）', async () => {
  const m = setup({ data: mailData({ kind: 'quote' }) })
  assert.equal((await m.sendMail({ ...quote, refId: ID, token: 'x' })).ok, true)
  assert.match(m.sent[0], /filename="Q-T1-261014-01\.pdf"/)
  const bad = await m.sendMail({ ...mail, bcc: 'x@example.test' })
  assert.deepEqual([bad.code, m.sent.length, m.logs.length], ['bad_input', 1, 1])
})

test('密鑰與權杖不出現在回傳、寄信紀錄、後端紀錄（AC-12、INV-6）', async () => {
  const seen = []
  for (const send of [OK, () => json(400, { error: { status: 'X', message: 'fake-access-7004' } }), () => json(503, {}), () => { throw new Error('fake-access-7004') }]) {
    const m = setup({ send })
    seen.push(JSON.stringify(await m.sendMail(mail)), JSON.stringify(m.logs))
  }
  assert.ok(printed.length > 0)
  assert.doesNotMatch([...seen, ...printed].join('\n'), /fake-|cron-7005|jwt-7006|700[1-6]/)
})
