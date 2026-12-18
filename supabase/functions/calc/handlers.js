import { CalcError } from '../_shared/formula/decimal.js'
import { CalcDataError } from './data.js'
import { importedBasisOf, levelOf, negotiationOf, plainValue, priceAt, runCalc } from './engine.js'

const ACTIONS = new Set(['run', 'reprice', 'add_item', 'remove_item'])
const REQ_CHANGED = '最新需求單尚未確認或已變更，請先確認需求單'
const NO_THRESHOLDS = '讀不到這家公司的核准門檻，請總經理到 W10 確認設定'
const LOCK_MESSAGE = {
  not_confirmed: REQ_CHANGED,
  not_lead: '需求單判定還是待補資料，補齊並重新確認後才能試算',
  blocked: '有選項外的值被試算公式用到，請先到需求單歸類',
}
const response = (status, body) => ({ status, body })
const problem = (status, error) => response(status, { ok: false, error })

// PERM-02、REQ-11：先辨認目前登入身分與案件，算完後存檔交易會再次檢查。
export async function handleCalc(db, token, args) {
  if (!token) return problem(401, '請先登入')
  if (!ACTIONS.has(args?.action) || typeof args.case_no !== 'string' || !args.case_no.trim()) {
    return problem(400, '請提供案件編號及支援的試算操作')
  }
  try {
    const who = await db.whoami(token)
    if (!who?.person?.id || !who.client?.code) return problem(403, '請先登入或在頁首選身分')
    const caseRow = await db.readCase(token, args.case_no.trim(), who.client.code)
    if (!caseRow || caseRow.client_code !== who.client.code) return problem(404, '找不到這個案件')
    const actor = who.person.id
    if (caseRow.owner_person_id !== actor || !['sales', 'manager'].includes(who.role)) {
      return problem(403, '只有這個案件的負責業務可以操作')
    }
    const state = await db.readState(token, caseRow)
    if (args.action === 'reprice') return await reprice(db, token, actor, state, args)
    if (state.requirement?.status !== 'confirmed') return problem(409, REQ_CHANGED)
    const locked = await calcLock(db, token, state)
    if (locked) return problem(409, locked)
    return await saveRun(db, actor, state, args)
  } catch (error) {
    if (error instanceof CalcError) return problem(400, error.reason)
    if (error instanceof CalcDataError) {
      if (error.status === 401) return problem(401, '登入已失效，請重新登入')
      if (error.code === '42501') return problem(403, '目前身分沒有權限操作這個案件')
      if (error.code === '40001') return problem(409, '需求單或報價已更新，請重新整理後再試')
      if (error.code === '22023') return problem(400, '試算或報價資料有誤，請檢查後再試')
    }
    console.error('calc 寫入或讀取失敗', error)
    return problem(500, '試算資料處理失敗，請稍後再試')
  }
}

// REQ-11、REQ-14、Q-071-4：最新版要已確認、是線索、沒有擋試算的選項外值才能算；回傳不能算的原因，可以算就回傳 null
async function calcLock(db, token, state) {
  const ready = await db.calcReady(token, state.case.id)
  if ((ready?.version_id ?? null) !== (state.requirement?.id ?? null)) return '需求單已更新，請重新整理後再試'
  if (ready?.ready === true) return null
  return LOCK_MESSAGE[ready?.reasons?.[0]] ?? REQ_CHANGED
}

// CALC-07、APV-05：每次改價只更新這一版的金額快照，並留下前一版價格。
// APV-02、APV-05：每個新版本都重新判定核准層級，連同當時的門檻存進快照；送核時資料庫會比對門檻沒變。
function quotePayload(state, basis, price, reason, kind) {
  const calculated = priceAt({ price, costPlusMgmt: basis.cost_plus_mgmt, floorPrice: basis.floor_price })
  const { below_floor, margin_pct_1dp, margin_pct_2dp, ...amounts } = calculated
  const approval = levelOf({ price, costPlusMgmt: basis.cost_plus_mgmt, floorPrice: basis.floor_price, thresholds: state.thresholds })
  return {
    ...amounts,
    approval_level: approval.level,
    below_floor_reason: below_floor ? reason : null,
    expected_quote_id: state.quote?.id ?? null,
    summary: {
      ...basis,
      margin_pct_1dp, margin_pct_2dp, below_floor,
      approval_reasons: approval.reasons,
      thresholds: approval.thresholds,
      change_kind: kind,
      prev_price_net: state.quote?.price_net ?? null,
      // APV-08、QUOTE-03：記下這一版用的產業設定。匯入案件改價沒有試算結果，寄出時靠它找有效天數，核准後也不會變
      industry_config_id: state.config?.id ?? null,
    },
  }
}

