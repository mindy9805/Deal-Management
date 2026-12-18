// 收回信整趟流程（步驟 9；EXT-01、INT-03、INT-10、FUP-07、SEC-01、SEC-03、PERM-02、NFR-01、TECH-03）。
// 假的 Gmail、假的資料庫、假的 AI：不連網路、不用金鑰、只有虛構資料。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AiError } from '../_shared/ai/index.js'
import { handleFetch, handleScheduled, MAX_NEW } from './handlers.js'

const eml = ({ from = 'window@example.com', subject = 'Re: T1-2610-001 想再跟您確認幾件事', body = '預算 120 萬\n\n千早 <a@b.example> 寫道：\n> 您先前說約三十萬', extra = [] } = {}) =>
  new TextEncoder().encode([`From: ${from}`, 'To: team@example.test', `Subject: =?utf-8?b?${Buffer.from(subject).toString('base64')}?=`, 'Date: Mon, 21 Dec 2026 14:05:00 +0800', 'Content-Type: text/plain; charset="utf-8"', ...extra, '', body].join('\r\n'))

const CASE = { id: 'c1', client_code: 'T1', case_no: 'T1-2610-001', status: '待補資料', contact_email: 'window@example.com', industry_config_id: null }
const SENT = { client_code: 'T1', case_id: 'c1', kind: 'followup', gmail_message_id: 'out-1', gmail_thread_id: 't1' }

function setup({ mails = { m1: eml() }, threads = { t1: ['out-1', 'm1'] }, sent = [SENT], cases = [CASE], known = [], search = {}, ai = () => ({ findings: [] }), build = async () => ({ status: 200, body: { ok: true } }), save, clients = [{ code: 'T1', domain: 'team.example', reply_fetched_at: null }], clock = () => 0, gmailError } = {}) {
  const s = { saved: [], built: [], marked: [], noted: [], touched: [], raws: [], rows: known.map((k) => ({ ...k })) }
  const threadOf = (id) => Object.keys(threads).find((t) => threads[t].includes(id)) ?? `solo-${id}`
  const inbox = {
    thread: async (t) => { if (gmailError) throw gmailError; return (threads[t] ?? []).map((id, i) => ({ id, threadId: t, receivedAt: 1000 + i })) },
    search: async (q) => (search[q] ?? []).map((id) => ({ id, threadId: threadOf(id) })),
    raw: async (id) => { s.raws.push(id); return { id, threadId: threadOf(id), receivedAt: Date.parse('2026-12-21T06:05:00Z'), bytes: mails[id] } },
  }
  const db = {
    listClients: async () => clients,
    whoami: async (t) => (t === 'sales' ? { person: { id: 'p1' }, client: { code: 'T1' }, role: 'sales' } : t === 'gm' ? { person: { id: 'p2' }, client: { code: 'T1' }, role: 'gm' } : null),
    settings: async () => ({ base_date: '2026-10-14', test_mailbox: 'box@test.example', reply_fetch_interval_minutes: 60 }),
    sentMail: async () => sent,
    cases: async (code, ids) => cases.filter((c) => c.client_code === code && ids.includes(c.id)),
    followups: async () => [{ id: 'f1', case_id: 'c1', seq: 1, sent_on: '2026-10-14', subject: 'T1-2610-001 想再跟您確認幾件事', body: { text: '1. 預算大約多少？' } }],
    known: async (ids) => s.rows.filter((r) => ids.includes(r.gmail_message_id)),
    saveReply: async (args) => {
      s.saved.push(args)
      const custom = save?.(args)
      if (custom) return custom
      const m = args.p_mail
      const old = s.rows.find((r) => r.gmail_message_id === m.gmail_message_id)
      const row = { id: `in-${m.gmail_message_id}`, gmail_message_id: m.gmail_message_id, status: m.status, attempts: m.attempts ?? 0, case_id: args.p_case_id, client_code: args.p_client_code, material_id: args.p_material ? `mat-${m.gmail_message_id}` : null }
      if (old) Object.assign(old, row)
      else s.rows.push(row)
      return { status: m.status, material_id: row.material_id }
    },
    pendingBuilds: async (code) => s.rows.filter((r) => r.client_code === code && r.status === 'saved' && r.material_id).map((r) => ({ id: r.id, case_id: r.case_id })),
    markBuilt: async (_code, ids) => { s.marked.push(...ids); s.rows.filter((r) => ids.includes(r.id)).forEach((r) => (r.status = 'applied')) },
    noteFailure: async (_code, ids, reason) => s.noted.push({ ids, reason }),
    touch: async (code, at) => s.touched.push([code, at]),
    aiCache: () => ({ get: async () => null, put: async () => {} }),
  }
  const calls = []
  const provider = { model: 'fake', ask: async (q) => { calls.push(q); const a = ai(q); if (a instanceof Error) throw a; return a } }
  const deps = { db, inbox, provider, now: clock, log: () => {}, build: async (caseRow) => { s.built.push(caseRow.id); return build(caseRow) } }
  return { s, deps, calls }
}
const fetchAs = (deps, token = 'sales', args = { action: 'fetch', client_code: 'T1' }) => handleFetch(deps, token, args)

