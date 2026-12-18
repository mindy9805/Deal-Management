// FUP-01、CORE-03：可寄的文字只從結構化欄位組成。衝突候選原文和選項外的值留給 W04。
import { buildSchema } from '../requirement/rules/config.js'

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
  const openConflicts = (conflicts ?? []).filter((row) => !row.resolved_at)
  const conflictCodes = new Set(openConflicts.map((row) => row.field_code))
  // REQ-13、FUP-01：合計組也可能有衝突，沿用需求單辨識的合計名稱。
  const sumGroups = [...conflictCodes].some((code) => !definitions.has(code)) ? buildSchema(config?.content ?? {}).sumGroups : []
  const totals = new Map(sumGroups.map((group) => [group.code, group]))
  const conflictItems = [...conflictCodes].flatMap((code) => {
    const definition = definitions.get(code) ?? totals.get(code)
    return definition && !fields[code]?.off_option ? [{ code, title: oneLine(definition.name) }] : []
  })
  // FUP-01、FLOW-03：勾選的衝突即使也在缺項中，仍須先預覽，信中只寫一次中性問句。
  const picked = conflictItems.filter((row) => selected.includes(row.code))
  const pickedQuestions = new Map(picked.map(({ code, title }) => [code, `請告訴我們${title}的正確內容`]))
  const disputedTotals = openConflicts.filter(({ field_code }) => totals.has(field_code))
  const approximate = [...definitions].flatMap(([code, definition]) => {
    const field = fields[code]
    if (!field?.approx || field.off_option || conflictCodes.has(code)) return []
    // FUP-01、REQ-13：共用欄位可能由不同合計拆出。比對來源，讓業務先處理爭議合計的拆分值。
    if (field.basis === 'split' && disputedTotals.some((row) => {
      if (!totals.get(row.field_code).members.includes(code)) return false
      const fieldSource = field.sources?.[0]
      const totalSource = row.adopted?.source
      if (!fieldSource?.material_id || !totalSource?.material_id) return true
      if (fieldSource.material_id !== totalSource.material_id || fieldSource.excerpt !== totalSource.excerpt) return false
      // REQ-13：同一段原文也可能寫兩個合計，需求單的拆分說明保留了實際採用的合計原值。
      const totalRaw = row.adopted.raw
      return !totalRaw || !field.note?.startsWith('合計「') || field.note.startsWith(`合計「${totalRaw}」`)
    })) return []
    const value = displayValue(field, definition)
    return value ? [`${oneLine(definition.name)}：約 ${value}`] : []
  })
  const askedRatios = new Set()
  const questions = missing.flatMap((row) => {
    // REQ-13、FUP-01：同一個比例可能讓多個欄位待補，只問一次需求單產生的比例名稱。
    const ratio = oneLine(fields[row.code]?.missing_reason)
    if (ratio) {
      if (askedRatios.has(ratio)) return []
      askedRatios.add(ratio)
      return [ratio]
    }
    const pickedQuestion = pickedQuestions.get(row.code)
    if (pickedQuestion) {
      pickedQuestions.delete(row.code)
      return [pickedQuestion]
    }
    const definition = definitions.get(row.code)
    // FUP-01：表單可共用「預計啟動日」，對外補上設定說明中的開工用語。
    return definition?.lead_key === '啟動時間' && definition.note?.includes('開工日') && !row.title.includes('開工日')
      ? [`${row.title}（例如預計開工日）`]
      : [row.title]
  })
  questions.push(...pickedQuestions.values())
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

// FUP-06：逾期照算，只加註休假。結束日過了就不再註明；沒有年份時取最接近基準日的那一年。
export function vacationMessage(note, baseDate) {
  const part = String(note ?? '').split(/\n\s*\n/).reverse().find((text) => /休假|不在辦公室/.test(text))
  if (!part) return null
  const body = part.replace(/^【自動回覆[^】]*】[^\n]*\n/, '')
  const phone = body.includes('店內電話') ? '打店內電話' : '打電話'
  const day = String.raw`(?<!\d)(?:20\d\d[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?(?!\d)`
  // 有區間就取區間的結束日，後面另外寫的回覆日不算。
  const weekday = String.raw`(?:\s*[（(][一二三四五六日][）)])?`
  const range = body.match(new RegExp(String.raw`${day}${weekday}\s*[–—－\-~～至到]\s*${day}`))
  const end = range ? range.slice(3) : [...body.matchAll(new RegExp(day, 'g'))].at(-1)?.slice(1)
  if (!end) return `窗口休假中，建議${phone}。`
  const [month, date] = end.map(Number)
  const base = Date.parse(baseDate)
  const year = new Date(base).getUTCFullYear()
  const nearest = [year - 1, year, year + 1].map((y) => Date.UTC(y, month - 1, date))
    .sort((a, b) => Math.abs(a - base) - Math.abs(b - base))[0]
  return nearest < base ? null : `窗口休假到 ${month}/${date}，建議${phone}。`
}