async function saveRun(db, actor, state, args) {
  const { requirement, config, calc, quote } = state
  let manualItems = calc?.inputs?.manual_items ?? []

  // QUOTE-02：每筆手動項目追蹤填寫人，只有加項的人可刪除。
  if (args.action === 'add_item') {
    const name = typeof args.name === 'string' ? args.name.trim() : ''
    if (!name || !Number.isSafeInteger(args.amount) || args.amount < 0) {
      return problem(400, '請填寫項目名稱和 0 以上的整數金額')
    }
    manualItems = [...manualItems, { key: 'manual-' + crypto.randomUUID(), name, amount: args.amount, author_person_id: actor }]
  }
  if (args.action === 'remove_item') {
    const item = manualItems.find((entry) => entry.key === args.item_key)
    if (!item) return problem(400, '找不到要刪除的手動項目')
    if (item.author_person_id !== actor) return problem(403, '只有填寫人可以刪除這個手動項目')
    manualItems = manualItems.filter((entry) => entry.key !== item.key)
  }

  const fieldValues = requirement.field_values
  const inputs = { field_values: structuredClone(fieldValues), manual_items: manualItems }
  const record = {
    requirement_version_id: requirement.id,
    industry_config_id: config?.id ?? null,
    expected_calc_id: calc?.id ?? null,
    expected_quote_id: quote?.id ?? null,
    base_date: state.baseDate,
    inputs,
  }
  const result = runCalc({ content: config?.content, fieldValues, manualItems })
  let nextQuote = null
  if (result.ok && !state.thresholds) return problem(409, NO_THRESHOLDS)
  if (result.ok) {
    const budgetField = config.content.fields?.find((field) => field.lead_key === '預算')?.code
    const budget = budgetField && Object.hasOwn(fieldValues, budgetField) ? plainValue(fieldValues[budgetField]) : null // REQ-01
    const { cost, mgmt_fee, cost_plus_mgmt, suggested_price, floor_price, tax, margin_pct_1dp } = result
    const negotiation = negotiationOf({ budget, floor: floor_price, suggested: suggested_price })
    const basis = { cost, mgmt_fee, cost_plus_mgmt, suggested_price, floor_price, negotiation, base: 'calc' }
    nextQuote = quotePayload(state, basis, suggested_price, null, args.action === 'run' ? 'calc' : 'manual_item')
    Object.assign(record, {
      status: 'ok', cost, mgmt_fee, suggested_price, floor_price, gross: result.price_with_tax, margin: result.margin,
      derived: result.derived.map((entry) => ({ ...entry, value_display: entry.value })),
      items: result.items,
      summary: { cost_plus_mgmt, tax, margin_pct_1dp, negotiation },
    })
    inputs.used_fields = result.inputs.map((entry) => ({ ...entry, value_display: String(entry.value) }))
  } else {
    record.status = 'failed'
    record.error = { ...result.error, config_name: config?.config_name ?? null }
  }

  // STG-01：要不要從可行性評估進到提案由資料庫在同一個交易裡判斷（試算成功、需求單已確認且是線索、案子還在可行性評估）
  const saved = await db.saveRun({
    p_actor: actor, p_case_id: state.case.id, p_calc: record, p_quote: nextQuote, p_advance_stage: true,
  })
  return response(200, { ok: true, ...saved })
}

async function reprice(db, token, actor, state, args) {
  if (!Number.isSafeInteger(args.price) || args.price <= 0 || (args.reason != null && typeof args.reason !== 'string')) {
    return problem(400, '請填寫大於 0 的整數報價，理由請用文字')
  }

  const { calc, quote, requirement } = state
  let basis
  if (calc) {
    if (requirement?.status !== 'confirmed' || calc.requirement_version_id !== requirement.id) return problem(409, REQ_CHANGED)
    if (calc.status !== 'ok') return problem(409, '最新試算未成功，請先重新試算')
    const locked = await calcLock(db, token, state)
    if (locked) return problem(409, locked)
    const { cost, mgmt_fee, suggested_price, floor_price, summary } = calc
    basis = {
      cost, mgmt_fee, suggested_price, floor_price,
      cost_plus_mgmt: summary?.cost_plus_mgmt ?? cost + mgmt_fee,
      negotiation: summary?.negotiation ?? null,
      base: 'calc',
    }
  } else if (state.case.is_imported && quote) {
    if (requirement && requirement.status !== 'confirmed') return problem(409, REQ_CHANGED)
    if (quote.summary?.base === 'imported') {
      const { cost_plus_mgmt, floor_price, suggested_price } = quote.summary
      basis = { base: 'imported', cost_plus_mgmt, floor_price, suggested_price }
    } else if (quote.is_imported) {
      const minMargin = state.config?.content?.params?.find((p) => p.code === 'min_margin')?.value
      basis = { base: 'imported', ...importedBasisOf({ price: quote.price_net, margin: quote.margin, minMargin }) }
    }
  }
  if (!basis || !Number.isSafeInteger(basis.floor_price) || !Number.isSafeInteger(basis.cost_plus_mgmt)) {
    return problem(409, '請先完成試算或確認已有匯入報價')
  }
  const reason = args.reason?.trim() || null
  if (args.price < basis.floor_price && !reason) return problem(400, '報價低於底價，請填寫一句理由')
  if (!state.thresholds) return problem(409, NO_THRESHOLDS)

  const saved = await db.saveQuote({
    p_actor: actor, p_case_id: state.case.id, p_quote: {
      ...quotePayload(state, basis, args.price, reason, 'reprice'),
      calc_result_id: calc?.id ?? null,
      expected_requirement_id: requirement?.id ?? null,
    },
  })
  return response(200, { ok: true, ...saved })
}