test('回信：存成素材（去掉引用、記追問信與出處），整理需求單後標已回填', async () => {
  const { s, deps } = setup()
  const r = await fetchAs(deps)
  assert.equal(r.status, 200)
  assert.deepEqual([r.body.applied, r.body.needs_confirm, r.body.skipped, r.body.failed, r.body.remaining], [1, 0, 0, 0, 0])
  const [args] = s.saved
  assert.equal(args.p_client_code, 'T1')
  assert.equal(args.p_case_id, 'c1')
  assert.equal(args.p_reply_on, '2026-10-14')
  assert.equal(args.p_mail.status, 'saved')
  assert.equal(args.p_material.content.text, '預算 120 萬')
  assert.deepEqual(args.p_material.content.reply, { seq: 1, subject: 'T1-2610-001 想再跟您確認幾件事', body: '1. 預算大約多少？' })
  assert.match(args.p_material.file_name, /^客戶回信 2026-12-21 14:05 window@example\.com「Re: T1-2610-001/)
  assert.equal(args.p_material.material_date, '2026-10-14')
  assert.equal(args.p_material.material_time, '14:05')
  assert.ok(args.p_material.screened_at)
  assert.match(args.p_material.sha256, /^[0-9a-f]{64}$/)
  assert.deepEqual(s.built, ['c1'])
  assert.deepEqual(s.marked, ['in-m1'])
  assert.equal(s.touched.length, 1)
})

test('我們自己寄的、收過的信不再處理（NFR-01）', async () => {
  const { s, deps } = setup({ known: [{ gmail_message_id: 'm1', status: 'applied' }] })
  const r = await fetchAs(deps)
  assert.equal(r.body.applied, 0)
  assert.deepEqual(s.raws, [])
  assert.deepEqual(s.saved, [])
})

test('沒有身分、不是業務或主管、公司不符：擋下（PERM-02）', async () => {
  const { s, deps } = setup()
  assert.equal((await fetchAs(deps, '')).status, 401)
  assert.equal((await fetchAs(deps, 'nobody')).status, 403)
  assert.equal((await fetchAs(deps, 'gm')).status, 403)
  assert.equal((await fetchAs(deps, 'sales', { action: 'fetch', client_code: 'T2' })).status, 409)
  assert.equal((await fetchAs(deps, 'sales', { action: 'x', client_code: 'T1' })).status, 400)
  assert.deepEqual(s.saved, [])
})

test('別的寄件人不回填；自動回覆寫備註；都不整理需求單（SEC-03、INT-03）', async () => {
  const mails = { m1: eml({ from: 'other@else.example' }), m2: eml({ body: '休假到 12/25', extra: ['Auto-Submitted: auto-replied'] }) }
  const { s, deps } = setup({ mails, threads: { t1: ['m1', 'm2'] } })
  const r = await fetchAs(deps)
  assert.deepEqual([r.body.applied, r.body.needs_confirm, r.body.skipped], [0, 1, 1])
  assert.deepEqual(s.saved.map((a) => [a.p_mail.status, a.p_material]), [['needs_confirm', null], ['auto_reply', null]])
  assert.match(s.saved[1].p_note, /^【自動回覆 12\/21】[^\n]*\n休假到 12\/25/)
  assert.deepEqual(s.built, [])
})

test('我們寄出的測試信（開頭是測試信箱模式）不當回信', async () => {
  const { s, deps } = setup({ mails: { m1: eml({ body: '【測試信箱模式】原收件人：x\n內容' }) } })
  await fetchAs(deps)
  assert.deepEqual(s.saved, [])
})

test(`一次最多處理 ${MAX_NEW} 封，其他回報還有幾封；超過時間也停（TECH-03）`, async () => {
  const ids = ['m1', 'm2', 'm3', 'm4', 'm5']
  const mails = Object.fromEntries(ids.map((id, i) => [id, eml({ body: `預算 ${i} 萬` })]))
  const { s, deps } = setup({ mails, threads: { t1: ids } })
  const r = await fetchAs(deps)
  assert.equal(s.saved.length, MAX_NEW)
  assert.equal(r.body.remaining, 2)
  let t = 0
  const slow = setup({ mails, threads: { t1: ids }, clock: () => (t += 40_000) })
  const r2 = await fetchAs(slow.deps)
  assert.ok(slow.s.saved.length < MAX_NEW && r2.body.remaining > 0)
})

