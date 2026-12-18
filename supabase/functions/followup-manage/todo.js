// PRD 18.5、RPT-03：今日待辦從目前公司已存在的資料組成，工作天判定與 W05 共用。
import { addWorkdays, shiftDay, trackingStatus } from './workdays.js'
import { reminderDays, replyPending, vacationMessage } from './rules.js'

function firstBy(rows, key) {
  const result = new Map()
  for (const row of rows) if (!result.has(row[key])) result.set(row[key], row)
  return result
}

function approvalTodo({ cases, quotes, approvals, configs }, baseDate) {
  const byId = new Map(cases.map((row) => [row.id, row]))
  const actions = []
  for (const quote of quotes) {
    const c = byId.get(quote.case_id)
    if (!c) continue
    const managerApproved = approvals.some((a) => a.quote_id === quote.id && a.decided_at && quote.submitted_at && Date.parse(a.decided_at) >= Date.parse(quote.submitted_at))
    if (managerApproved && quote.approval_level !== 'manager_gm') continue
    actions.push({ id: quote.id, type: '報價核准', summary: `${c.case_no} ${c.customer_name}`, detail: managerApproved ? '待總經理加核' : '可代核', page: 'w08', tab: managerApproved ? null : 'proxy' })
  }
  for (const config of configs) {
    actions.push({ id: config.id, type: '試算參數覆核', summary: `${config.config_name} v${config.version_no}`, page: 'w10' })
  }
  return { base_date: baseDate, actions }
}

export async function loadTodo(store, token, who, baseDate) {
  const data = await store.todo(token, who.client, who.role)
  if (who.role === 'gm') return approvalTodo(data, baseDate)
  const { cases, followups, requirements, people, configs, activeName, suspicious, confirmations, officialEnd } = data
  const lastByCase = firstBy(followups, 'case_id')
  const requirementByCase = firstBy(requirements, 'case_id')
  const configById = new Map(configs.map((config) => [config.id, { content: { reminders: config.reminders } }]))
  const active = configs.find((config) => config.status === 'active' && config.config_name === activeName)
  const byPerson = new Map(people.map((person) => [person.id, person.name]))
  const caseIds = new Set(cases.map((row) => row.id))
  const start = followups.reduce((date, row) => caseIds.has(row.case_id) && row.sent_on < date ? row.sent_on : date, baseDate)
  const { official, custom } = await store.calendar(token, who.client.code, start, shiftDay(baseDate, 370))
  const items = []
  const unassigned = []

  for (const c of cases) {
    const requirement = requirementByCase.get(c.id)
    const last = lastByCase.get(c.id)
    const configId = requirement?.industry_config_id ?? c.industry_config_id ?? active?.id
    const days = reminderDays(configById.get(configId))
    const owner = byPerson.get(c.owner_person_id) ?? null
    const scope = { case_no: c.case_no, customer_name: c.customer_name, owner_id: c.owner_person_id, owner, is_imported: c.is_imported }
    const add = (kind, fields) => items.push({ ...scope, id: `${c.id}:${kind}`, kind, ...fields })
    const missing = last?.missing?.length ? last.missing : requirement?.missing ?? []
    const labels = missing.map((item) => item.title ?? item.name).filter(Boolean)
    if (!c.owner_person_id && who.role === 'manager') {
      unassigned.push({ ...scope, id: c.id, lead_status: requirement?.lead_status ?? null, status: c.status })
    }
    if (last?.replied_on) {
      if (replyPending(last, requirement)) add('reply_pending', { sent_on: last.replied_on, page: 'w04' })
    } else if (last) {
      const due = last.due_date ?? addWorkdays(last.sent_on, days, official, custom)
      const status = trackingStatus(due, baseDate, official, custom)
      if (status === 'overdue' || status === 'due_today') {
        add(status, {
          sent_on: last.sent_on, due_date: due, missing: labels, page: 'w05',
          note: status === 'overdue' ? vacationMessage(c.note, baseDate) : null,
          can_remind: status === 'overdue' && last.kind !== 'overdue',
        })
      } else if (status === 'due_unknown') {
        add('due_unknown', { sent_on: last.sent_on, due_date: due, page: 'w05' })
      }
    }
    if (c.owner_person_id && !c.contact_email && requirement?.lead_status === 'missing') {
      add('phone', { missing: (requirement.missing ?? []).map((item) => item.name).filter(Boolean), note: [c.contact_name, requirement.contact_phone].filter(Boolean).join(' '), page: 'w05' })
    }
    if (requirement?.status === 'pending') add('requirement', { missing: (requirement.missing ?? []).map((item) => item.name).filter(Boolean), page: 'w04' })
    if (c.stage === '議價') add('negotiation', { page: 'w06' })
    const flagged = suspicious.filter((item) => item.case_id === c.id)
    if (flagged.length) add('suspicious', { note: flagged.map((item) => item.file_name).join('、'), page: 'w02' })
  }
  const calendarYear = Number(officialEnd?.slice(0, 4))
  return {
    base_date: baseDate, items, unassigned,
    calendar_pending: who.role === 'manager' && calendarYear && !confirmations.some((row) => row.year === calendarYear) ? calendarYear : null,
    // QUOTE-04：步驟 7 可供應同樣的案件、期限與動作欄位，W01 用同一個分組和表格。
    quote_items: [],
  }
}
