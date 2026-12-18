// W06、W08 讀資料與呼叫後端（步驟 5-d，T-12、T-13）。規則：TECH-02、PERM-02、CALC-09、APV-01、CORE-03
// 連線（client）由頁面傳進來，這個檔案自己不 import supabase.js，所以能用 node --test 測。
// 前端只讀存好的結果、只呼叫後端函式，不自己算、不直接寫三張表（TECH-02、CORE-03）。
// 讀資料靠資料庫的列級權限：只讀得到自己公司的資料（PERM-02）。
import { buildW06View } from './w06-view.js'
import { decisionErrorText } from './w08-view.js'

const READ_FAILED = '讀取失敗，請重新整理後再試'

// ---------- W06 ----------

// 讀一個案件的試算畫面資料，轉成 W06View 要的 view
export async function loadW06({ client, caseNo, whoPersonId }) {
  const found = await client
    .from('cases')
    .select('id,case_no,customer_name,contact_name,owner_person_id,stage,is_imported,industry_config_id')
    .eq('case_no', caseNo)
    .maybeSingle()
  if (found.error) return { ok: false, error: READ_FAILED }
  if (!found.data) return { ok: false, error: '找不到這個案件，或你沒有權限看它' }
  const caseRow = found.data

  const byCase = (table, columns) => client.from(table).select(columns).eq('case_id', caseRow.id)
  const [people, requirements, calcs, quotes, ready] = await Promise.all([
    client.from('people').select('id,name,system_role'),
    byCase('requirement_versions', 'id,version_no,status,field_values,industry_config_id').order('version_no', { ascending: false }).limit(1),
    byCase('calc_results', 'id,status,requirement_version_id,industry_config_id,inputs,derived,items,cost,mgmt_fee,suggested_price,floor_price,gross,margin,summary,error,created_at')
      .order('created_at', { ascending: false }).limit(1),
    byCase('quotes', 'id,version_no,status,calc_result_id,price_net,tax,gross,margin,below_floor_reason,approval_level,is_imported,created_at,created_by_person_id,submitted_at,summary')
      .order('version_no', { ascending: false }),
    client.rpc('calc_ready', { p_case_id: caseRow.id }), // REQ-11：能不能試算只問資料庫，畫面不自己判斷
  ])
  if ([people, requirements, calcs, quotes, ready].some((r) => r.error)) return { ok: false, error: READ_FAILED }

  const requirement = requirements.data[0] ?? null
  const calc = calcs.data[0] ?? null
  const quoteIds = quotes.data.map((q) => q.id)
  // 設定檔：只讀名稱、版號、匯入人（CALC-09 通知誰）與「需求欄位」（找預算欄用），不讀公式（CORE-01）
  const configId = requirement?.industry_config_id ?? caseRow.industry_config_id
  const [config, approvals] = await Promise.all([
    configId
      ? client.from('industry_configs').select('id,config_name,version_no,imported_by_person_id,fields:content->fields').eq('id', configId).maybeSingle()
      : { data: null, error: null },
    quoteIds.length
      ? client.from('approvals').select('id,quote_id,step,decision,reason,approver_person_id,decided_at,is_imported').in('quote_id', quoteIds)
      : { data: [], error: null },
  ])
  if (config.error || approvals.error) return { ok: false, error: READ_FAILED }
  // CALC-09：試算失敗時查同名的生效版，有新版才提示。查不到只是少一句提示，不擋畫面。
  const active = calc?.status === 'failed' && config.data
    ? await client.from('industry_configs').select('id').eq('config_name', config.data.config_name).eq('status', 'active').maybeSingle()
    : null

  return {
    ok: true,
    ...buildW06View({
      caseRow, people: people.data, requirement, config: config.data, calc, quotes: quotes.data, approvals: approvals.data, whoPersonId, ready: ready.data, activeConfigId: active?.data?.id ?? null,
    }),
  }
}

// 呼叫後端試算函式 calc（run、reprice、add_item、remove_item）。後端回的白話錯誤原樣給畫面（CALC-09）
export async function callCalc(client, body) {
  const { data, error } = await client.functions.invoke('calc', { body })
  if (!error) return data?.ok === false ? { ok: false, error: data.error ?? '試算失敗' } : { ok: true, data }
  let reason = null
  try {
    reason = (await error.context.json())?.error ?? null
  } catch {
    reason = null
  }
  return { ok: false, error: reason ?? '試算服務暫時無法使用，請稍後再試' }
}

// ---------- W08 ----------

// 讀送核中的報價，連同核准紀錄、案件、人員（APV-01）
export async function loadW08({ client }) {
  const quotes = await client
    .from('quotes')
    .select('id,case_id,version_no,status,price_net,tax,gross,margin,below_floor_reason,approval_level,submitted_at,submitted_by_person_id,summary')
    .eq('status', 'submitted')
    .order('submitted_at', { ascending: true })
  const people = await client.from('people').select('id,name,system_role')
  if (quotes.error || people.error) return { ok: false, error: READ_FAILED }
  if (quotes.data.length === 0) return { ok: true, quotes: [], approvals: [], cases: [], people: people.data }

  const ids = quotes.data.map((q) => q.id)
  const caseIds = [...new Set(quotes.data.map((q) => q.case_id))]
  const [approvals, cases] = await Promise.all([
    client.from('approvals').select('id,quote_id,step,decision,reason,approver_person_id,decided_at,is_imported').in('quote_id', ids),
    client.from('cases').select('id,case_no,customer_name,owner_person_id').in('id', caseIds),
  ])
  if (approvals.error || cases.error) return { ok: false, error: READ_FAILED }
  return { ok: true, quotes: quotes.data, approvals: approvals.data, cases: cases.data, people: people.data }
}

// 核准或退回（APV-01）。退回一定要原因；誰能核准由資料庫檢查（APV-06、CORE-02）
export async function decideQuote({ client, quoteId, decision, reason = null }) {
  const text = typeof reason === 'string' ? reason.trim() : ''
  if (decision === 'rejected' && !text) return { ok: false, error: '退回要填原因' }
  const { data, error } = await client.rpc('decide_quote', {
    p_quote_id: quoteId, p_decision: decision, p_reason: text || null,
  })
  if (error) return { ok: false, error: decisionErrorText(error) }
  return { ok: true, result: data }
}