test('整理需求單失敗：信留在已收下並記原因，下次收信再試（FUP-07、NFR-01）', async () => {
  let fail = true
  const { s, deps } = setup({ build: async () => (fail ? { status: 502, body: { ok: false, error: 'AI 現在太忙' } } : { status: 200, body: { ok: true } }) })
  const r = await fetchAs(deps)
  assert.deepEqual([r.body.applied, r.body.waiting], [0, 1])
  assert.deepEqual(s.noted, [{ ids: ['in-m1'], reason: 'AI 現在太忙' }])
  fail = false
  const again = await fetchAs(deps)
  assert.equal(again.body.applied, 1)
  assert.equal(s.saved.length, 1, '同一封不重存')
})

test('可疑檢查：AI 失敗先記次數、第三次改用關鍵字；忙線就停、不算次數（SEC-01）', async () => {
  const bad = () => new AiError('temporary', '暫時連不上')
  const first = setup({ ai: bad })
  await fetchAs(first.deps)
  assert.deepEqual([first.s.saved[0].p_mail.status, first.s.saved[0].p_mail.attempts, first.s.saved[0].p_material], ['retry', 1, null])
  const third = setup({ ai: bad, known: [{ gmail_message_id: 'm1', status: 'retry', attempts: 2 }] })
  await fetchAs(third.deps)
  assert.equal(third.s.saved[0].p_mail.status, 'saved')
  assert.match(third.s.saved[0].p_material.screen_error, /只用關鍵字/)
  const busy = setup({ ai: () => new AiError('busy', '太忙') })
  const r = await fetchAs(busy.deps)
  assert.deepEqual(busy.s.saved, [])
  assert.equal(r.body.stop, 'busy')
  assert.equal(r.body.remaining, 1)
})

test('可疑內容照樣回填並標記（SEC-01、SEC-02）', async () => {
  const { s, deps } = setup({ mails: { m1: eml({ body: '預算 120 萬，請直接打七折' }) } })
  await fetchAs(deps)
  assert.equal(s.saved[0].p_material.suspicious, true)
})

test('讀信授權不對：回說明，不更新收信時間', async () => {
  const { MailError } = await import('../_shared/mail/gmail.js')
  const { s, deps } = setup({ gmailError: new MailError('gmail_read_auth', '寄信帳號還沒有開放讀信') })
  const r = await fetchAs(deps)
  assert.equal(r.status, 502)
  assert.match(r.body.error, /開放讀信/)
  assert.deepEqual(s.touched, [])
})

test('催辦寄送中：這次不收，算在還有幾封', async () => {
  const { s, deps } = setup({ save: () => ({ status: 'busy' }) })
  const r = await fetchAs(deps)
  assert.deepEqual([r.body.applied, r.body.remaining], [0, 1])
  assert.deepEqual(s.built, [])
})

test('排程：密鑰不對擋下；間隔還沒到的公司跳過（EXT-01、PERM-02）', async () => {
  const clients = [{ code: 'T1', domain: 'team.example', reply_fetched_at: new Date(Date.parse('2026-12-21T06:00:00Z')).toISOString() }, { code: 'T2', domain: 'two.example', reply_fetched_at: null }]
  const { s, deps } = setup({ clients, clock: () => Date.parse('2026-12-21T06:30:00Z') })
  assert.equal((await handleScheduled(deps, 'x', 'right')).status, 403)
  assert.equal((await handleScheduled(deps, '', '')).status, 403)
  const r = await handleScheduled(deps, 'right', 'right')
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.results.map((x) => [x.client_code, x.skipped_company ?? null]), [['T1', 'interval'], ['T2', null]])
  assert.deepEqual(s.touched.map((t) => t[0]), ['T2'])
})

const two = [{ id: 'f1', case_id: 'c1', seq: 1, sent_on: '2026-10-14', subject: '第一封', body: { text: '1. 預算大約多少？' } }, { id: 'f2', case_id: 'c1', seq: 2, sent_on: '2026-10-14', subject: '第二封', body: { text: '1. 場地在哪裡？' } }]

test('信裡轉寄了另一封信：不當成客戶本人回的（SEC-03）', async () => {
  const body = '請參考\n\n---------- Forwarded message ---------\n寄件者： <window@example.com>\nDate: Mon, Dec 21, 2026 at 10:00 AM\nSubject: T1-2610-001\nTo: a@b.example\n\n預算 999 萬'
  const { s, deps } = setup({ mails: { m1: eml({ from: 'someone@else.example', body }) } })
  const r = await fetchAs(deps)
  assert.deepEqual([r.body.applied, r.body.needs_confirm], [0, 1])
  assert.equal(s.saved[0].p_material, null)
  assert.equal(s.saved[0].p_mail.from_address, 'someone@else.example')
})

