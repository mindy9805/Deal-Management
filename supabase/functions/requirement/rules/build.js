// 把素材裡的候選句整理成需求單（設計 R-1～R-8）。流程：換算 → 選值與衝突 → 補預設值 → 合計組拆欄 → 判定。
// AI 只回「這句話講的是哪個欄位」和原句（R-2）；數字與日期全部由程式從原句換算（CORE-03、INV-1）。
// 同樣的設定與素材跑兩次結果完全一樣，和素材送進來的順序無關（NFR-01、INV-6）。
// 不用產業名稱或欄位代碼判斷，欄位、分組、補值、換算、合計組一律讀設定檔（CORE-01、INV-5）。
// 純 JavaScript：後端函式（Deno）與 node --test 共用。
import { div, fromNumber, mul, round, toSafeInteger } from '../../_shared/formula/decimal.js'
import { evaluate, num, str } from '../../_shared/formula/evaluate.js'
import { buildSchema } from './config.js'
import { parseDate } from './dates.js'
import { isFilled, judge } from './lead.js'
import { parseNumber } from './numbers.js'
import { pickValue } from './select.js'

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// 素材的出處（原句、檔名、日期）。素材被標為可疑時多一個 suspicious: true；沒標就不放這個欄位，舊資料與結果完全不變（SEC-02、NFR-01）
const sourceOf = (m, excerpt) => ({ material_id: m.id, file_name: m.file_name, date: m.date, kind: m.kind, excerpt, ...(m.suspicious === true ? { suspicious: true } : {}) })

// 一個欄位還沒有值時的樣子
export const blank = () => ({ value: null, raw: null, approx: false, off_option: false, needs_check: false, basis: null, base_date: null, sources: [], suspicious_source: false, note: '' })

// 把一句候選換算成程式用的候選；失敗回 { reject } 或 { unreadable }
function convert(c, m, def, opts) {
  const source = sourceOf(m, c.excerpt)
  const base = { field_code: c.field_code, speaker: c.speaker === 'staff' ? 'staff' : 'customer', is_guess: c.is_guess === true, source, shares: Array.isArray(c.shares) ? c.shares : null, approx: false, off_option: false, base_date: null }
  const raw = c.value_text ?? c.excerpt ?? ''
  const type = def.type
  if (type === '選項' || type === '是否') {
    if (c.choice === 'none') return { cand: { ...base, value: null, raw, off_option: true } } // 選項外（R-7、REQ-14）
    if (!def.optionList.includes(c.choice)) return { reject: '選項不在設定檔的清單內' }
    return { cand: { ...base, value: type === '是否' ? (c.choice === '是' ? 1 : 0) : c.choice, raw: c.choice } }
  }
  if (type === '數字') {
    const r = parseNumber(c.value_text, def)
    return r.ok ? { cand: { ...base, value: r.value, raw, approx: r.approx } } : { unreadable: { ...base, raw } }
  }
  if (type === '日期') {
    const r = parseDate(c.value_text, m.date, { newYear: opts.newYear })
    return r.ok ? { cand: { ...base, value: r.value, raw, approx: r.approx, base_date: m.date } } : { unreadable: { ...base, raw } }
  }
  const text = String(c.value_text ?? '').trim()
  return text === '' ? { reject: '沒有文字' } : { cand: { ...base, value: text, raw: text } }
}

// 設定檔寫的補值文字 → 欄位型別的值
function defaultValue(def, text) {
  if (def.type === '數字') return Number.isFinite(Number(text)) ? Number(text) : null
  if (def.type === '是否') return text === '是' || text === '1' ? 1 : text === '否' || text === '0' ? 0 : null
  return text
}

// 條件補值用的條件：欄位有值才算得出來，沒值就當不成立（設計 R-1）
function holds(ast, values) {
  const scope = (name) => {
    const v = values[name]
    if (v === null || v === undefined) return undefined
    return typeof v === 'number' ? num(fromNumber(v)) : str(String(v))
  }
  try {
    const r = evaluate(ast, scope)
    return r.kind === 'bool' && r.b
  } catch {
    return false
  }
}

// 把選值結果轉成需求單的欄位
function toField(p, copiedAs) {
  if (p.adopted) {
    const a = p.adopted
    return {
      ...blank(),
      value: a.off_option ? null : p.value,
      raw: a.raw,
      approx: p.approx,
      off_option: p.off_option,
      needs_check: p.needs_check,
      basis: a.copied ? copiedAs : 'material',
      base_date: a.base_date,
      sources: p.sources,
      suspicious_source: a.source.suspicious === true, // 採用值來自可疑信 → 標「來源：可疑信」，值與判定照用（SEC-02、R-10）
      note: p.note,
    }
  }
  if (p.guess_only) {
    const g = p.guess_only
    return { ...blank(), note: `業務推測「${g.raw}」（${g.source.file_name}），沒有客戶的說法，沒有採用` }
  }
  return blank()
}

