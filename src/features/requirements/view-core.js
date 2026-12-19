// W04 需求單確認的顯示規則：把後端存好的需求單變成畫面要的資料（步驟 3 里程碑 3-d，T-8）。
// 規則：REQ-01、REQ-02、REQ-11、REQ-12、REQ-14、LEAD-01、LEAD-02、FLOW-03、PERM-03、PERM-04、STG-03、SEC-02、CORE-01、CORE-03、NFR-01
// 只整理、只顯示，不換算、不判定（CORE-03）：值、判定、缺項、衝突都是後端存好的；業務打的字原樣送回後端，由後端換算。
// 欄位、分組、必填、單位、選項、三要素的名稱一律讀設定檔，程式裡沒有產業名稱或欄位代碼（CORE-01）。
// 純 JavaScript，沒有畫面，node --test 可以直接測；畫面在 FieldTable.jsx 等檔案。
import { dateShort, dateTime, money } from '../../lib/format.js'
import { can } from '../../lib/roles.js'
import { QUOTE_STATUS } from '../quote/w07-view.js'

export const KIND_TEXT = { email: '信件', recording: '錄音', note: '筆記' }

// 衝突的「用了哪條規則」：後端存的是代碼，這裡換成白話（設計 R-5）；不認得的代碼原樣顯示，不編
const RULE_TEXT = {
  source_priority: '來信優先於錄音，錄音優先於筆記',
  newer_date: '同一類素材，取日期較新的',
  tie_file_name: '同類型、同日期，分不出新舊，取檔名排在後面的，請確認',
  guess_last: '業務自己的推測，排在最後',
}
const NOTE_AS_TAG = new Set(['僅筆記來源', '僅錄音來源'])
const NOTE_IN_SOURCE = new Set(['設定檔預設', '業務手動填寫'])
// 可疑信標記（SEC-02）：只顯示後端存好的 suspicious_source，畫面不判斷哪封信可疑
export const SUSPICIOUS_TAG = '來源：可疑信'
export const SUSPICIOUS_HEAD = '來源含可疑信'
const STATUS_TEXT = { pending: '待確認', confirmed: '已確認' }
const LOCK_REASON = {
  no_requirement: '還沒有需求單',
  not_confirmed: '需求單還沒確認',
  not_lead: '判定還是待補資料，補齊並重新確認後才能試算',
  blocked: '有選項外的值被試算公式用到，要先歸類',
}

const isBlank = (v) => v === null || v === undefined || v === ''
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const optionsOf = (def) => (def.type === '是否' ? ['是', '否'] : String(def.options ?? '').split(/[／/、]/).map((x) => x.trim()).filter(Boolean))

// ---------- 值與出處 ----------

// 輸入框、下拉裡的字。數字加千分位；日期照原樣（業務要改的話，後端認得 2026-12-01 這樣的寫法）；
// 選項外的值不替客戶猜，留空等業務歸類（REQ-14）
export function displayText(def, f) {
  if (!f || f.off_option || isBlank(f.value)) return ''
  if (def.type === '數字') return money(f.value)
  if (def.type === '是否') return f.value === 1 || f.value === '1' ? '是' : f.value === 0 || f.value === '0' ? '否' : String(f.value)
  return String(f.value)
}

function describeSource(s) {
  if (!s) return ''
  if (s.kind === 'manual') return '業務手動填寫'
  return [KIND_TEXT[s.kind] ?? '', s.file_name ?? '', s.date ? dateShort(s.date) : ''].filter(Boolean).join('　')
}

// 來源欄：類型、檔名、日期（REQ-02、18.1）；設定檔預設與手動填寫另外說明
export function sourceText(f) {
  if (!f) return ''
  if (f.basis === 'manual') return '業務手動填寫'
  if (f.basis === 'default') return '設定檔預設'
  const prefix = f.basis === 'split' ? '依比例拆' : f.basis === 'copied' ? '照抄別欄' : ''
  return [prefix, describeSource(f.sources?.[0])].filter(Boolean).join('　')
}

const excerptOf = (f) => f?.sources?.[0]?.excerpt ?? f?.raw ?? ''
const noteOf = (f) => (f && f.note && !NOTE_AS_TAG.has(f.note) && !NOTE_IN_SOURCE.has(f.note) ? f.note : '')

// 一個欄位的標籤（REQ-01、REQ-02、REQ-14、LEAD-02）
function tagsOf(f, { conflict, missing }) {
  const tags = []
  if (f?.suspicious_source === true) tags.push({ kind: 'danger', text: SUSPICIOUS_TAG }) // SEC-02
  if (conflict) tags.push({ kind: 'warning', text: '衝突' })
  if (f?.needs_check) tags.push({ kind: 'warning', text: '待確認' })
  if (f?.off_option) tags.push({ kind: 'info', text: '選項外' })
  if (f?.approx) tags.push({ kind: 'neutral', text: '約' })
  if (f && NOTE_AS_TAG.has(f.note)) tags.push({ kind: 'neutral', text: f.note })
  if (f?.basis === 'manual') tags.push({ kind: 'neutral', text: '手動填寫' })
  if (missing) tags.push({ kind: 'danger', text: '待補' })
  return tags
}

