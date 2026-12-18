// PRD 18.5、RPT-03：今日待辦從目前公司已存在的資料組成，工作天判定與 W05 共用。
import { configFailureRows } from '../calc/config-failure.js'
import { followupKinds } from './classify.js'
import { shiftDay } from './workdays.js'
import { reminderDays } from './rules.js'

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
  // SEC-03：案件 → 換窗口狀態；有一封還沒查證就算待查證，確認換了的不列
  const swapped = new Map()
  for (const row of data.swaps ?? []) if (row.contact_decision !== 'changed' && swapped.get(row.case_id) !== 'pending') swapped.set(row.case_id, row.contact_decision === 'kept' ? 'kept' : 'pending')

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
    // 追問與電話補件的判斷和週報共用（classify.js）
    for (const { kind, date, note } of followupKinds({ c, last, requirement, days, baseDate, official, custom })) {
      if (kind === 'reply_pending') add(kind, { sent_on: date, page: 'w04' })
      else if (kind === 'due_unknown') add(kind, { sent_on: last.sent_on, due_date: date, page: 'w05' })
      else if (kind === 'phone') add(kind, { missing: (requirement.missing ?? []).map((item) => item.name).filter(Boolean), note: (swapped.has(c.id) ? [c.contact_name, swapped.get(c.id) === 'kept' ? '原電話到進件匣看' : '換窗口待查證，原電話到進件匣看'] : [c.contact_name, requirement.contact_phone]).filter(Boolean).join(' '), page: 'w05' }) // SEC-03
      else add(kind, { sent_on: last.sent_on, due_date: date, missing: labels, page: 'w05', note, can_remind: kind === 'overdue' && last.kind !== 'overdue' })
    }
    if (requirement?.status === 'pending') add('requirement', { missing: (requirement.missing ?? []).map((item) => item.name).filter(Boolean), page: 'w04' })
    if (c.stage === '議價') add('negotiation', { page: 'w06' })
    const flagged = suspicious.filter((item) => item.case_id === c.id)
    if (flagged.length) add('suspicious', { note: flagged.map((item) => item.file_name).join('、'), page: 'w02' })
  }
  const calendarYear = Number(officialEnd?.slice(0, 4))
  return {
    base_date: baseDate, items, unassigned,
    // CALC-09：試算撞到設定檔錯誤的案件，只給匯入那一版的業務主管（匯入者不在就給全部主管）
    config_failures: who.role === 'manager' ? configFailureRows({ cases, calcs: data.calcs ?? [], configs, people }, who.person?.id) : [],
    calendar_pending: who.role === 'manager' && calendarYear && !confirmations.some((row) => row.year === calendarYear) ? calendarYear : null,
    // QUOTE-04：步驟 7 可供應同樣的案件、期限與動作欄位，W01 用同一個分組和表格。
    quote_items: [],
  }
}
