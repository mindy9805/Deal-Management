// FUP-01～FUP-07、DEMO-01：追問的流程。驗證、改寄測試信箱和寄送紀錄都使用共同出口。
import { addWorkdays, isDay, shiftDay, trackingStatus, uncoveredNote } from './workdays.js'
import { closed, makeLetter, reminderDays, replyPending, resolveMode, vacationMessage } from './rules.js'
import { loadTodo } from './todo.js'

const ok = (body) => ({ status: 200, body: { ok: true, ...body } })
const fail = (status, error, extra) => ({ status, body: { ok: false, error, ...extra } })
const changed = () => fail(409, '案件或寄出條件已有更新，請重新預覽。')
const noDate = '假日表或追問工作天尚未備齊，目前無法確認期限。'
const sendUnknown = () => fail(409, '這封信的寄出結果待確認。請先查寄送紀錄，或請系統管理員查看寄件備份。', { unknown: true })
const actions = new Set(['view', 'todo', 'begin', 'preview', 'save', 'send', 'recover', 'reply', 'call'])

function roundState(round, requirement, days, baseDate, calendar) {
  if (!round) return { status: null, due_date: null, due_note: null }
  const due = round.due_date ?? (round.sent_on ? addWorkdays(round.sent_on, days, calendar.official, calendar.custom) : null)
  const status = round.replied_on
    ? replyPending(round, requirement) ? 'reply_pending' : 'replied'
    : trackingStatus(due, baseDate, calendar.official, calendar.custom)
  // FUP-09：用到假日表外的日子就標註
  return { status, due_date: due, due_note: round.sent_on ? uncoveredNote(round.sent_on, due, calendar.official) : null }
}

async function caseContext(store, token, who, caseRow, settings) {
  const [requirement, rounds, owner, configured, suspicious, swap] = await Promise.all([
    store.requirement(token, caseRow.id), store.rounds(token, caseRow.id), store.owner(token, caseRow.owner_person_id),
    store.mode(token, caseRow.client_code), store.hasSuspicious(token, caseRow.id), store.swapState(token, caseRow.id),
  ])
  const last = rounds.find((row) => row.sent_on)
  const draft = rounds.find((row) => row.status === 'draft' && row.seq === (last?.seq ?? 0) + 1)
  const start = last?.sent_on && last.sent_on < settings.base_date ? last.sent_on : settings.base_date
  const [config, conflicts, calendar] = await Promise.all([
    store.config(token, caseRow, requirement), store.conflicts(token, requirement?.id),
    store.calendar(token, caseRow.client_code, start, shiftDay(settings.base_date, 370)),
  ])
  const newAddress = String(requirement?.field_values?.contact_email?.value ?? '').trim().toLowerCase()
  const confirmedAddress = String(caseRow.contact_email ?? '').trim().toLowerCase()
  // SEC-03、FLOW-03：換窗口還沒查證成立，一律先預覽；收件人仍是案件上原本的信箱
  const swapPending = swap === 'pending'
  const swapKept = swap === 'kept'
  const contactChange = swapPending || Boolean(newAddress && newAddress !== confirmedAddress)
    || conflicts.some((row) => row.field_code === 'contact_email' && !row.resolved_at)
  const days = reminderDays(config)
  const tracking = roundState(last, requirement, days, settings.base_date, calendar)
  const due = addWorkdays(settings.base_date, days, calendar.official, calendar.custom)
  const dueNote = uncoveredNote(settings.base_date, due, calendar.official) // FUP-09
  const canEdit = who.role === 'sales' && owner?.active && owner.id === who.person.id && !closed(caseRow)
  const currentLog = draft ? await store.log(token, draft.id) : null
  return { caseRow, settings, requirement, owner, rounds, draft, last, currentLog, configured, suspicious, swapPending, swapKept, contactChange, config, conflicts, calendar, days, tracking, due, dueNote, canEdit }
}