// ---------- 需求單表（REQ-12）----------

// 依設定檔的「共通維度」分組，順序照設定檔第一次出現的先後
export function buildGroups(defs, fieldValues, { conflictCodes = new Set(), missingCodes = new Set() } = {}) {
  const fv = fieldValues ?? {}
  const groups = []
  for (const def of defs) {
    let group = groups.find((g) => g.dimension === def.dimension)
    if (!group) groups.push((group = { dimension: def.dimension, rows: [] }))
    const f = fv[def.code]
    const select = def.type === '選項' || def.type === '是否'
    group.rows.push({
      code: def.code,
      name: def.name,
      type: def.type,
      required: Boolean(def.required),
      unit: def.unit || '',
      control: select ? 'select' : 'input',
      options: select ? optionsOf(def) : [],
      text: displayText(def, f),
      offOption: Boolean(f?.off_option),
      rawHint: f?.off_option ? f.raw ?? '' : '',
      approx: Boolean(f?.approx),
      tags: tagsOf(f, { conflict: conflictCodes.has(def.code), missing: missingCodes.has(def.code) && (!f || (isBlank(f.value) && !f.off_option)) }),
      source: sourceText(f),
      excerpt: excerptOf(f),
      note: noteOf(f),
    })
  }
  return groups
}

// ---------- 檢查結果（LEAD-01、LEAD-02、REQ-13）----------

// 判定、缺項是後端存好的，這裡不重判；必填已填幾個＝必填欄位數減掉缺項裡的必填欄位
export function buildCheck(defs, version) {
  const fv = version.field_values ?? {}
  const missing = Array.isArray(version.missing) ? version.missing : []
  const missingCodes = new Set(missing.map((m) => m.field_code))
  const required = defs.filter((d) => d.required)
  const keyNames = [...new Set(defs.map((d) => d.lead_key).filter(Boolean))]
  const count = (pick) => defs.filter(pick).length
  // 只算從素材來的約值；「整間」照抄、設定檔預設的不重複算（REQ-08、設計 F-6）
  const approxFrom = (type) => count((d) => d.type === type && fv[d.code]?.approx && fv[d.code]?.basis === 'material')
  const isLead = version.lead_status === 'lead'
  return {
    keys: keyNames.map((name) => ({ name, filled: !defs.some((d) => d.lead_key === name && missingCodes.has(d.code)) })),
    requiredTotal: required.length,
    requiredFilled: required.filter((d) => !missingCodes.has(d.code)).length,
    lead: isLead
      ? { text: '線索', hint: '三要素與必填欄位都有值' }
      : { text: '待補資料', hint: missing.length ? `還缺：${missing.map((m) => m.name).join('、')}` : '還有欄位沒有值' },
    missing: missing.map((m) => ({ code: m.field_code, name: m.name, reason: m.reason })),
    approxNumbers: approxFrom('數字'),
    approxDates: approxFrom('日期'),
    offOption: count((d) => fv[d.code]?.off_option),
    suspiciousFields: count((d) => fv[d.code]?.suspicious_source === true), // SEC-02
    needsCheck: count((d) => fv[d.code]?.needs_check),
    blockers: (version.blockers ?? []).map((b) => `${b.name}：${b.reason}`),
  }
}

// ---------- 衝突清單（REQ-01、REQ-02）----------

// 衝突裡的一個值：數字加千分位與單位、是否寫是／否、選項外顯示客戶原話；約值加「（約）」
function conflictValue(def, c) {
  if (!c) return ''
  let text
  if (isBlank(c.value)) text = isBlank(c.raw) ? '（空）' : String(c.raw)
  else if (!def) text = typeof c.value === 'number' ? money(c.value) : String(c.value)
  else text = displayText(def, { value: c.value }) + (def.type === '數字' && def.unit ? ` ${def.unit}` : '')
  return c.approx ? `${text}（約）` : text
}

