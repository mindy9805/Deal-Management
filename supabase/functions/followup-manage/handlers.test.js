import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMailer } from '../_shared/mail/mailer.js'
import { mailData } from '../_shared/mail/fixtures.js'
import { recipientsOf } from '../_shared/mail/message.js'
import { buildRequirement } from '../requirement/rules/build.js'
import { FICTION } from '../requirement/rules/fiction.fixture.js'
import { handleFollowup } from './handlers.js'
import { createFollowupData } from './data.js'
import { shiftDay } from './workdays.js'

const defaultFields = [{ code: 'date', name: '預計開工日' }, { code: 'budget', name: '預算' }]

function setup({ mode = 'preview', flagged = false, noContact = false, previous = null, baseDate = '2026-10-14', conflicts = [], content = { fields: defaultFields }, gmailError = null, swap = null } = {}) {
  const caseRow = { id: 'case', case_no: 'T1-001', client_code: 'T1', contact_name: '林測試', contact_email: noContact ? null : 'window@client.example.test', status: '待補資料' }
  const owner = { id: 'owner', name: '測試業務', active: true, email: 't1-sales@example.test' }
  caseRow.owner_person_id = owner.id
  const settings = { base_date: baseDate, test_mode: true, test_mailbox: 'box@example.test' }
  const version = { id: 'v1', version_no: 1, missing: [{ field_code: 'date', name: '預計開工日' }, { field_code: 'budget', name: '預算' }], field_values: {} }
  const drafts = previous ? [previous] : []
  let log = null
  let refuseFinish = false
  const delivered = []
  const allDays = new Map(Array.from({ length: 45 }, (_, i) => [shiftDay('2026-10-01', i), i === 8 ? 2 : 0]))
  const cfg = { content: {
    ...content,
    reminders: [{ code: 'followup_workdays', value: '3' }],
  } }
  const store = {
    whoami: async (token) => ({ person: { id: token }, client: { code: token === 'other-company' ? 'T2' : 'T1' }, role: token === 'manager' ? 'manager' : 'sales' }),
    caseOf: async (_, code) => code === 'T1' ? caseRow : null,
    owner: async () => caseRow.owner_person_id ? owner : null,
    requirement: async () => version,
    rounds: async () => [...drafts].reverse(),
    mode: async () => mode,
    hasSuspicious: async () => flagged,
    swapState: async () => swap,
    config: async () => cfg,
    conflicts: async () => conflicts,
    calendar: async () => ({ official: allDays, custom: new Set() }),
    settings: async () => settings,
    log: async (token, id) => log?.ref_id === id ? log : null,
    draft: async ({ p_kind }) => {
      if (drafts.at(-1)?.status === 'draft') return drafts.at(-1)
      const row = { id: crypto.randomUUID(), seq: drafts.length + 1, kind: p_kind, status: 'draft' }
      drafts.push(row)
      return row
    },
    claim: async (args) => {
      const row = drafts.find((item) => item.id === args.p_followup_id)
      if (row.send_claim) return false
      Object.assign(row, { send_claim: args.p_claim, body: args.p_body, due_date: args.p_due_date })
      return true
    },
    finish: async ({ p_followup_id, p_due_date, p_sent_on }) => {
      if (refuseFinish) return false
      Object.assign(drafts.find((row) => row.id === p_followup_id), { status: 'sent', due_date: p_due_date, sent_on: p_sent_on, mail_log_id: log.id, send_claim: null })
      return true
    },
    release: async () => { drafts.at(-1).send_claim = null },
    calcReady: async () => ({ ready: false }),
    recordReply: async (args) => {
      Object.assign(drafts.find((row) => row.id === args.p_followup_id), { status: 'replied', replied_on: args.p_reply_on, reply_version_no: version.version_no })
      return true
    },
    recordCall: async (args) => { calls.push(args); return true },
  }
  const calls = []
  const attempts = []
  const mail = createMailer({
    cronSecret: () => '',
    store: {
      whoami: async (token) => ({ personId: token, clientCode: 'T1', role: 'sales' }),
      refForUser: async (_token, _kind, id) => {
        const draft = drafts.find((row) => row.id === id)
        return draft && { ...draft, case_id: caseRow.id }
      },
      isOwner: async (token) => token === 'owner',
      load: async () => mailData({ caseRow, owner, settings, confirmedContact: undefined, log }),
      insertLog: async (row) => (log = { id: 'log', ...row }),
      updateLog: async (_id, values) => { Object.assign(log, values) },
    },
    gmail: { send: async (raw) => {
      attempts.push(raw)
      if (gmailError) throw gmailError
      delivered.push(raw)
      return { id: 'msg', threadId: 'thread' }
    } },
  })
  const run = (action, extra = {}, token = 'owner') => handleFollowup(store, token, { case_no: caseRow.case_no, action, ...extra }, mail)
  return { run, delivered, attempts, drafts, version, caseRow, calls, setFinishFailure: (value) => { refuseFinish = value }, getLog: () => log }
}