function viewOf(c, ready) {
  const { caseRow, settings, requirement, config, owner, canEdit, last, draft, currentLog, tracking, days, due } = c
  const letter = makeLetter(c)
  const canAsk = Boolean(canEdit && requirement && config && letter.missing.length)
  const claimActive = draft?.send_claimed_at && Date.parse(draft.send_claimed_at) > Date.now() - 15 * 60 * 1000
  // SEC-03：查證前和按「不換」之後，需求單上的電話可能是寫信的人給的，不顯示
  const phone = c.swapPending || c.swapKept ? null : requirement?.field_values?.contact_phone?.value ?? requirement?.field_values?.phone?.value ?? null
  return {
    case_no: caseRow.case_no, customer_name: caseRow.customer_name, stage: caseRow.stage,
    contact_name: caseRow.contact_name, contact_email: caseRow.contact_email, phone, owner: owner?.name ?? null,
    owner_assigned: Boolean(owner?.active), owner_email: owner?.email ?? null, config_name: config?.config_name ?? null,
    can_edit: Boolean(canEdit), requirement_version: requirement?.version_no ?? null, locked: ready?.ready !== true,
    base_date: settings.base_date, test_mailbox: settings.test_mailbox, configured: c.configured,
    suspicious: c.suspicious, contact_change: c.contactChange, swap_pending: c.swapPending, swap_kept: c.swapKept, workdays: days, due_date: due, due_note: c.dueNote,
    missing: letter.missing, approximate: letter.approximate, conflicts: letter.conflicts,
    can_start: canAsk && (!last || tracking.status === 'replied'),
    can_remind: Boolean(canEdit && tracking.status === 'overdue' && last.kind !== 'overdue' && (canAsk || last.is_imported)),
    can_record_reply: Boolean(canEdit && last && !last.replied_on && !currentLog && !claimActive),
    can_record_call: Boolean(canEdit && !caseRow.contact_email && (canAsk || last?.missing?.length)),
    can_recover: Boolean(canEdit && currentLog?.status === 'sent'),
    waiting_on_send: Boolean(currentLog?.status === 'sending' || (!currentLog && claimActive)),
    saved_draft: draft?.body?.text ? { subject: draft.subject, text: draft.body.text, selected: draft.body.selected } : null,
    last_id: last?.id ?? null, vacation: tracking.status === 'overdue' ? vacationMessage(caseRow.note, settings.base_date) : null,
    tracking: tracking.status, tracking_note: tracking.due_note,
    history: c.rounds.map((row) => ({
      id: row.id, seq: row.seq, kind: row.kind, status: row.id === last?.id ? tracking.status : row.status,
      sent_on: row.sent_on, due_date: row.id === last?.id ? tracking.due_date : row.due_date, replied_on: row.replied_on,
    })),
  }
}

async function complete(store, c, log) {
  const ref = c.draft
  const due = addWorkdays(log.sent_on, ref.body?.workdays ?? c.days, c.calendar.official, c.calendar.custom)
  const completed = await store.finish({ p_followup_id: ref.id, p_sent_on: log.sent_on, p_due_date: due })
  return completed ? ok({ sent: true, due_date: due, due_note: uncoveredNote(log.sent_on, due, c.calendar.official), sent_on: log.sent_on }) : sendUnknown()
}

async function fingerprint(input) {
  const bytes = new TextEncoder().encode(JSON.stringify(input))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (n) => n.toString(16).padStart(2, '0')).join('')
}

async function prepareOrSend(store, token, ownerId, c, args, mail) {
  if (c.currentLog?.status === 'sending') return sendUnknown()
  if (c.currentLog?.status === 'sent') return complete(store, c, c.currentLog)

  const overdue = args.intent === 'overdue'
  if (overdue ? c.tracking.status !== 'overdue' || c.last.kind === 'overdue' : c.last && c.tracking.status !== 'replied') return changed()
  const kind = overdue ? 'overdue' : 'followup'
  const selected = Array.isArray(args.selected) ? args.selected.filter((code) => typeof code === 'string').slice(0, 80) : []
  const letter = makeLetter({ ...c, selected, overdue })
  const legacyReminder = overdue && c.last.is_imported && !c.requirement
  if (!legacyReminder && (!c.requirement || !c.config || !letter.missing.length)) {
    return fail(409, '目前沒有可寄的待補項目。請先到需求單確認資料。')
  }
  if (legacyReminder) letter.text = `${letter.text.split('\n')[0]}\n\n想再跟您確認上一封追問信中尚待補充的資料。\n\n謝謝您的協助。`
  const draft = c.draft ?? (args.action !== 'send' ? await store.draft({
    p_case_id: c.caseRow.id, p_person_id: ownerId, p_kind: kind, p_prev_id: c.last?.id ?? null,
  }) : null)
  if (!draft || draft.kind !== kind || (args.action === 'send' && args.draft_id !== draft.id)) return changed()
  const outbound = { kind, refId: draft.id, token, subject: letter.subject, text: letter.text }
  const checked = await mail.previewMail(outbound)
  if (checked.code === 'send_unknown') return sendUnknown()
  if (checked.code === 'already_sent') {
    const log = await store.log(token, draft.id)
    return log?.status === 'sent' ? complete(store, { ...c, draft }, log) : sendUnknown()
  }
  if (checked.ok && checked.sentOn !== c.settings.base_date) return changed()
  const mode = resolveMode({ configured: c.configured, suspicious: c.suspicious, contactChange: c.contactChange, overdue, selected: letter.selected })
  const revision = await fingerprint([draft.id, checked.subject, checked.text, checked.to, checked.cc, c.requirement?.id,
    c.settings.base_date, c.due, c.days, c.settings.test_mailbox, mode])
  // FLOW-03：業務勾選過衝突時仍須先看信，即使另一個操作已讓該衝突失效。
  const previewMode = selected.length ? 'preview' : mode
  const preview = {
    draft_id: draft.id, revision, selected: letter.selected, kind, subject: checked.subject, text: checked.text,
    to: checked.to ?? [], cc: checked.cc ?? [], due_date: c.due, mode: previewMode,
    ready: Boolean(checked.ok && c.due), problems: [...(checked.problems?.map((item) => item.message) ?? (checked.message ? [checked.message] : [])), ...(!c.due ? [noDate] : [])],
  }
  const directly = args.action === 'begin' && preview.mode === 'auto'
  if (args.action === 'save') {
    if (!preview.text) return fail(409, checked.message ?? '目前無法儲存草稿。')
    const saved = await store.saveDraft({
      p_case_id: c.caseRow.id, p_person_id: ownerId, p_followup_id: draft.id, p_version_id: c.requirement?.id ?? null,
      p_subject: preview.subject, p_body: { text: preview.text, selected: preview.selected }, p_missing: letter.missing,
    })
    if (!saved) return changed()
  }
  if (args.action !== 'send' && !directly) return ok({ preview })
  if (!preview.ready) return ok({ preview })
  if (args.action === 'send' && args.revision !== revision) return ok({ preview, changed: true })

  const claim = crypto.randomUUID()
  const reserved = await store.claim({
    p_case_id: c.caseRow.id, p_person_id: ownerId, p_followup_id: draft.id, p_claim: claim,
    p_version_id: c.requirement?.id ?? null, p_subject: preview.subject,
    p_body: { text: preview.text, selected: preview.selected, workdays: c.days }, p_missing: letter.missing,
    p_due_date: c.due, p_base_date: c.settings.base_date, p_recipient: c.caseRow.contact_email,
    p_owner_email: c.owner.email, p_send_mode: c.configured,
  })
  if (!reserved) return changed()

  const result = await mail.sendMail(outbound).catch(() => null)
  if (!result || result.unknown) return sendUnknown()
  if (!result.ok && result.code !== 'already_sent') {
    await store.release({ p_followup_id: draft.id, p_claim: claim })
    return fail(409, result.message ?? '追問信未寄出。', { preview })
  }
  try {
    const log = await store.log(token, draft.id)
    if (log?.status === 'sent') return await complete(store, { ...c, draft: { ...draft, body: { workdays: c.days } } }, log)
  } catch {
    // Gmail 可能已經接受，保留草稿與寄送紀錄供恢復，不重寄。
  }
  return sendUnknown()
}

