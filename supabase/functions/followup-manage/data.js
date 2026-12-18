// PERM-02：使用者讀取沿用列級權限。管理金鑰只用於已核對案件與負責人的寫入。
import { configNameOf } from '../config-import/config-book.js'
import { createRequirementData } from '../requirement/data.js'
import { readDeliveryLog } from './delivery-log.js'

const caseFields = 'id,client_code,case_no,customer_name,contact_name,contact_email,owner_person_id,industry_config_id,stage,status,note,is_imported'
const requirementFields = 'id,case_id,industry_config_id,version_no,status,missing,field_values,lead_status'
const followupFields = 'id,case_id,seq,kind,status,sent_on,replied_on,due_date,missing,subject,body,mail_log_id,is_imported,requirement_version_id,reply_version_no,send_claim,send_claimed_at'

export function createFollowupData(options) {
  const { url, anonKey, serviceKey, fetcher = fetch } = options
  const existing = createRequirementData(options)

  async function rest(path, { token, query, body, prefer } = {}) {
    const endpoint = new URL(`/rest/v1/${path}`, url)
    if (query) endpoint.search = new URLSearchParams(query)
    const key = token ? anonKey : serviceKey
    const headers = { apikey: key, 'Content-Type': 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`
    else if (serviceKey.startsWith('eyJ')) headers.Authorization = `Bearer ${serviceKey}`
    if (prefer) headers.Prefer = prefer
    const response = await fetcher(endpoint, { method: body === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(body) })
    if (!response.ok) {
      const error = new Error('讀寫追問資料時發生問題')
      error.status = response.status
      throw error
    }
    return response.status === 204 ? null : response.json()
  }

  const rows = (token, path, query) => rest(path, { token, query })
  const first = async (token, path, query) => (await rows(token, path, { ...query, limit: 1 }))[0] ?? null
  const service = (name, body) => rest(`rpc/${name}`, { body })

  // PostgREST 每頁有限制，待辦逐頁讀整家公司；排序鍵最後帶主鍵，避免重複或跳漏。
  async function all(token, path, query) {
    const result = []
    const size = 500
    for (let offset = 0;; offset += size) {
      const page = await rows(token, path, { ...query, limit: size, offset })
      result.push(...page)
      if (page.length < size) return result
    }
  }

  return {
    whoami: existing.whoami,
    settings: (token) => first(token, 'system_settings', { id: 'eq.1', select: 'base_date,test_mode,test_mailbox' }),
    mode: async (token, code) => (await first(token, 'client_settings', { client_code: `eq.${code}`, select: 'followup_send_mode' }))?.followup_send_mode ?? 'preview',
    async calendar(token, code, from, to) {
      // 兩個篩選同時限制日期，用 and 避免覆蓋同名參數。日期只由程式算。
      const and = `(date.gte.${from},date.lte.${to})`
      const [official, custom] = await Promise.all([
        all(token, 'holidays', { select: 'date,is_holiday', and, order: 'date.asc' }),
        all(token, 'client_holidays', { select: 'date', client_code: `eq.${code}`, and, order: 'date.asc' }),
      ])
      return { official: new Map(official.map((row) => [row.date, row.is_holiday])), custom: new Set(custom.map((row) => row.date)) }
    },
    caseOf: (token, code, caseNo) => first(token, 'cases', { client_code: `eq.${code}`, case_no: `eq.${caseNo}`, select: caseFields }),
    owner: (token, personId) => personId ? first(token, 'people', { id: `eq.${personId}`, select: 'id,name,email,active,system_role' }) : null,
    requirement: (token, caseId) => first(token, 'requirement_versions', { case_id: `eq.${caseId}`, select: requirementFields, order: 'version_no.desc' }),
    config: existing.readConfig,
    // FUP-01、REQ-13：只比對採用來源，讓信件排除確實由有爭議的合計拆出的約值。
    conflicts: (token, versionId) => versionId ? rows(token, 'conflicts', { select: 'field_code,resolved_at,adopted', requirement_version_id: `eq.${versionId}`, order: 'field_code.asc,id.asc' }) : [],
    hasSuspicious: async (token, caseId) => Boolean(await first(token, 'materials', { case_id: `eq.${caseId}`, suspicious: 'eq.true', select: 'id' })),
    // SEC-03：換窗口要求的狀態。有一封還沒查證是 pending；查完有按「不換」的是 kept；沒有要求或已確認換了是 null
    swapState: async (token, caseId) => {
      const decisions = (await all(token, 'materials', { case_id: `eq.${caseId}`, contact_change: 'not.is.null', select: 'contact_decision', order: 'id.asc' })).map((row) => row.contact_decision)
      return decisions.includes(null) ? 'pending' : decisions.includes('kept') ? 'kept' : null
    },
    calcReady: (token, caseId) => rest('rpc/calc_ready', { token, body: { p_case_id: caseId } }),
    rounds: (token, caseId) => all(token, 'followups', { case_id: `eq.${caseId}`, select: followupFields, order: 'seq.desc,id.desc' }),
    log: (token, refId) => readDeliveryLog({ ...options, token, refId }),
    draft: (body) => service('open_followup_draft', body),
    saveDraft: (body) => service('save_followup_draft', body),
    claim: (body) => service('claim_followup_send', body),
    finish: (body) => service('finish_followup_send', body),
    release: (body) => service('release_followup_send', body),
    recordReply: (body) => service('record_followup_reply', body),
    recordCall: (body) => service('record_followup_call', body),

    async todo(token, scope, role) {
      const client = { client_code: `eq.${scope.code}` }
      if (role === 'gm') {
        const [quotes, approvals, configs, cases] = await Promise.all([
          all(token, 'quotes', { ...client, status: 'eq.submitted', select: 'id,case_id,quote_no,version_no,submitted_at,approval_level', order: 'id.asc' }),
          all(token, 'approvals', { ...client, step: 'eq.manager', decision: 'eq.approved', is_imported: 'eq.false', select: 'id,quote_id,decided_at', order: 'id.asc' }),
          all(token, 'industry_configs', { ...client, status: 'eq.pending_review', select: 'id,config_name,version_no', order: 'id.asc' }),
          all(token, 'cases', { ...client, select: 'id,case_no,customer_name', order: 'id.asc' }),
        ])
        return { quotes, approvals, configs, cases }
      }
      const cases = await all(token, 'cases', { ...client, status: 'in.(進行中,待補資料)', select: caseFields, order: 'case_no.asc' })
      const [followups, requirements, people, configs, suspicious, confirmations, officialEnd, calcs, swaps] = await Promise.all([
        all(token, 'followups', { ...client, sent_on: 'not.is.null', select: 'id,case_id,seq,kind,status,sent_on,due_date,replied_on,reply_version_no,requirement_version_id,is_imported,missing', order: 'seq.desc,id.asc' }),
        all(token, 'requirement_versions', { ...client, select: 'id,case_id,industry_config_id,version_no,status,missing,lead_status,contact_phone:field_values->contact_phone->>value', order: 'version_no.desc,id.asc' }),
        all(token, 'people', { ...client, select: 'id,name,system_role,active', order: 'name.asc,id.asc' }),
        all(token, 'industry_configs', { ...client, select: 'id,config_name,version_no,status,imported_by_person_id,reminders:content->reminders', order: 'id.asc' }),
        // SEC-01：標了「已處理」的不再列待辦
        all(token, 'materials', { ...client, suspicious: 'eq.true', suspicious_handled_at: 'is.null', case_id: 'not.is.null', select: 'id,case_id,file_name', order: 'id.asc' }),
        rows(token, 'holiday_confirmations', { ...client, select: 'year' }),
        first(token, 'holidays', { select: 'date', order: 'date.desc' }),
        // CALC-09：只有業務主管的待辦要看試算失敗；新的在前，每案取第一筆
        role === 'manager' ? all(token, 'calc_results', { ...client, select: 'id,case_id,industry_config_id,status,error', order: 'created_at.desc,id.desc' }) : [],
        // SEC-03：有換窗口要求、又沒確認換的案件，待辦上不給需求單的電話
        all(token, 'materials', { ...client, contact_change: 'not.is.null', case_id: 'not.is.null', select: 'case_id,contact_decision', order: 'id.asc' }),
      ])
      const activeName = configNameOf((await first(token, 'clients', { code: `eq.${scope.code}`, select: 'config_file' }))?.config_file)
      return { cases, followups, requirements, people, configs, suspicious, confirmations, officialEnd: officialEnd?.date, activeName, calcs, swaps }
    },
  }
}
