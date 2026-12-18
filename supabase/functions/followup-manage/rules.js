// FUP-01、CORE-03：可寄的文字只從結構化欄位組成。衝突候選原文和選項外的值留給 W04。
const oneLine = (value) => String(value ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim()

function displayValue(field, definition) {
  if (typeof field.value === 'number' && Number.isFinite(field.value)) {
    const number = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 20 }).format(field.value)
    return [number, oneLine(definition.unit)].filter(Boolean).join(' ')
  }
  if (Array.isArray(field.value)) return field.value.map(oneLine).filter(Boolean).join('、')
  return oneLine(field.value)
}

export function makeLetter({ caseRow, config, requirement, conflicts, selected = [], overdue = false }) {
  const fields = requirement?.field_values ?? {}
  const definitions = new Map((config?.content?.fields ?? []).map((field) => [field.code, field]))
  const missing = [...new Map((requirement?.missing ?? []).map((row) => [row.field_code, row])).values()]
    .filter((row) => !fields[row.field_code]?.off_option)
    .map((row) => ({ code: row.field_code, title: oneLine(row.name || definitions.get(row.field_code)?.name || row.field_code) }))
  const conflictItems = (conflicts ?? []).filter((row) => !row.resolved_at && definitions.has(row.field_code))
    .map((row) => ({ code: row.field_code, title: oneLine(definitions.get(row.field_code).name) }))
  const conflictCodes = new Set(conflictItems.map((row) => row.code))
  const picked = conflictItems.filter((row) => selected.includes(row.code) && !missing.some((item) => item.code === row.code))
  const approximate = [...definitions].flatMap(([code, definition]) => {
    const field = fields[code]
    if (!field?.approx || field.off_option || conflictCodes.has(code)) return []
    const value = displayValue(field, definition)
    return value ? [`${oneLine(definition.name)}：約 ${value}`] : []
  })
  const questions = missing.map((row) => {
    const definition = definitions.get(row.code)
    // FUP-01：表單可共用「預計啟動日」，對外補上設定說明中的開工用語。
    return definition?.lead_key === '啟動時間' && definition.note?.includes('開工日') && !row.title.includes('開工日')
      ? `${row.title}（例如預計開工日）`
      : row.title
  })
  questions.push(...picked.map((row) => `請告訴我們${row.title}的正確內容`))
  const subject = `${oneLine(caseRow.case_no)} ${overdue ? '再請協助確認待補資料' : '想再跟您確認幾件事'}`
  const lines = [`${oneLine(caseRow.contact_name)}您好：`, '', overdue ? '想再跟您確認以下尚待補充的資料。' : '為了繼續整理您的需求，想請您協助補充以下資料。']
  if (questions.length) lines.push('', ...questions.map((text, i) => `${i + 1}. ${text}`))
  if (approximate.length) lines.push('', '請再確認', ...approximate.map((text) => `- ${text}`))
  lines.push('', '謝謝您的協助。')
  return { subject, text: lines.join('\n'), missing, approximate, conflicts: conflictItems, selected: picked.map((row) => row.code) }
}

export function resolveMode({ configured, suspicious, contactChange, overdue, selected }) {
  return configured === 'auto' && !suspicious && !contactChange && !overdue && !selected?.length ? 'auto' : 'preview'
}

// FUP-07：收到回覆即停算逾期。要處理下一封，先用 W04 產生一版新的需求單。
export function replyPending(followup, requirement) {
  if (!followup?.replied_on) return false
  if (followup.reply_version_no != null) return (requirement?.version_no ?? 0) <= followup.reply_version_no
  if (followup.is_imported) return !requirement
  return !requirement || requirement.id === followup.requirement_version_id
}

export function reminderDays(config) {
  const raw = config?.content?.reminders?.find((row) => row.code === 'followup_workdays')?.value
  const count = Number(raw)
  return Number.isInteger(count) && count > 0 ? count : null
}

export const closed = (caseRow) => ['已成交', '未成交結案'].includes(caseRow.status)

export function vacationMessage(note) {
  const part = String(note ?? '').split(/\n\s*\n/).reverse().find((text) => /休假|不在辦公室/.test(text))
  if (!part) return null
  const dates = [...part.replace(/^【自動回覆[^】]*】[^\n]*\n/, '').matchAll(/(?<!\d)(?:20\d\d[-/.年])?(\d{1,2})[-/.月](\d{1,2})(?!\d)/g)]
  const end = dates.at(-1)
  return end ? `窗口休假到 ${Number(end[1])}/${Number(end[2])}，建議打電話。` : '窗口休假中，建議打電話。'
}
