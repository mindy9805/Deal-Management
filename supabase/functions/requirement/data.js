// PERM-02、TECH-02、TECH-03：讀資料用呼叫者的登入權杖和資料庫列級權限；管理金鑰只用在存版本和 AI 快取。
import { configNameOf } from '../config-import/config-book.js'

// 系統身分（步驟 9 R-11b）：當成讀取函式的 token 傳入時改用管理金鑰。是 Symbol，HTTP 進來的字串冒充不了
export const SYSTEM = Symbol('system')

export class RequirementDataError extends Error {
  constructor(status, data) {
    super(data?.message ?? '資料庫連線失敗')
    this.status = status
    this.code = data?.code
  }
}

export function createRequirementData({ url, anonKey, serviceKey, fetcher = fetch }) {
  // service：用管理金鑰（只有存版本與 AI 快取）；prefer：PostgREST 的 Prefer 標頭；empty：回應沒有內容也算成功
  async function rest(path, { token, body, params, service = false, prefer, empty = false } = {}) {
    const endpoint = new URL('/rest/v1/' + path, url)
    if (params) endpoint.search = new URLSearchParams(params).toString()
    const admin = service || token === SYSTEM
    const key = admin ? serviceKey : anonKey
    const headers = { apikey: key, 'Content-Type': 'application/json' }
    if (!admin) headers.Authorization = 'Bearer ' + token
    else if (key.startsWith('eyJ')) headers.Authorization = 'Bearer ' + key
    if (prefer) headers.Prefer = prefer
    const response = await fetcher(endpoint, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const data = await response.json().catch(() => null)
    if (!response.ok || (data === null && !empty)) throw new RequirementDataError(response.status, data)
    return data
  }
  const one = async (table, token, params, service = false) => (await rest(table, { token, service, params: { ...params, limit: '1' } }))[0] ?? null

  // CORE-01、NFR-01：需求單綁的版本 > 案件綁的版本 > 這家公司現在生效的版本；已綁定的版本即使後來停用，仍是依據
  async function readConfig(token, caseRow, latest) {
    const id = latest?.industry_config_id ?? caseRow.industry_config_id
    const scope = 'eq.' + caseRow.client_code
    const base = { select: 'id,config_name,content', client_code: scope }
    if (id) return one('industry_configs', token, { ...base, id: 'eq.' + id })
    const client = await one('clients', token, { select: 'config_file', code: scope })
    const name = configNameOf(client?.config_file)
    return name ? one('industry_configs', token, { ...base, config_name: 'eq.' + name, status: 'eq.active' }) : null
  }

  return {
    whoami: (token) => rest('rpc/whoami', { token, body: {} }),
    readCase: (token, caseNo, clientCode) => one('cases', token, { select: 'id,client_code,case_no,owner_person_id,industry_config_id,status', client_code: 'eq.' + clientCode, case_no: 'eq.' + caseNo }),
    // 已歸戶（done）的素材；內文是步驟 2 解碼後的 content
    readMaterials: (token, caseRow) => rest('materials', { token, params: { select: 'id,kind,file_name,material_date,sha256,content,suspicious,inbound_mails(status)', client_code: 'eq.' + caseRow.client_code, case_id: 'eq.' + caseRow.id, status: 'eq.done', order: 'id.asc' } }),
    readConfig,
    // CALC-09（8-h R-2）：上一次試算與同名的生效版，判斷修好設定檔後要不要改用新版
    readLatestCalc: (token, caseRow) => one('calc_results', token, { select: 'status,error,industry_config_id', client_code: 'eq.' + caseRow.client_code, case_id: 'eq.' + caseRow.id, order: 'created_at.desc,id.desc' }),
    readActiveConfig: (token, caseRow, configName) => one('industry_configs', token, { select: 'id,config_name,content', client_code: 'eq.' + caseRow.client_code, config_name: 'eq.' + configName, status: 'eq.active' }),
    readLatest: (token, caseRow) => one('requirement_versions', token, { select: 'id,version_no,status,field_values,lead_status,input_hash,industry_config_id', client_code: 'eq.' + caseRow.client_code, case_id: 'eq.' + caseRow.id, order: 'version_no.desc' }),
    readConflicts: (token, versionId) => rest('conflicts', { token, params: { select: 'field_code,candidates,adopted,rule_text', requirement_version_id: 'eq.' + versionId, order: 'field_code.asc' } }),
    readBaseDate: async (token) => (await one('system_settings', token, { select: 'base_date', id: 'eq.1' }))?.base_date ?? null,
    // REQ-11：存版本只有後端能呼叫，資料庫函式一次寫完版本、衝突、案件狀態與修改紀錄
    saveVersion: (body) => rest('rpc/save_requirement_version', { service: true, body }),
    // AI 快取（TECH-03、NFR-01）：公司放進條件，兩家不共用（PERM-02）
    aiCache(clientCode) {
      const mine = { client_code: 'eq.' + clientCode }
      return {
        get: async (k) => (await one('ai_cache', null, { select: 'output', ...mine, task: 'eq.' + k.task, model: 'eq.' + k.model, input_sha256: 'eq.' + k.input_sha256 }, true))?.output ?? null,
        put: (k, output) => rest('ai_cache', { service: true, params: { on_conflict: 'client_code,task,model,input_sha256' }, body: { ...k, client_code: clientCode, output }, prefer: 'resolution=ignore-duplicates,return=minimal', empty: true }),
      }
    },
  }
}