const sendArgs = (p) => ({ draft_id: p.draft_id, revision: p.revision, intent: p.kind, selected: p.selected })

test('FUP-01、DEMO-01：預設先預覽，再經共用出口寄一封，保留郵件串', async () => {
  const { run, delivered, drafts, getLog } = setup()
  const { preview } = (await run('begin')).body
  assert.equal(delivered.length, 0)
  assert.match(preview.subject, /^\[測試\] T1-001/)
  assert.match(preview.text, /預計開工日.*\n.*預算/)
  assert.match(preview.text, /原收件人：林測試 <window@client.example.test>/)
  assert.match(preview.text, /原副本：測試業務 <t1-sales@example.test>/)
  await Promise.all([run('send', sendArgs(preview)), run('send', sendArgs(preview))])
  assert.equal(delivered.length, 1)
  assert.deepEqual(recipientsOf(delivered[0]), { to: ['box@example.test'], cc: ['box@example.test'], other: [] })
  assert.equal(drafts[0].mail_log_id, getLog().id)
  assert.equal(getLog().gmail_thread_id, 'thread')
  assert.equal(drafts[0].due_date, '2026-10-19')
})

test('FLOW-03、FUP-02、FUP-03：自動寄、強制預覽、未指派及無窗口信箱', async () => {
  const auto = setup({ mode: 'auto' })
  assert.equal((await auto.run('begin', {}, 'manager')).status, 403)
  assert.equal((await auto.run('begin', {}, 'other-company')).status, 404)
  assert.equal((await auto.run('begin')).body.sent, true)
  const flagged = setup({ mode: 'auto', flagged: true })
  assert.equal((await flagged.run('begin')).body.preview.mode, 'preview')
  assert.equal(flagged.delivered.length, 0)
  const noOwner = setup()
  noOwner.caseRow.owner_person_id = null
  assert.equal((await noOwner.run('begin')).status, 403)
  const phone = setup({ mode: 'auto', noContact: true })
  assert.equal((await phone.run('view')).body.view.can_record_call, true)
  assert.equal((await phone.run('begin')).body.sent, true)
  assert.deepEqual(phone.getLog().original_to, [])
})

test('FUP-01、FLOW-03：勾選同時列在缺項的衝突，只問一次且強制預覽', async () => {
  const system = setup({ mode: 'auto', conflicts: [{ field_code: 'budget', candidates: ['內部備註'] }, { field_code: 'budget' }] })
  const { preview } = (await system.run('begin', { selected: ['budget', 'budget', 'unknown'] })).body
  assert.equal(system.delivered.length, 0)
  assert.equal(preview.mode, 'preview')
  assert.deepEqual(preview.selected, ['budget'])
  assert.match(preview.text, /1\. 預計開工日\n2\. 請告訴我們預算的正確內容/)
  assert.equal(preview.text.match(/預算/g)?.length, 1)
  assert.doesNotMatch(preview.text, /內部備註/)
  assert.equal((await system.run('send', sendArgs(preview))).body.sent, true)
})

test('FUP-01、FLOW-03、REQ-13：合計有衝突時可勾選，預覽只放中性問句和一條比例', async () => {
  const requirement = buildRequirement({ content: FICTION, materials: ['80 束', '100 束'].map((value_text, i) => ({
    id: `mail-${i}`, kind: 'email', file_name: `mail-${i}`, date: `2026-10-0${i + 1}`,
    candidates: [{ field_code: 'stems_total', speaker: 'customer', excerpt: value_text, value_text }],
  })) })
  const system = setup({ mode: 'auto', conflicts: requirement.conflicts, content: FICTION })
  Object.assign(system.version, { missing: requirement.missing, field_values: requirement.fields })
  const { view } = (await system.run('view')).body
  assert.deepEqual(view.conflicts, [{ code: 'stems_total', title: '總束數（自取＋宅配）' }])
  const { preview } = (await system.run('begin', { selected: ['stems_total'] })).body
  assert.equal(system.delivered.length, 0)
  assert.equal(preview.mode, 'preview')
  assert.deepEqual(preview.selected, ['stems_total'])
  assert.match(preview.text, /請告訴我們總束數（自取＋宅配）的正確內容/)
  assert.equal(preview.text.match(/自取與宅配的比例/g)?.length, 1)
  assert.doesNotMatch(preview.text, /80|100/)
})

