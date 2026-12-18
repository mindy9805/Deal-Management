// PERM-02、TECH-02：讀取用呼叫者權杖和資料庫列級權限，管理金鑰只用於兩個存檔 RPC。
import { configNameOf } from '../config-import/config-book.js'

export class CalcDataError extends Error {
  constructor(status, data) {
    super(data?.message ?? '資料庫連線失敗')
    this.status = status
    this.code = data?.code
  }
}

export function createCalcData({ url, anonKey, serviceKey, fetcher = fetch }) {
  async function rest(path, { token, body, params, service = false } = {}) {
    const endpoint = new URL('/rest/v1/' + path, url)
    if (params) endpoint.search = new URLSearchParams(params).toString()
    const key = service ? serviceKey : anonKey
    const headers = { apikey: key, 'Content-Type': 'application/json' }
    if (!service) headers.Authorization = 'Bearer ' + token
    else if (key.startsWith('eyJ')) headers.Authorization = 'Bearer ' + key
    const response = await fetcher(endpoint, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok || data === null) throw new CalcDataError(response.status, data)
    return data
  }

  async function one(table, token, params) {
    const rows = await rest(table, { token, params: { ...params, limit: '1' } })
    return rows[0] ?? null
  }

  // CORE-01、NFR-01：已綁定的版本即使後來停用，仍是本案的試算依據。
  async function readConfig(token, caseRow, requirement) {
    const id = requirement?.industry_config_id ?? caseRow.industry_config_id
    const clientCode = 'eq.' + caseRow.client_code
    const base = { select: 'id,config_name,content', client_code: clientCode }
    if (id) return one('industry_configs', token, { ...base, id: 'eq.' + id })
    const client = await one('clients', token, { select: 'config_file', code: clientCode })
    const name = configNameOf(client?.config_file)
    return name ? one('industry_configs', token, { ...base, config_name: 'eq.' + name, status: 'eq.active' }) : null
  }

  return {
    whoami: (token) => rest('rpc/whoami', { token, body: {} }),
    readCase: (token, caseNo, clientCode) => one('cases', token, {
      select: 'id,client_code,owner_person_id,industry_config_id,is_imported',
      client_code: 'eq.' + clientCode,
      case_no: 'eq.' + caseNo,
    }),
    async readState(token, caseRow) {
      const scope = { client_code: 'eq.' + caseRow.client_code, case_id: 'eq.' + caseRow.id }
      const [requirement, calc, quote, settings, thresholds] = await Promise.all([
        one('requirement_versions', token, { ...scope, select: 'id,status,industry_config_id,field_values', order: 'version_no.desc' }),
        one('calc_results', token, {
          ...scope, select: 'id,status,requirement_version_id,industry_config_id,inputs,summary,cost,mgmt_fee,suggested_price,floor_price',
          order: 'created_at.desc,id.desc',
        }),
        one('quotes', token, {
          ...scope, select: 'id,price_net,margin::text,status,calc_result_id,is_imported,summary', order: 'version_no.desc',
        }),
        one('system_settings', token, { select: 'base_date', id: 'eq.1' }),
        // APV-02：核准門檻用呼叫者權杖讀（列級權限只給同公司）；毛利率門檻用文字，保留原本的位數
        one('approval_thresholds', token, { select: 'margin_min::text,gross_limit', client_code: 'eq.' + caseRow.client_code }),
      ])
      const config = await readConfig(token, caseRow, requirement)
      return { case: caseRow, requirement, calc, quote, config, thresholds, baseDate: settings?.base_date ?? null }
    },
    // REQ-11：能不能試算只問資料庫（W04、W05 也用同一支），用呼叫者權杖（PERM-02）
    calcReady: (token, caseId) => rest('rpc/calc_ready', { token, body: { p_case_id: caseId } }),
    saveRun: (body) => rest('rpc/save_calc_run', { service: true, body }),
    saveQuote: (body) => rest('rpc/save_quote_version', { service: true, body }),
  }
}