// derived：設定檔的衍生計算，只用名稱（合計組的衝突記在合計上，不是某一個需求欄位，設計 R-6）
export function buildConflicts(rows, defs, derived = []) {
  const order = new Map(defs.map((d, i) => [d.code, i]))
  const byCode = new Map(defs.map((d) => [d.code, d]))
  const names = new Map(derived.map((d) => [d.code, d.name]))
  return (rows ?? [])
    .map((r) => {
      const def = byCode.get(r.field_code)
      return {
        id: r.id ?? r.field_code,
        code: r.field_code,
        // 採用值來自可疑信，而且蓋掉了別的說法（R-10、SEC-02）
        suspicious: r.adopted?.source?.suspicious === true && (r.candidates ?? []).length > 0,
        title: def?.name ?? names.get(r.field_code) ?? r.field_code,
        adopted: { text: conflictValue(def, r.adopted), source: describeSource(r.adopted?.source), excerpt: r.adopted?.source?.excerpt ?? '' },
        dropped: (r.candidates ?? []).map((c) => ({
          text: conflictValue(def, c),
          source: describeSource(c.source),
          excerpt: c.source?.excerpt ?? '',
          rule: RULE_TEXT[c.rule] ?? c.rule ?? '',
        })),
      }
    })
    // 可疑信蓋掉其他來源的排最上面（R-10）；其餘照設定檔欄位順序。順序固定（NFR-01）
    .sort((a, b) => Number(b.suspicious) - Number(a.suspicious) || cmp(order.get(a.code) ?? Infinity, order.get(b.code) ?? Infinity) || cmp(a.code, b.code))
}

// ---------- 異動紀錄（STG-03、DEMO-02）----------

function historyValue(def, text) {
  if (isBlank(text)) return '（空）'
  if (def?.type === '數字' && /^-?\d+(\.\d+)?$/.test(text)) return money(Number(text))
  if (def?.type === '是否') return text === '1' ? '是' : text === '0' ? '否' : text
  return text
}

function historyText(a, defs) {
  if (a.entity === 'requirement_versions') {
    if (a.action === 'create') return `產生新版本需求單（${STATUS_TEXT[a.to_value] ?? a.to_value ?? ''}）`
    if (a.action === 'status' && a.from_value === 'pending' && a.to_value === 'confirmed') return '確認需求單（待確認 → 已確認）'
    if (a.action === 'status') return `需求單狀態：${STATUS_TEXT[a.from_value] ?? a.from_value} → ${STATUS_TEXT[a.to_value] ?? a.to_value}`
    if (a.action === 'edit') {
      const def = defs.find((d) => d.code === a.detail?.field_code)
      return `修改「${def?.name ?? a.detail?.field_code ?? '欄位'}」：${historyValue(def, a.from_value)} → ${historyValue(def, a.to_value)}`
    }
  }
  // FUP-07、FUP-03、STG-06：追問畫面寫下的兩種紀錄。通話內容只有這裡看得到
  if (a.action === 'followup_reply_recorded') return `登記客戶回覆（回覆日 ${a.to_value ?? '未填'}）`
  if (a.action === 'followup_phone_recorded') return `電話補件通話紀錄：${a.detail?.note ?? '（空）'}`
  if (a.entity === 'cases' && a.action === 'create') return '建立案件'
  if (a.entity === 'cases' && a.action === 'stage') return `階段：${a.from_value ?? '（空）'} → ${a.to_value ?? '（空）'}` // STG-01
  if (a.entity === 'cases' && a.action === 'status') {
    const reason = a.to_value === '未成交結案' ? a.detail?.close_reason : null // STG-02：結案時記下的原因
    return `案件狀態：${a.from_value ?? '（空）'} → ${a.to_value ?? '（空）'}${reason ? `（原因：${reason}）` : ''}`
  }
  // STG-03、APV-05：報價單的建立與狀態變更（送核、核准、退回、寄出、改價取代）
  const quoteStatus = (v) => QUOTE_STATUS[v]?.label ?? v ?? '（空）'
  if (a.entity === 'quotes' && a.action === 'create') return `建立報價單（${quoteStatus(a.to_value)}）`
  if (a.entity === 'quotes' && a.action === 'status') return `報價單狀態：${quoteStatus(a.from_value)} → ${quoteStatus(a.to_value)}`
  return `${a.entity}／${a.action}` // 不認得的紀錄照實寫，不丟掉
}

// 新到舊排列；紀錄只能新增、不能修改（STG-03）
export function buildHistory(audit, people, defs) {
  const names = new Map((people ?? []).map((p) => [p.id, p.name]))
  return [...(audit ?? [])]
    .sort((a, b) => cmp(String(b.at), String(a.at)) || cmp(b.id, a.id))
    .map((a) => ({
      id: a.id,
      at: dateTime(a.at),
      actor: names.get(a.acting_person_id) ?? a.login_email ?? '系統',
      text: historyText(a, defs),
    }))
}

// ---------- 確認與鎖（REQ-11、FLOW-03、INV-3）----------

// ready：資料庫函式 calc_ready 的回答 { ready, version_id, reasons }
export function lockText(ready) {
  if (ready?.ready === true) return { locked: false, text: '可以試算：需求單已確認、是線索、沒有擋住的選項外的值' }
  const reasons = (ready?.reasons ?? []).map((r) => LOCK_REASON[r] ?? r)
  return { locked: true, text: reasons.length ? `試算鎖住中：${reasons.join('；')}` : '試算鎖住中' }
}

