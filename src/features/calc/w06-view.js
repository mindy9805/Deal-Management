// W06 報價試算：把資料表的列轉成畫面要的 view（步驟 5-d，T-12）。
// 規則：CALC-06、CALC-07、CALC-09、QUOTE-02、APV-01、APV-02、APV-05、PERM-03、CORE-01、CORE-03
// 純對應：金額、毛利率、核准層級都是後端存好的值，這裡原樣搬進 view，不加減乘除、不估、不改（CORE-03）。
// 這個檔案不連資料庫；讀資料在 api.js，畫面在 W06View.jsx。
import { isConfigError, shouldUpgrade } from '../../../supabase/functions/calc/config-failure.js'
import { pathOf } from '../../lib/roles.js'
import { lockText } from '../requirements/view-core.js'

// 狀態與層級的中文標籤（顯示用）
const QUOTE_STATUS_LABEL = {
  draft: '草稿',
  submitted: '送核中',
  approved: '已核准',
  rejected: '退回',
  sent: '已寄出',
  superseded: '已取代',
}
export const LEVEL_LABEL = { manager: '只需業務主管', manager_gm: '業務主管＋總經理' }
const STEP_LABEL = { manager: '業務主管', gm: '總經理' }
const DECISION_LABEL = { approved: '核准', rejected: '退回' }
const CHANGE_KIND_LABEL = { calc: '試算', manual_item: '手動項目', reprice: '改價' }

const blank = (v) => v === null || v === undefined || v === ''
const orNull = (v) => (blank(v) ? null : v)

// 報價這一輪的核准紀錄從送核那一刻起算（APV-01）；ISO 字串直接比大小
function sameRound(approval, quote) {
  if (approval.is_imported) return false
  if (!quote.submitted_at) return false
  return String(approval.decided_at) >= String(quote.submitted_at)
}

export function buildW06View({ caseRow, people = [], requirement = null, config = null, calc = null, quotes = [], approvals = [], whoPersonId = null, ready = null, activeConfigId = null }) {
  const personById = new Map(people.map((p) => [p.id, p]))
  const nameOf = (id) => personById.get(id)?.name ?? null

  // CALC-06、CORE-01：預算是設定檔「線索三要素」標「預算」的那個欄位，不寫死欄位代碼
  const budgetCode = config?.fields?.find((f) => f.lead_key === '預算')?.code
  // REQ-01：需求單欄位存成 { value, raw… }，顯示 value；舊資料是純值也照顯示
  const boxed = budgetCode ? requirement?.field_values?.[budgetCode] : null
  const budgetValue = boxed !== null && typeof boxed === 'object' && 'value' in boxed ? boxed.value : boxed

  const requirementStatus = !requirement ? 'none' : requirement.status === 'confirmed' ? 'confirmed' : 'pending'

  // REQ-11、Q-071-4：能不能試算照資料庫 calc_ready 的回答。匯入案件沒有試算、只用舊報價改價時，只有待確認才鎖（Q-067-7、STG-05）
  const locked = caseRow.is_imported && !calc ? requirementStatus === 'pending' : ready?.ready !== true
  // REQ-11：需求單改版並重新確認後，舊版算出來的金額不再顯示，要重新試算
  const stale = requirementStatus === 'confirmed' && Boolean(calc) && calc.requirement_version_id !== requirement.id

  // PERM-03、CORE-02：只有這個案件的負責業務可以操作；真正的權限由後端檢查
  const canEdit = Boolean(whoPersonId) && caseRow.owner_person_id === whoPersonId

  const view = {
    case: {
      case_no: caseRow.case_no,
      customer_name: caseRow.customer_name,
      stage: caseRow.stage,
      owner_name: nameOf(caseRow.owner_person_id),
      contact_name: orNull(caseRow.contact_name),
      config_label: config ? `${config.config_name} v${config.version_no}` : null,
      budget: orNull(budgetValue),
    },
    can_edit: canEdit,
    requirement: {
      status: requirementStatus,
      version_no: requirement?.version_no ?? null,
      calc_locked: locked,
      // 畫面上已經有「試算鎖住中」標籤，這裡只留原因
      lock_text: locked ? lockText(ready).text.replace(/^試算鎖住中：?/, '') || null : null,
      stale,
    },
    requirement_to: pathOf('w04', { caseNo: caseRow.case_no }),
    calc: calc ? calcView(calc, nameOf, whoPersonId) : null,
    quote: null,
    history: historyView(quotes, nameOf),
    preview_to: pathOf('w07', { caseNo: caseRow.case_no }),
  }

  // 新到舊；被新版本取代的不是目前這一版（失敗的試算會把草稿作廢）
  const current = quotes.find((q) => q.status !== 'superseded') ?? null
  if (current) view.quote = quoteView(current, approvals.filter((a) => a.quote_id === current.id), personById)
  // CALC-09：試算撞到設定檔錯誤、而且已有新的生效版 → 提示重新整理需求單
  view.newer_config = shouldUpgrade({ calc, boundId: requirement?.industry_config_id ?? caseRow.industry_config_id ?? config?.id, activeId: activeConfigId })
  // CALC-09：設定檔的錯要由匯入那一版的業務主管修，畫面寫出是誰；已經有修好的新版就改提示重新整理（上一行）。
  // 失敗時用的不是畫面讀到的這一版，就不猜是誰匯入的，只寫「業務主管」。
  view.notify_manager = calc?.status === 'failed' && isConfigError(calc.error) && !view.newer_config
    ? { name: calc.industry_config_id === config?.id ? nameOf(config?.imported_by_person_id) : null }
    : null
  return { view }
}