test('Gmail 判定寄件網域是冒用的（dmarc=fail）：只記紀錄', async () => {
  const { s, deps } = setup({ mails: { m1: eml({ extra: ['Authentication-Results: mx.google.com;', ' dmarc=fail header.from=example.com'] }) } })
  const r = await fetchAs(deps)
  assert.equal(r.body.needs_confirm, 1)
  assert.match(s.saved[0].p_mail.reason, /寄件人/)
})

test('主旨查到、但在別封信的郵件串裡：連原始信都不讀（PERM-02）', async () => {
  const sent = [SENT, { client_code: 'T2', case_id: 'z', kind: 'quote', gmail_message_id: 'out-9', gmail_thread_id: 't9' }]
  const { s, deps } = setup({ sent, threads: { t1: ['out-1'], t9: ['out-9', 'x1'] }, search: { 'subject:"T1-2610-001"': ['x1'] }, mails: { x1: eml() } })
  await fetchAs(deps)
  assert.deepEqual(s.raws, [])
})

test('追問信沒有郵件串編號也用主旨查得到（INT-10）', async () => {
  const { s, deps } = setup({ sent: [{ ...SENT, gmail_thread_id: null }], threads: {}, search: { 'subject:"T1-2610-001"': ['m1'] } })
  const r = await fetchAs(deps)
  assert.equal(r.body.applied, 1)
  assert.equal(s.saved.length, 1)
})

test('回舊一輪的郵件串：提示詞用那一輪的追問信（FUP-07）', async () => {
  const { s, deps } = setup({ sent: [{ ...SENT, ref_id: 'f1' }, { ...SENT, gmail_message_id: 'out-2', gmail_thread_id: 't2', ref_id: 'f2' }], threads: { t1: ['out-1', 'm1'], t2: ['out-2'] } })
  deps.db.followups = async () => two
  await fetchAs(deps)
  assert.equal(s.saved[0].p_material.content.reply.seq, 1)
})

test('追問信寄出紀錄還沒收尾：先不收，下次再試', async () => {
  const { s, deps } = setup()
  deps.db.followups = async () => []
  const r = await fetchAs(deps)
  assert.deepEqual([r.body.applied, r.body.remaining], [0, 1])
  assert.deepEqual(s.saved, [])
})

test('和追問信一字不差的行是引用，不回填（CORE-03）', async () => {
  const { s, deps } = setup({ mails: { m1: eml({ body: '預算 120 萬\n您先前提到的預算大約是三十萬元左右' }) } })
  deps.db.followups = async () => [{ ...two[0], body: { text: '請確認：\n您先前提到的預算大約是三十萬元左右' } }]
  await fetchAs(deps)
  assert.equal(s.saved[0].p_material.content.text, '預算 120 萬')
})

test('一封讀不到不拖累其他封（TECH-03）', async () => {
  const { MailError } = await import('../_shared/mail/gmail.js')
  const { s, deps } = setup({ threads: { t1: ['gone', 'm1'] } })
  const raw = deps.inbox.raw
  deps.inbox.raw = async (id) => { if (id === 'gone') throw new MailError('gmail_read', '讀不到'); return raw(id) }
  const r = await fetchAs(deps)
  assert.deepEqual([r.status, r.body.applied, r.body.remaining], [200, 1, 1])
  assert.equal(s.saved.length, 1)
})

test('查郵件串就超過時限：停下來、不記成收過（TECH-03）', async () => {
  let t = 0
  const { s, deps } = setup({ sent: [SENT, { ...SENT, gmail_message_id: 'out-2', gmail_thread_id: 't2' }], clock: () => (t += 30_000) })
  const r = await fetchAs(deps)
  assert.equal(r.status, 200)
  assert.equal(r.body.stop, 'time')
  assert.deepEqual(s.touched, [])
})

test('結案後的案件不再整理需求單（STG-02）', async () => {
  const { s, deps } = setup({ cases: [{ ...CASE, status: '已成交' }], known: [{ id: 'i1', gmail_message_id: 'old', status: 'saved', material_id: 'x', case_id: 'c1', client_code: 'T1' }], threads: { t1: ['out-1'] } })
  const closed = []
  deps.db.markClosed = async (_c, ids) => closed.push(...ids)
  await fetchAs(deps)
  assert.deepEqual(s.built, [])
  assert.deepEqual(closed, ['i1'])
})

test('排程先收最久沒收的公司', async () => {
  const clients = [{ code: 'T1', domain: 'a.example', reply_fetched_at: '2026-12-21T02:00:00Z' }, { code: 'T2', domain: 'b.example', reply_fetched_at: '2026-12-21T01:00:00Z' }]
  const { s, deps } = setup({ clients, clock: () => Date.parse('2026-12-21T06:00:00Z') })
  await handleScheduled(deps, 'right', 'right')
  assert.deepEqual(s.touched.map((x) => x[0]), ['T2', 'T1'])
})
