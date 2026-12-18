import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMailer } from '../_shared/mail/mailer.js'
import { mailData } from '../_shared/mail/fixtures.js'
import { recipientsOf } from '../_shared/mail/message.js'
import { handleFollowup } from './handlers.js'
import { shiftDay } from './workdays.js'

function setup({ mode = 'preview', flagged = false, noContact = false, previous = null, baseDate = '2026-10-14' } = {}) {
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
  const cfg = { content: { reminders: [{ code: 'followup_workdays', value: '3' }] } }
  const store = {
    whoami: async (token) => ({ person: { id: token }, client: { code: token === 'other-company' ? 'T2' : 'T1' }, role: token === 'manager' ? 'manager' : 'sales' }),
    caseOf: async (_, code) => code === 'T1' ? caseRow : null,
    owner: async () => caseRow.owner_person_id ? owner : null,
    requirement: async () => version,
    rounds: async () => [...drafts].reverse(),
    mode: async () => mode,
    hasSuspicious: async () => flagged,
    config: async () => cfg,
    conflicts: async () => [],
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
  }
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
    gmail: { send: async (raw) => { delivered.push(raw); return { id: 'msg', threadId: 'thread' } } },
  })
  const run = (action, extra = {}, token = 'owner') => handleFollowup(store, token, { case_no: caseRow.case_no, action, ...extra }, mail)
  return { run, delivered, drafts, version, caseRow, setFinishFailure: (value) => { refuseFinish = value }, getLog: () => log }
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