test('FLOW-03：勾選後衝突若已結清，仍讓業務先確認更新的預覽', async () => {
  const conflicts = [{ field_code: 'budget' }]
  const system = setup({ mode: 'auto', conflicts })
  const { view } = (await system.run('view')).body
  assert.deepEqual(view.conflicts.map(({ code }) => code), ['budget'])
  conflicts[0].resolved_at = '2026-10-14T09:00:00Z'
  const { preview } = (await system.run('begin', { selected: ['budget'] })).body
  assert.equal(system.delivered.length, 0)
  assert.equal(preview.mode, 'preview')
  assert.deepEqual(preview.selected, [])
  assert.doesNotMatch(preview.text, /預算的正確內容/)
  assert.equal((await system.run('send', sendArgs(preview))).body.sent, true)
})

test('FUP-02、FLOW-03：窗口仍待確認時強制預覽，只採用登記信箱，寄出前變更則重新預覽', async () => {
  const system = setup({ mode: 'auto' })
  system.version.field_values.contact_email = { value: 'pending@client.example.test' }
  const override = { to: 'other@example.test', cc: 'cc@example.test' }
  const { preview } = (await system.run('begin', override)).body
  assert.equal(preview.mode, 'preview')
  assert.match(preview.text, /原收件人：林測試 <window@client.example.test>/)
  assert.doesNotMatch(preview.text, /pending@|other@|cc@/)
  system.caseRow.contact_email = system.version.field_values.contact_email.value
  const refreshed = (await system.run('send', { ...sendArgs(preview), ...override })).body
  assert.equal(refreshed.changed, true)
  assert.match(refreshed.preview.text, /原收件人：林測試 <pending@client.example.test>/)
  assert.equal(system.delivered.length, 0)
  assert.equal((await system.run('send', { ...sendArgs(refreshed.preview), ...override })).body.sent, true)
  assert.deepEqual(system.getLog().original_to, ['pending@client.example.test'])
  assert.deepEqual(system.getLog().original_cc, ['t1-sales@example.test'])
  assert.deepEqual(recipientsOf(system.delivered[0]), { to: ['box@example.test'], cc: ['box@example.test'], other: [] })
})

test('FUP-04、FUP-08：催辦必預覽，寄成後若紀錄尚未完成，可接續原封而不用再寄', async () => {
  const old = { id: 'old', kind: 'followup', status: 'sent', seq: 1, sent_on: '2026-10-07', is_imported: true }
  const system = setup({ mode: 'auto', previous: old })
  assert.equal((await system.run('view')).body.view.tracking, 'overdue')
  const { preview } = (await system.run('begin', { intent: 'overdue' })).body
  assert.equal(preview.mode, 'preview')
  assert.equal(system.delivered.length, 0)
  system.setFinishFailure(true)
  assert.equal((await system.run('send', sendArgs(preview))).body.unknown, true)
  system.setFinishFailure(false)
  assert.equal((await system.run('recover')).body.sent, true)
  assert.equal(system.delivered.length, 1)
  assert.equal(system.drafts[1].seq, 2)
  assert.equal(system.drafts[1].due_date, '2026-10-19')
})

test('FUP-07：已回覆退出逾期，更新需求單後只問剩餘項目', async () => {
  const old = { id: 'old', kind: 'followup', status: 'replied', seq: 1, sent_on: '2026-10-07', replied_on: '2026-10-14', reply_version_no: 1 }
  const system = setup({ previous: old })
  assert.equal((await system.run('view')).body.view.tracking, 'reply_pending')
  assert.equal((await system.run('begin')).status, 409)
  system.version.id = 'v2'
  system.version.version_no = 2
  system.version.missing = [{ field_code: 'budget', name: '預算' }]
  const { preview } = (await system.run('begin')).body
  assert.match(preview.text, /1\. 預算/)
  assert.doesNotMatch(preview.text, /預計開工日/)
})

