// 業務手動填值（REQ-11、REQ-14、CORE-03、NFR-01；設計 R-3、R-4、R-7、R-8、R-9、Q-071-3 選 A）。
// 業務在 W04 打的字，和素材一樣由程式換算（數字、日期、選項），不交給 AI（CORE-03、INV-1）。
// 新素材進來、業務已經手動改過：保留業務的值，新素材的說法列進衝突清單、標「待確認」，由業務重新確認（Q-071-3 選 A）。
// 不用產業名稱或欄位代碼判斷，欄位型別、選項、單位換算一律讀設定檔（CORE-01、INV-5）。
// 純 JavaScript：後端函式（Deno）與 node --test 共用。
import { blank } from './build.js'
import { parseDate } from './dates.js'
import { isFilled, judge } from './lead.js'
import { parseNumber } from './numbers.js'
import { sameText } from './select.js'

const MANUAL_SOURCE = (raw) => ({ material_id: null, file_name: '業務手動填寫', date: null, kind: 'manual', excerpt: raw ?? '' })
const KEEP_RULE = '業務手動填寫的值優先，新素材的說法列在這裡，請確認'
// 只有從素材的說法來的值才算「新說法」；設定檔預設不是客戶講的
const STATEMENT = new Set(['material', 'copied', 'split'])

// 一個欄位的業務輸入 → 欄位物件。回傳 { ok: true, field } 或 { ok: false, error }
export function convertManual(def, text, { baseDate, newYear } = {}) {
  const raw = String(text ?? '').trim()
  if (raw === '') return { ok: false, error: `「${def.name}」是空的，請填值` }
  const field = (extra) => ({ ok: true, field: { ...blank(), raw, basis: 'manual', note: '業務手動填寫', ...extra } })
  if (def.type === '數字') {
    const r = parseNumber(raw, def)
    return r.ok ? field({ value: r.value, approx: r.approx }) : { ok: false, error: `「${def.name}」的「${raw}」看不懂是什麼數字` }
  }
  if (def.type === '日期') {
    const r = parseDate(raw, baseDate, { newYear })
    return r.ok ? field({ value: r.value, approx: r.approx, base_date: baseDate }) : { ok: false, error: `「${def.name}」的「${raw}」看不懂這個日期，請寫成 2026-12-01 這樣` }
  }
  if (def.type === '選項') {
    return def.optionList.includes(raw) ? field({ value: raw }) : { ok: false, error: `「${def.name}」請選設定檔列出的選項：${def.optionList.join('、')}` }
  }
  if (def.type === '是否') {
    return raw === '是' || raw === '否' ? field({ value: raw === '是' ? 1 : 0 }) : { ok: false, error: `「${def.name}」請選「是」或「否」` }
  }
  return field({ value: raw })
}

// 套用一批修改 [{ field_code, value_text }]。全部成功才套用；回傳 { ok, fields, applied: [{ field_code, from, to }] } 或 { ok: false, errors }
// 值沒有變的欄位不算修改，出處照舊（NFR-01：同樣的內容不產生新版本）
export function applyChanges(schema, fields, changes, opts = {}) {
  const errors = []
  const next = { ...fields }
  const applied = []
  const last = new Map((changes || []).map((c) => [c.field_code, c]))
  for (const [code, change] of [...last].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    const def = schema.byCode.get(code)
    if (!def) {
      errors.push({ field_code: code, error: '設定檔沒有這個欄位' })
      continue
    }
    const r = convertManual(def, change.value_text, opts)
    if (!r.ok) {
      errors.push({ field_code: code, error: r.error })
      continue
    }
    const old = fields[code]
    if (old && !old.off_option && old.value === r.field.value) continue
    next[code] = r.field
    applied.push({ field_code: code, from: old ? (old.off_option ? old.raw : old.value) : null, to: r.field.value })
  }
  return errors.length ? { ok: false, errors } : { ok: true, fields: next, applied }
}

// 上一版裡業務手動填的欄位
export function manualOf(fields) {
  return Object.fromEntries(Object.entries(fields || {}).filter(([, f]) => f && f.basis === 'manual').sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)))
}

function sameAs(def, a, b, aliases) {
  return def.type === '文字' ? sameText(a.value, b.value, aliases) : a.value === b.value
}

// 重新整理（新素材進來）：把業務手動填的欄位疊回去，再重新判定（Q-071-3 選 A）。
// 傳入 built：buildRequirement 的結果；manual：上一版的手動欄位。回傳換過欄位、衝突、判定的需求單（沒有 summary，不拿過期的數字）
export function keepManual(schema, built, manual, { aliases = [] } = {}) {
  const fields = { ...built.fields }
  let conflicts = [...built.conflicts]
  for (const [code, mine] of Object.entries(manual || {})) {
    const def = schema.byCode.get(code)
    if (!def) continue // 設定檔改過、欄位不見了
    const got = built.fields[code]
    // 選項外的說法不算新說法：業務歸類過就用業務的歸類
    const differs = Boolean(got) && isFilled(got) && !got.off_option && STATEMENT.has(got.basis) && !sameAs(def, got, mine, aliases)
    if (differs) {
      const existing = conflicts.find((c) => c.field_code === code)
      const dropped = [{ value: got.value, raw: got.raw, approx: got.approx, source: got.sources?.[0] ?? null, rule: KEEP_RULE }, ...(existing ? existing.dropped : [])]
      conflicts = [
        ...conflicts.filter((c) => c.field_code !== code),
        { field_code: code, name: def.name, adopted: { value: mine.value, raw: mine.raw, source: MANUAL_SOURCE(mine.raw) }, dropped, needs_check: true },
      ]
    }
    fields[code] = { ...mine, needs_check: differs, note: differs ? `新素材有不同的說法「${got.raw}」，保留你填的值，請確認` : mine.note }
  }
  conflicts.sort((a, b) => (a.field_code < b.field_code ? -1 : a.field_code > b.field_code ? 1 : 0))
  const { summary: _stale, ...rest } = built
  return { ...rest, fields, conflicts, ...judge(schema, fields) }
}

// 衝突 → 資料庫的一列（conflicts 資料表：欄位、被捨棄的值、採用值、規則；REQ-02）
export function conflictRows(conflicts) {
  return (conflicts || []).map((c) => ({
    field_code: c.field_code,
    candidates: c.dropped,
    adopted: c.adopted,
    rule_text: [...new Set(c.dropped.map((d) => d.rule).filter(Boolean))].join('；'),
  }))
}

// 存檔修改（不重跑素材）：上一版的衝突帶到新版本。業務改過的欄位，採用值換成業務的值，原本採用的值留在候選裡
export function carryConflicts(prevRows, applied, fields) {
  const edited = new Set((applied || []).map((a) => a.field_code))
  return (prevRows || []).map((row) => {
    if (!edited.has(row.field_code)) return row
    const f = fields[row.field_code]
    const was = row.adopted ? [{ value: row.adopted.value, raw: row.adopted.raw, source: row.adopted.source ?? null, rule: '原本採用的值' }] : []
    return { field_code: row.field_code, candidates: [...was, ...(row.candidates || [])], adopted: { value: f.value, raw: f.raw, source: MANUAL_SOURCE(f.raw) }, rule_text: '業務手動填寫' }
  })
}