export function confirmedText(version, people) {
  if (version.status !== 'confirmed') return `待確認（v${version.version_no}）`
  const who = (people ?? []).find((p) => p.id === version.confirmed_by_person_id)?.name ?? '負責業務'
  return `已由${who}於 ${dateTime(version.confirmed_at)} 確認（v${version.version_no}）`
}

export const versionLabel = (v) => `v${v.version_no}　${STATUS_TEXT[v.status] ?? v.status}`

// ---------- 整個畫面 ----------

const READONLY_ROLE = '業務主管與總經理只能查看，需求單由負責業務修改與確認'
const READONLY_UNASSIGNED = '這個案件還沒有指派負責業務，先指派後才能修改與確認'
const READONLY_NOT_OWNER = '只有這個案件的負責業務可以修改與確認'
const READONLY_OLD = '這是舊版本，只能查看；切換到最新版本才能修改與確認'

// 輸入都是從資料庫讀回來的原樣：caseRow、people、versions（新到舊）、config（含 fields、derived）、
// conflicts（選到的那一版）、materials、audit、ready（calc_ready 的回答）；whoPersonId、role 是目前的身分（DEMO-02）
export function buildW04View({ caseRow, people = [], versions = [], versionNo = null, config, conflicts = [], materials = [], audit = [], ready, whoPersonId, role }) {
  const names = new Map(people.map((p) => [p.id, p.name]))
  const sorted = [...versions].sort((a, b) => b.version_no - a.version_no)
  const latest = sorted[0] ?? null
  // PERM-03：只有這個案件的負責業務能改、能確認；業務主管、總經理只能看（資料庫還會再擋一次）
  const owner = can('edit', role) && !isBlank(caseRow.owner_person_id) && caseRow.owner_person_id === whoPersonId
  const roleReason = !can('edit', role) ? READONLY_ROLE : isBlank(caseRow.owner_person_id) ? READONLY_UNASSIGNED : !owner ? READONLY_NOT_OWNER : null
  const base = {
    case: { id: caseRow.id, case_no: caseRow.case_no, customer_name: caseRow.customer_name, stage: caseRow.stage, status: caseRow.status, owner_name: names.get(caseRow.owner_person_id) ?? null },
    configLabel: config ? `${config.config_name} v${config.version_no}` : null,
    materialCount: materials.length,
    lock: lockText(ready),
    canBuild: owner,
  }
  if (!latest) return { state: 'empty', ...base, readOnlyReason: roleReason }
  if (!config) return { state: 'no_config', ...base, readOnlyReason: roleReason }

  const selected = sorted.find((v) => v.version_no === versionNo) ?? latest
  const isLatest = selected.version_no === latest.version_no
  const defs = config.fields ?? []
  const canEdit = owner && isLatest
  const check = buildCheck(defs, selected)
  const missingCodes = new Set((Array.isArray(selected.missing) ? selected.missing : []).map((m) => m.field_code))
  return {
    state: 'ok',
    ...base,
    version: { id: selected.id, version_no: selected.version_no, status: selected.status, isLatest },
    versionOptions: sorted.map((v) => ({ value: v.version_no, label: versionLabel(v) })),
    confirmedText: confirmedText(selected, people),
    groups: buildGroups(defs, selected.field_values, { conflictCodes: new Set(conflicts.map((c) => c.field_code)), missingCodes }),
    check,
    // 表頭標「來源含可疑信」：這一版有欄位的採用值來自可疑信（SEC-02、AC-13）；不影響確認與試算的鎖
    suspicious: check.suspiciousFields > 0 ? { count: check.suspiciousFields, text: SUSPICIOUS_HEAD } : null,
    conflicts: buildConflicts(conflicts, defs, config.derived ?? []),
    history: buildHistory(audit, people, defs),
    canEdit,
    canConfirm: canEdit && selected.status === 'pending',
    readOnlyReason: roleReason ?? (isLatest ? null : READONLY_OLD),
  }
}

// ---------- 儲存修改（CORE-03）----------

// 只送有改的欄位，送業務打的原字；換算、判定都由後端做，畫面不算（CORE-03）。
// 下拉選回「請選擇」不算修改；把有值的欄位清空會送出去，由後端說明要填值，不在畫面上偷偷丟掉
export function changesFrom(rows, edits) {
  const changes = []
  for (const row of rows) {
    if (!Object.hasOwn(edits, row.code)) continue
    const typed = String(edits[row.code] ?? '').trim()
    if (typed === row.text.trim()) continue
    if (row.control === 'select' && typed === '') continue
    changes.push({ field_code: row.code, value_text: typed })
  }
  return changes
}