export async function handleFollowup(store, token, args, mail) {
  if (!actions.has(args?.action)) return fail(400, '請選擇追問操作。')
  try {
    const who = await store.whoami(token)
    if (!who?.person || !who.client) return fail(403, '請先登入並選擇身分。')
    if (args.action !== 'todo' && (typeof args.case_no !== 'string' || !/^[\w-]{1,80}$/.test(args.case_no))) return fail(400, '找不到這個案件編號。')
    const settings = await store.settings(token)
    if (!isDay(settings?.base_date)) return fail(503, '目前讀不到系統基準日。')
    if (args.action === 'todo') return ok({ todo: await loadTodo(store, token, who, settings.base_date) })
    const caseRow = await store.caseOf(token, who.client.code, args.case_no)
    if (!caseRow) return fail(404, '找不到這個案件。')
    const context = await caseContext(store, token, who, caseRow, settings)
    if (args.action === 'view') return ok({ view: viewOf(context, await store.calcReady(token, caseRow.id)) })
    if (!context.canEdit) return fail(403, context.owner?.active ? '請由案件的負責業務處理。' : '請業務主管先指派負責業務。')
    const ownerId = who.person.id
    if (args.action === 'recover') return context.currentLog?.status === 'sent' ? await complete(store, context, context.currentLog) : sendUnknown()
    if (args.action === 'reply') {
      const { last } = context
      if (!last || args.followup_id !== last.id || !isDay(args.replied_on)) return changed()
      const saved = await store.recordReply({ p_case_id: caseRow.id, p_person_id: ownerId, p_followup_id: last.id, p_reply_on: args.replied_on })
      return saved ? ok({ reply_saved: true }) : fail(409, '回覆日期須介於寄出日與基準日，並請先確認催辦寄送狀態。')
    }
    if (args.action === 'call') {
      const note = typeof args.note === 'string' ? args.note.trim() : ''
      if (!note || note.length > 1000) return fail(400, '請輸入 1 到 1000 字的通話紀錄。')
      const saved = await store.recordCall({ p_case_id: caseRow.id, p_person_id: ownerId, p_note: note })
      return saved ? ok({ call_saved: true }) : changed()
    }
    return await prepareOrSend(store, token, ownerId, context, args, mail)
  } catch (error) {
    if (error?.status === 401 || error?.status === 403) return fail(403, '目前身分無法讀取這筆資料，請重新登入。')
    console.error('followup', args.action, error?.status ?? error?.name)
    return fail(503, '追問服務暫時無法使用，請重新整理。')
  }
}