// 試算結果；失敗時只留錯誤與手動項目（CALC-09、QUOTE-02）
function calcView(calc, nameOf, whoPersonId) {
  const ok = calc.status === 'ok'
  const manualItems = calc.inputs?.manual_items ?? []
  // QUOTE-02：手動項目標填寫人；只有填寫人本人可以刪（後端也會檢查）
  const manualRow = (item, amount) => ({
    key: item.key, code: null, name: item.name, category: '手動項目', formula: null, amount, manual: true,
    author_name: nameOf(item.author_person_id),
    can_remove: Boolean(whoPersonId) && item.author_person_id === whoPersonId,
  })
  const items = ok
    ? (calc.items ?? []).map((item) => (item.manual ? manualRow(item, item.amount) : pick(item, ['key', 'code', 'name', 'category', 'formula', 'amount', 'manual'])))
    : manualItems.map((m) => manualRow(m, null))
  const base = {
    status: calc.status,
    at: calc.created_at,
    by_name: nameOf(calc.inputs?.run_by_person_id),
    inputs: (calc.inputs?.used_fields ?? []).map((f) => ({ code: f.code, name: f.name, value_display: f.value_display ?? String(f.value) })),
    derived: (calc.derived ?? []).map((d) => ({ code: d.code, name: d.name, value_display: d.value_display ?? String(d.value) })),
    items,
  }
  if (!ok) {
    return { ...base, inputs: [], derived: [], error: errorView(calc.error) }
  }
  const summary = calc.summary ?? {}
  return {
    ...base,
    cost: calc.cost,
    mgmt_fee: calc.mgmt_fee,
    cost_plus_mgmt: orNull(summary.cost_plus_mgmt),
    suggested_price: calc.suggested_price,
    floor_price: calc.floor_price,
    price_with_tax: calc.gross,
    margin_pct: percent(summary.margin_pct_1dp),
    negotiation: summary.negotiation ?? null,
    error: null,
  }
}

// CALC-09：原因加上位置（哪一張表、第幾列、哪個代碼）和缺少的欄位
function errorView(error) {
  const e = error ?? {}
  const where = e.sheet ? `${e.sheet}${blank(e.row) ? '' : `第 ${e.row} 列`}${e.code ? ` ${e.code}` : ''}` : null
  return { reason: e.reason ?? '試算失敗', where, missing_fields: e.missing_fields ?? [] }
}

const percent = (text) => (blank(text) ? null : `${text}%`)
function pick(object, keys) {
  return Object.fromEntries(keys.map((k) => [k, object[k]]))
}

function quoteView(quote, quoteApprovals, personById) {
  const summary = quote.summary ?? {}
  const imported = summary.base === 'imported' || Boolean(quote.is_imported)
  const round = quoteApprovals
    .filter((a) => sameRound(a, quote))
    .sort((a, b) => String(a.decided_at).localeCompare(String(b.decided_at)))
  const toRow = (a) => {
    const approver = personById.get(a.approver_person_id)
    return {
      step_label: STEP_LABEL[a.step] ?? a.step,
      decision_label: DECISION_LABEL[a.decision] ?? a.decision,
      approver_name: approver?.name ?? null,
      // CORE-02：主管關由總經理處理，就是代核
      is_proxy: a.step === 'manager' && approver?.system_role === 'gm',
      reason: orNull(a.reason),
      at: a.decided_at,
    }
  }
  const rows = round.map(toRow)
  // APV-01：退回要有原因；顯示最後一筆退回
  const rejected = quote.status === 'rejected' ? rows.filter((r) => r.decision_label === DECISION_LABEL.rejected).at(-1) : null
  return {
    id: quote.id,
    version_no: quote.version_no,
    status: quote.status,
    status_label: QUOTE_STATUS_LABEL[quote.status] ?? quote.status,
    price_net: quote.price_net,
    tax: quote.tax,
    gross: quote.gross,
    margin_pct: percent(summary.margin_pct_1dp),
    level_label: LEVEL_LABEL[quote.approval_level] ?? null,
    level_reasons: summary.approval_reasons ?? [],
    below_floor: Boolean(summary.below_floor),
    below_floor_reason: orNull(quote.below_floor_reason),
    base_label: imported ? '由追蹤表推算' : null,
    floor_price: orNull(summary.floor_price),
    reject: rejected ? { reason: rejected.reason, step_label: rejected.step_label, approver_name: rejected.approver_name, is_proxy: rejected.is_proxy, at: rejected.at } : null,
    approvals: rows,
  }
}

// CALC-07：每一版一列，新的在上面；前一版價格是後端寫進快照的值
function historyView(quotes, nameOf) {
  return quotes
    .filter((q) => q.summary?.change_kind)
    .map((q) => ({
      version_no: q.version_no,
      at: q.created_at,
      by_name: nameOf(q.created_by_person_id),
      from_price: orNull(q.summary.prev_price_net),
      to_price: q.price_net,
      margin_pct: percent(q.summary.margin_pct_1dp),
      level_label: LEVEL_LABEL[q.approval_level] ?? null,
      reason: orNull(q.below_floor_reason),
      kind_label: CHANGE_KIND_LABEL[q.summary.change_kind] ?? null,
    }))
    .sort((a, b) => b.version_no - a.version_no)
}