const sentRound = (fields = {}) => ({ id: 'old', kind: 'followup', status: 'sent', seq: 1, sent_on: '2026-10-07', ...fields })

test('FUP-03、STG-06：通話紀錄要有內容才存，只有負責業務能存；有窗口信箱的案件不給電話補件', async () => {
  const phone = setup({ noContact: true })
  assert.equal((await phone.run('call', { note: '   ' })).status, 400)
  assert.equal((await phone.run('call', { note: '窗口說週五給信箱' }, 'manager')).status, 403)
  assert.equal(phone.calls.length, 0)
  assert.equal((await phone.run('call', { note: '  窗口說週五給信箱  ' })).body.call_saved, true)
  assert.deepEqual(phone.calls.map((row) => row.p_note), ['窗口說週五給信箱'])
  assert.equal((await setup().run('view')).body.view.can_record_call, false)
})

test('FUP-07：登記回覆後停算逾期、催辦收起來；對到舊的那封會要求重新整理', async () => {
  const system = setup({ previous: sentRound() })
  assert.equal((await system.run('view')).body.view.can_remind, true)
  assert.equal((await system.run('reply', { followup_id: 'other', replied_on: '2026-10-14' })).status, 409)
  assert.equal((await system.run('reply', { followup_id: 'old', replied_on: '2026-10-14' })).body.reply_saved, true)
  const { view } = (await system.run('view')).body
  assert.deepEqual([view.tracking, view.can_remind, view.can_record_reply], ['reply_pending', false, false])
})

test('FUP-04、FUP-01：系統寄過的追問逾期後催辦，信裡逐條列缺項，到期日從催辦寄出日重算', async () => {
  const system = setup({ previous: sentRound() })
  const { preview } = (await system.run('preview', { intent: 'overdue' })).body
  assert.equal(preview.kind, 'overdue')
  assert.match(preview.subject, /T1-001 再請協助確認待補資料/)
  assert.match(preview.text, /1\. 預計開工日\n2\. 預算/)
  assert.equal(system.delivered.length, 0)
  assert.equal((await system.run('send', sendArgs(preview))).body.due_date, '2026-10-19')
  const { view } = (await system.run('view')).body
  assert.deepEqual([view.tracking, view.can_remind, view.history[0].kind, view.history[0].due_date], ['waiting', false, 'overdue', '2026-10-19'])
})

test('FUP-04：催辦那封又逾期時，不再給第二次催辦', async () => {
  const system = setup({ previous: sentRound({ kind: 'overdue', seq: 2 }) })
  const { view } = (await system.run('view')).body
  assert.deepEqual([view.tracking, view.can_remind], ['overdue', false])
  assert.equal((await system.run('preview', { intent: 'overdue' })).status, 409)
})

test('FUP-07：只回一部分，更新需求單後寄下一封，到期日從新信寄出日重算', async () => {
  const system = setup({ previous: sentRound({ status: 'replied', replied_on: '2026-10-08', reply_version_no: 1 }) })
  Object.assign(system.version, { id: 'v2', version_no: 2, missing: [{ field_code: 'budget', name: '預算' }] })
  const { preview } = (await system.run('begin')).body
  assert.equal((await system.run('send', sendArgs(preview))).body.due_date, '2026-10-19')
  const { view } = (await system.run('view')).body
  assert.deepEqual([view.tracking, view.can_record_reply, view.history.map((row) => row.status)], ['waiting', true, ['waiting', 'replied']])
})

test('W01 的可疑信只查還沒按「已處理」的（SEC-01）', async () => {
  const urls = []
  const db = createFollowupData({ url: 'http://db.example.test', anonKey: 'a', serviceKey: 's', fetcher: async (u) => { urls.push(u); return { ok: true, status: 200, json: async () => [] } } })
  await db.todo('t', { code: 'T1' }, 'sales')
  const asked = urls.find((u) => u.pathname.endsWith('/materials'))
  assert.equal(asked.searchParams.get('suspicious_handled_at'), 'is.null')
  assert.equal(asked.searchParams.get('client_code'), 'eq.T1')
})

