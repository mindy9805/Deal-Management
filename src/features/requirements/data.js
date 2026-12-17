// W04 讀資料與呼叫後端（步驟 3 里程碑 3-d，T-8）。規則：REQ-11、REQ-12、FLOW-03、PERM-02、PERM-03、CORE-03、TECH-02
// 連線（client）由頁面傳進來，這個檔案自己不 import supabase.js，所以能用 node --test 測。
// 前端只讀存好的結果、只呼叫後端函式與資料庫函式，不自己換算、不直接寫需求單的資料表（TECH-02、CORE-03）。
// 讀資料靠資料庫的列級權限：只讀得到自己公司的資料（PERM-02）；誰能改、能確認由後端與資料庫再擋一次（PERM-03）。
import { buildW04View } from './view-core.js'

const READ_FAILED = '讀取失敗，請重新整理後再試'
const NOT_FOUND = '找不到這個案件，或你沒有權限看它' // 別家公司的和不存在的，說法一樣（PERM-02）

// 讀一個案件的需求單畫面資料，整理成 W04 要的 view。versionNo 空的就是最新版
export async function loadW04({ client, caseNo, versionNo = null, whoPersonId, role }) {
  const found = await client
    .from('cases')
    .select('id,case_no,customer_name,owner_person_id,stage,status,industry_config_id')
    .eq('case_no', caseNo)
    .maybeSingle()
  if (found.error) return { ok: false, error: READ_FAILED }
  if (!found.data) return { ok: false, error: NOT_FOUND }
  const caseRow = found.data

  const [people, versions, materials, audit, ready] = await Promise.all([
    client.from('people').select('id,name,system_role'),
    client
      .from('requirement_versions')
      .select('id,version_no,status,industry_config_id,field_values,lead_status,missing,blockers,created_by_person_id,confirmed_by_person_id,confirmed_at,created_at')
      .eq('case_id', caseRow.id)
      .order('version_no', { ascending: false }),
    client.from('materials').select('id').eq('case_id', caseRow.id).eq('status', 'done'),
    client
      .from('audit_logs')
      .select('id,entity,action,from_value,to_value,detail,acting_person_id,login_email,at')
      .eq('case_id', caseRow.id)
      .order('at', { ascending: false })
      .limit(30),
    client.rpc('calc_ready', { p_case_id: caseRow.id }), // 能不能試算只問資料庫，畫面不自己判斷（INV-3）
  ])
  if ([people, versions, materials, audit, ready].some((r) => r.error)) return { ok: false, error: READ_FAILED }

  const list = versions.data ?? []
  const selected = list.find((v) => v.version_no === versionNo) ?? list[0] ?? null
  let config = null
  let conflicts = []
  if (selected) {
    // 設定檔：名稱、版號、需求欄位、衍生計算（只用名稱）；用這一版產生時的設定檔版本（NFR-01）
    const configId = selected.industry_config_id ?? caseRow.industry_config_id
    const [cfg, conf] = await Promise.all([
      configId
        ? client.from('industry_configs').select('id,config_name,version_no,fields:content->fields,derived:content->derived').eq('id', configId).maybeSingle()
        : { data: null, error: null },
      client.from('conflicts').select('id,field_code,candidates,adopted,rule_text').eq('requirement_version_id', selected.id),
    ])
    if (cfg.error || conf.error) return { ok: false, error: READ_FAILED }
    config = cfg.data
    conflicts = conf.data ?? []
  }

  return {
    ok: true,
    view: buildW04View({
      caseRow, people: people.data ?? [], versions: list, versionNo, config, conflicts, materials: materials.data ?? [], audit: audit.data ?? [], ready: ready.data, whoPersonId, role,
    }),
  }
}

// 呼叫後端函式 requirement（build 重新整理、save 儲存修改）。後端回的白話原因原樣給畫面
async function invokeRequirement(client, body) {
  const { data, error } = await client.functions.invoke('requirement', { body })
  if (!error) return data?.ok === false ? { ok: false, error: data.error ?? '需求單處理失敗', failed: data.failed ?? null } : { ok: true, data }
  let payload = null
  try {
    payload = await error.context.json()
  } catch {
    payload = null
  }
  return { ok: false, error: payload?.error ?? '需求單服務暫時無法使用，請稍後再試', failed: payload?.failed ?? null }
}

// 業務改了幾個欄位：送業務打的原字，換算與判定由後端做（CORE-03）；versionNo 是畫面上看到的版本，過期會被擋下（R-9）
export function saveChanges({ client, caseNo, versionNo, changes }) {
  if (!Array.isArray(changes) || changes.length === 0) return Promise.resolve({ ok: false, error: '沒有修改的內容' })
  return invokeRequirement(client, { action: 'save', case_no: caseNo, version_no: versionNo, changes })
}

// 重新整理需求單：重讀素材、AI 抄句子、程式換算與選值（REQ-01～REQ-14）；一份素材 AI 失敗就整案不產生新版本（AC-11）
export function refreshRequirement({ client, caseNo }) {
  return invokeRequirement(client, { action: 'build', case_no: caseNo })
}

// 資料庫函式的錯誤：有中文說明的原樣用；沒有的不把英文或資料庫細節丟給使用者
const hasChinese = (text) => /[一-鿿]/.test(text ?? '')
export function confirmErrorText(error) {
  if (error?.code === '40001') return '需求單已有新版本，請重新整理後再確認'
  if (error?.code === '42501') return hasChinese(error.message) ? error.message : '只有這個案件的負責業務可以確認需求單'
  return '確認失敗，請稍後再試'
}

// 確認需求單（REQ-11）：誰能確認、是不是最新版，資料庫的函式 confirm_requirement 檢查（PERM-03、R-9）
export async function confirmVersion({ client, versionId }) {
  const { data, error } = await client.rpc('confirm_requirement', { p_version_id: versionId })
  if (error) return { ok: false, error: confirmErrorText(error) }
  return { ok: true, result: data }
}