const conflictOf = (code, name, p) => ({
  field_code: code,
  name,
  adopted: { value: p.off_option ? null : p.value, raw: p.raw, source: p.adopted.source },
  dropped: p.dropped.map((d) => ({ value: d.cand.off_option ? null : d.cand.value, raw: d.cand.raw, approx: d.cand.approx, source: d.cand.source, rule: d.rule })),
  needs_check: p.needs_check,
})

// 比例原句 → 百分比（R-6）；單位 % 的欄位才會算成幾成幾
const percent = (text) => {
  const r = parseNumber(text, { unit: '%' })
  return r.ok ? r.value : null
}

export function buildRequirement({ content, materials = [], aliases = [], newYear }) {
  const schema = buildSchema(content)
  const groupByCode = new Map(schema.sumGroups.map((g) => [g.code, g]))
  const opts = { newYear }
  const rejected = []
  const unreadable = new Map()
  const cands = new Map()
  const sameAs = []
  const shareList = new Map()
  const add = (code, cand) => cands.set(code, [...(cands.get(code) || []), cand])

  // 1. 換算：AI 的候選句 → 值（不合格的丟掉並記錄原因，R-2）
  for (const m of [...materials].sort((a, b) => cmp(a.id, b.id))) {
    ;(m.candidates || []).forEach((c, i) => {
      const def = schema.byCode.get(c.field_code) || (groupByCode.has(c.field_code) ? { type: '數字', unit: groupByCode.get(c.field_code).unit } : null)
      const where = { material_id: m.id, field_code: c.field_code, index: i }
      if (!def) return rejected.push({ ...where, reason: '欄位代碼不在設定檔' })
      if (c.same_as) return sameAs.push({ m, c, i, def })
      // 合計組的比例原句：不管總量那句看不看得懂、有沒有數字，比例都先收起來（R-6）
      if (groupByCode.has(c.field_code) && Array.isArray(c.shares) && c.shares.length > 0) {
        const source = sourceOf(m, c.excerpt)
        shareList.set(c.field_code, [...(shareList.get(c.field_code) || []), { field_code: c.field_code, value: 0, raw: '', approx: false, off_option: false, speaker: c.speaker === 'staff' ? 'staff' : 'customer', is_guess: c.is_guess === true, order: i, source, shares: c.shares }])
      }
      const r = convert(c, m, def, opts)
      if (r.reject) return rejected.push({ ...where, reason: r.reject })
      if (r.unreadable) return unreadable.set(c.field_code, r.unreadable)
      if (r.cand.value === null && !r.cand.off_option) return undefined
      add(c.field_code, { ...r.cand, order: i })
    })
  }
  const pickType = (code) => (schema.byCode.get(code) || { type: '數字' }).type
  const pick = (code) => pickValue(cands.get(code) || [], { type: pickType(code), aliases })
  const picks = new Map()
  for (const code of [...schema.fields.map((f) => f.code), ...schema.sumGroups.map((g) => g.code)]) picks.set(code, pick(code))

  // 2. 「整間」這類照抄別欄的說法：取該欄的採用值（R-3）
  for (const { m, c, i, def } of sameAs) {
    const target = schema.byCode.get(c.same_as)
    const t = target && picks.get(c.same_as)
    const where = { material_id: m.id, field_code: c.field_code, index: i }
    if (!target || target.type !== def.type) {
      rejected.push({ ...where, reason: '照抄的欄位不在設定檔，或型別不同' })
      continue
    }
    if (!t.adopted || t.off_option) {
      unreadable.set(c.field_code, { raw: c.value_text ?? c.excerpt })
      continue
    }
    add(c.field_code, {
      field_code: c.field_code, value: t.value, raw: c.value_text ?? c.excerpt, approx: t.approx, off_option: false, speaker: c.speaker === 'staff' ? 'staff' : 'customer',
      is_guess: c.is_guess === true, source: sourceOf(m, c.excerpt), shares: null, base_date: null, order: i, copied: true,
    })
  }
  for (const code of new Set(sameAs.map((s) => s.c.field_code))) if (schema.byCode.has(code)) picks.set(code, pick(code))

  // 3. 每個欄位的採用值、出處、標記
  const fields = {}
  const conflicts = []
  for (const def of schema.fields) {
    const p = picks.get(def.code)
    fields[def.code] = toField(p, 'copied')
    if (unreadable.has(def.code) && !p.adopted) fields[def.code] = { ...blank(), raw: unreadable.get(def.code).raw, unreadable: true, note: '原句看不懂，請業務填' }
  }

  // 4. 設定檔的補值：沒人提到才填；先條件補值，再「未提及填」（R-1）
  const values = () => Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.value]))
  for (const def of schema.fields) {
    const f = fields[def.code]
    const mentioned = isFilled(f) || f.unreadable || (cands.get(def.code) || []).length > 0
    if (mentioned) continue
    const hit = def.defaultWhen.find((d) => holds(d.ast, values()))
    const text = hit ? hit.value : def.defaultWhenUnmentioned ? def.defaultWhenUnmentioned.value : null
    const v = text === null ? null : defaultValue(def, text)
    if (v !== null) fields[def.code] = { ...blank(), value: v, raw: String(text), basis: 'default', note: '設定檔預設' }
  }

  // 5. 合計組（R-6、REQ-13）：先在總量上選值、比衝突，再拆到沒有值的欄位
  const totals = {}
  for (const g of schema.sumGroups) {
    const p = picks.get(g.code)
    totals[g.code] = toField(p, 'copied')
    const open = g.members.filter((code) => !isFilled(fields[code]) && !fields[code].unreadable)
    if (!p.adopted || p.off_option || open.length === 0) continue
    if (open.length === 1) {
      fields[open[0]] = { ...blank(), value: p.value, raw: p.raw, approx: p.approx, basis: 'split', sources: p.sources, suspicious_source: p.adopted.source.suspicious === true, note: `合計「${p.raw}」全部算在這一欄` }
      continue
    }
    // 比例：取排名最前、有講比例的那一筆（可以是被捨棄的總量那一筆）
    const withShares = shareList.get(g.code) || []
    const best = withShares.length ? pickValue(withShares, { type: '數字' }).adopted : null
    const pct = {}
    for (const s of best ? best.shares : []) if (open.includes(s.field_code)) pct[s.field_code] = percent(s.text)
    const given = open.filter((code) => Number.isFinite(pct[code]))
    const rest = open.filter((code) => !given.includes(code))
    const sum = given.reduce((n, code) => n + pct[code], 0)
    const clear = given.length > 0 && rest.length <= 1 && (rest.length === 1 ? sum < 100 : sum === 100) && given.every((code) => pct[code] > 0)
    if (rest.length === 1 && clear) pct[rest[0]] = 100 - sum
    if (!clear) {
      const reason = `${g.labels.join('與')}的比例`
      for (const code of open) fields[code] = { ...blank(), missing_reason: reason, note: `客戶講了合計「${p.raw}」，沒有說明比例` }
      continue
    }
    // 除不盡時保持合計不變：最後一欄是合計減掉前面各欄
    let used = 0
    open.forEach((code, idx) => {
      const v = idx === open.length - 1 ? p.value - used : toSafeInteger(round(div(mul(fromNumber(p.value), fromNumber(pct[code])), fromNumber(100)))) // 四捨五入，0.5 進位（CALC-03）
      used += v
      const shareText = best.shares.find((s) => s.field_code === code)
      fields[code] = { ...blank(), value: v, raw: shareText ? `${shareText.text}（合計：${p.raw}）` : `合計：${p.raw}`, approx: p.approx, basis: 'split', sources: p.sources, suspicious_source: p.adopted.source.suspicious === true, note: `合計「${p.raw}」依比例拆開` }
    })
  }

  // 6. 衝突清單：欄位、合計組各一筆（拆成兩欄也只算一筆，設計 F-1）
  for (const def of schema.fields) {
    const p = picks.get(def.code)
    if (p.dropped.length) conflicts.push(conflictOf(def.code, def.name, p))
  }
  for (const g of schema.sumGroups) {
    const p = picks.get(g.code)
    if (p.dropped.length) conflicts.push(conflictOf(g.code, g.name, p))
  }

  // 7. 判定與擋試算（R-7、R-8）
  const j = judge(schema, fields)
  const filled = (def) => isFilled(fields[def.code])
  const required = schema.fields.filter((d) => d.required)
  const summary = {
    required_total: required.length,
    required_filled: required.filter(filled).length,
    // 約值件數：數字與日期分開數；照抄別欄、依比例拆開的不重複算（設計 F-6）
    approx_numbers: schema.fields.filter((d) => d.type === '數字' && fields[d.code].approx && fields[d.code].basis === 'material').length,
    approx_dates: schema.fields.filter((d) => d.type === '日期' && fields[d.code].approx && fields[d.code].basis === 'material').length,
    off_option: schema.fields.filter((d) => fields[d.code].off_option).length,
    conflicts: conflicts.length,
    // 採用值來自可疑信的欄位數（SEC-02）；W04 表頭用它決定要不要標「來源含可疑信」
    suspicious_fields: schema.fields.filter((d) => fields[d.code].suspicious_source).length,
  }
  rejected.sort((a, b) => cmp(a.material_id, b.material_id) || a.index - b.index)
  return { fields, totals, conflicts, missing: j.missing, blockers: j.blockers, verdict: j.verdict, summary, rejected }
}