test('FUP-09：W05 的到期日超出假日表時照樣算，並帶「假日表未涵蓋」註記', async () => {
  // 測試用假日表到 2026-11-14；11/12 寄出、3 個工作天：11/13、11/16、11/17
  const { run } = setup({ baseDate: '2026-11-12' })
  const { view } = (await run('view')).body
  assert.equal(view.due_date, '2026-11-17')
  assert.equal(view.due_note, '假日表未涵蓋 2026-11-15～2026-11-17，只排除週末')
  const covered = (await setup().run('view')).body.view
  assert.equal(covered.due_note, null)
})

test('FUP-08：Gmail 拒收時只試一次、不自動重寄；這封不算已寄出，也不從這天起算到期日', async () => {
  const { run, attempts, delivered, drafts, getLog } = setup({ gmailError: { code: 'gmail_rejected', message: '收件伺服器拒收' } })
  const { preview } = (await run('begin')).body
  const res = await run('send', sendArgs(preview))
  assert.equal(res.body.ok, false)
  assert.equal(attempts.length, 1)
  assert.equal(delivered.length, 0)
  assert.equal(getLog().status, 'failed')
  assert.equal(getLog().sent_on, null)
  assert.equal(drafts[0].status, 'draft')
  assert.equal(drafts[0].sent_on, undefined)
  const { view } = (await run('view')).body
  assert.equal(view.tracking, null, '沒有寄出的那一輪，不算等待回覆或逾期')
  assert.equal(view.history[0].sent_on, undefined)
  assert.equal(attempts.length, 1, '看畫面不會觸發重寄')
})

test('SEC-03、FLOW-03：換窗口還沒查證，自動寄出也改成預覽、收件人不變、不給需求單的電話', async () => {
  const system = setup({ mode: 'auto', swap: 'pending' })
  system.version.field_values = { contact_phone: { value: '0900-000-000' } }
  const { preview } = (await system.run('begin')).body
  assert.equal(preview.mode, 'preview')
  assert.deepEqual(preview.to.map((person) => person.email), ['window@client.example.test'])
  assert.equal(system.attempts.length, 0, '沒有按寄出就不寄')
  assert.equal(system.caseRow.contact_email, 'window@client.example.test')
  const { view } = (await system.run('view')).body
  assert.deepEqual([view.swap_pending, view.contact_change, view.phone, view.contact_email], [true, true, null, 'window@client.example.test'])
})

test('SEC-03：按「不換」之後電話繼續藏，寄出方式回到原本的設定', async () => {
  const system = setup({ mode: 'auto', swap: 'kept' })
  system.version.field_values = { contact_phone: { value: '0900-000-000' } }
  const { view } = (await system.run('view')).body
  assert.deepEqual([view.swap_pending, view.swap_kept, view.contact_change, view.phone], [false, true, false, null])
})

test('SEC-03：換窗口的狀態：有一封還沒查就是待查證；全部查完、有「不換」的是不換；確認換了就沒事', async () => {
  const stateOf = (decisions) => createFollowupData({ url: 'http://db.example.test', anonKey: 'a', serviceKey: 's', fetcher: async () => ({ ok: true, status: 200, json: async () => decisions.map((contact_decision) => ({ contact_decision })) }) }).swapState('t', 'case-1')
  assert.equal(await stateOf([]), null)
  assert.equal(await stateOf(['changed']), null)
  assert.equal(await stateOf(['kept']), 'kept')
  assert.equal(await stateOf(['kept', null]), 'pending')
})

test('SEC-03：沒有待查證的換窗口時，電話照常顯示', async () => {
  const system = setup()
  system.version.field_values = { contact_phone: { value: '0900-000-000' } }
  const { view } = (await system.run('view')).body
  assert.deepEqual([view.swap_pending, view.phone], [false, '0900-000-000'])
})

test('SEC-03：W05 與 W01 只查自己這案、這家的換窗口要求', async () => {
  const urls = []
  const db = createFollowupData({ url: 'http://db.example.test', anonKey: 'a', serviceKey: 's', fetcher: async (u) => { urls.push(u); return { ok: true, status: 200, json: async () => [] } } })
  assert.equal(await db.swapState('t', 'case-1'), null)
  await db.todo('t', { code: 'T1' }, 'sales')
  const asked = urls.filter((u) => u.pathname.endsWith('/materials') && u.searchParams.has('contact_change'))
  assert.equal(asked.length, 2)
  for (const u of asked) assert.equal(u.searchParams.get('contact_change'), 'not.is.null')
  assert.equal(asked[0].searchParams.get('case_id'), 'eq.case-1')
  assert.equal(asked[1].searchParams.get('client_code'), 'eq.T1')
})
