// 後端函式 requirement 的流程（REQ-01～REQ-14、LEAD-01、LEAD-02、FLOW-03、PERM-02、PERM-03、CORE-03、NFR-01；設計 R-9）。
// 兩個動作：
//   build：讀素材 → AI 只抄句子 → 規則換算、選值、判定 → 存新版本（W04「重新整理需求單」、步驟 2 歸戶後、步驟 9 回信後）
//   save ：業務在 W04 改了幾個欄位 → 程式換算 → 重新判定 → 存新版本（不再問 AI）
// 權限：只有這個案件的負責業務能呼叫（W04 業務可操作，業務主管和總經理唯讀）。資料庫函式還會再檢查一次（PERM-03）。
// 版本、衝突、案件狀態、修改紀錄由資料庫函式一次寫完；同樣的素材、設定與手動值不產生新版本（NFR-01、INV-6）。
import { createAi } from '../_shared/ai/index.js'
import { shouldUpgrade } from '../calc/config-failure.js'
import { RequirementDataError, SYSTEM } from './data.js'
import { buildCase } from './extract.js'
import { buildSchema } from './rules/config.js'
import { judge } from './rules/lead.js'
import { applyChanges, carryConflicts, conflictRows, keepManual, manualOf } from './rules/manual.js'

const ACTIONS = new Set(['build', 'save'])
const response = (status, body) => ({ status, body })
const problem = (status, error, extra = {}) => response(status, { ok: false, error, ...extra })
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// 權杖的 sub（登入帳號）：whoami 用這個權杖成功，代表權杖已經由 Supabase 驗過；只拿來記修改紀錄（DEMO-02）
function loginUserId(token) {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    return typeof payload.sub === 'string' ? payload.sub : null
  } catch {
    return null
  }
}

const stable = (v) => (Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v)
async function sha256(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// 輸入指紋：素材（編號、類型、日期、內文）、設定檔版本、業務手動填的值。和素材送進來的順序無關（NFR-01）。
// 故意不含提示詞版本與模型：換了提示詞不會讓已確認的需求單被鎖回去；要換內容靠新素材或手動修改
export function inputHash({ materials, config, manual }) {
  const body = {
    materials: [...materials].sort((a, b) => cmp(a.id, b.id)).map((m) => ({ id: m.id, kind: m.kind, date: m.material_date, content: m.content, ...(m.suspicious === true ? { suspicious: true } : {}) })), // 只有可疑時才放：舊素材的指紋不變，已確認的需求單不會被鎖回去；素材後來被標可疑則指紋不同，要重新確認（SEC-02、R-9）
    config: config.id,
    manual: Object.fromEntries(Object.entries(manual).map(([k, f]) => [k, { value: f.value, raw: f.raw, approx: f.approx }])),
  }
  return sha256(JSON.stringify(stable(body)))
}

const payloadOf = (config, req, conflicts) => ({
  industry_config_id: config.id,
  field_values: req.fields,
  lead_status: req.verdict === 'lead' ? 'lead' : 'missing',
  missing: req.missing,
  blockers: req.blockers,
  conflicts,
})

function aiFailure(failed, caseNo) {
  // 事後查原因用：只寫案件、素材編號、種類與代碼，不寫檔名、內文或對方的原文（TECH-03）
  console.error('requirement AI 失敗', JSON.stringify({ case_no: caseNo, failed: failed.map(({ material_id, kind, status, limit, message }) => ({ material_id, kind, status, limit, message })) }))
  const names = failed.map((f) => `「${f.file_name}」`).join('、')
  const hint = failed.some((f) => f.kind === 'busy')
    ? 'AI 現在太忙或額度用完，請稍後再按「重新整理需求單」'
    : failed.some((f) => f.kind === 'config')
      ? 'AI 的金鑰或設定有問題，請通知管理者'
      : '請稍後再按「重新整理需求單」'
  return problem(502, `${names}整理失敗（${failed[0].message}），沒有產生新版本。${hint}`, { failed })
}

function dataFailure(error) {
  if (error instanceof RequirementDataError) {
    if (error.status === 401) return problem(401, '登入已失效，請重新登入')
    if (error.code === '42501') return problem(403, '目前身分沒有權限操作這個案件')
    if (error.code === '40001') return problem(409, '需求單已有新版本，請重新整理後再試')
    if (error.code === '22023') return problem(400, '需求單資料有誤，請重新整理後再試')
  }
  console.error('requirement 寫入或讀取失敗', error)
  return problem(500, '需求單處理失敗，請稍後再試')
}

async function build({ db, provider, fallback, sleep }, token, { who, caseRow }) {
  const [materials, latest] = await Promise.all([db.readMaterials(token, caseRow), db.readLatest(token, caseRow)])
  if (materials.length === 0) return problem(409, '這個案件還沒有素材可以整理，請先到 W02 上傳素材')
  let config = await db.readConfig(token, caseRow, latest)
  if (!config?.content) return problem(409, '找不到這家公司生效的設定檔，請總經理到 W10 確認')
  // CALC-09：上一次試算因設定檔錯誤失敗、而且已匯入生效的新版 → 這次改用新版（算成功過的不換，NFR-01）
  const calc = await db.readLatestCalc(token, caseRow)
  if (calc?.status === 'failed') {
    const active = await db.readActiveConfig(token, caseRow, config.config_name)
    if (active?.content && shouldUpgrade({ calc, boundId: config.id, activeId: active.id })) config = active
  }

  const ai = createAi({ cache: db.aiCache(caseRow.client_code), provider, fallback, sleep, retryWaits: [2000, 4000] })
  // suspicious 只給規則程式標記出處（SEC-02）；不交給 AI，AI 的問題與快取不變（SEC-01、NFR-01）
  const sources = materials.map((m) => ({ id: m.id, kind: m.kind, file_name: m.file_name, date: m.material_date, content: m.content, suspicious: m.suspicious === true }))
  const extracted = await buildCase({ ai, clientCode: caseRow.client_code, content: config.content, materials: sources })
  // AC-11：少了一份素材的需求單看起來會像完整的，比沒有更危險，所以整案不產生新版本
  if (!extracted.ok) return aiFailure(extracted.failed, caseRow.case_no)

  // Q-071-3 選 A：業務手動填的值留著，新素材的不同說法列進衝突、標待確認
  const manual = manualOf(latest?.field_values)
  const req = keepManual(buildSchema(config.content), extracted.requirement, manual)
  const saved = await db.saveVersion({
    p_case_id: caseRow.id,
    p_requirement: payloadOf(config, req, conflictRows(req.conflicts)),
    p_input_hash: await inputHash({ materials, config, manual }),
    // 系統整理（收回信）等 AI 的時候業務可能存了新版：版本不同就不蓋掉，下次收信再整理（REQ-11）
    p_expected_version_no: token === SYSTEM ? (latest?.version_no ?? 0) : null,
    p_actor: who.person.id,
    p_login: null,
    p_changes: null,
  })
  return response(200, { ok: true, ...saved, lead_status: req.verdict === 'lead' ? 'lead' : 'missing', rejected: extracted.rejected.length })
}

async function save({ db }, token, { who, caseRow }, args) {
  if (!Number.isInteger(args.version_no)) return problem(400, '請帶上畫面上看到的版本編號')
  const changes = args.changes
  if (!Array.isArray(changes) || changes.some((c) => typeof c?.field_code !== 'string' || typeof c?.value_text !== 'string')) return problem(400, '請提供要修改的欄位與值')
  const latest = await db.readLatest(token, caseRow)
  if (!latest) return problem(409, '素材還沒整理，沒有需求單可以修改')
  // R-9：業務看到的不是最新版，請先重新整理
  if (latest.version_no !== args.version_no) return problem(409, '需求單已有新版本，請重新整理後再修改')
  const config = await db.readConfig(token, caseRow, latest)
  if (!config?.content) return problem(409, '找不到這家公司生效的設定檔，請總經理到 W10 確認')
  const baseDate = await db.readBaseDate(token)
  if (!baseDate) return problem(409, '系統設定的基準日是空的，請總經理到 W10 確認')

  const schema = buildSchema(config.content)
  // CORE-03：業務輸入也由程式換算（數字、日期、選項），看不懂就退回、說是哪一欄，不猜
  const r = applyChanges(schema, latest.field_values, changes, { baseDate })
  if (!r.ok) return problem(400, r.errors.map((e) => e.error).join('；'), { errors: r.errors })
  if (r.applied.length === 0) return response(200, { ok: true, created: false, version_id: latest.id, version_no: latest.version_no, status: latest.status, lead_status: latest.lead_status })

  const [materials, previous] = await Promise.all([db.readMaterials(token, caseRow), db.readConflicts(token, latest.id)])
  const req = { fields: r.fields, ...judge(schema, r.fields) }
  const saved = await db.saveVersion({
    p_case_id: caseRow.id,
    p_requirement: payloadOf(config, req, carryConflicts(previous, r.applied, r.fields)),
    // 收下但還沒整理進需求單的回信不算在這一版的素材裡，之後整理才會產生新版（EXT-01、NFR-01）
    p_input_hash: await inputHash({ materials: materials.filter((m) => !m.inbound_mails?.some((r) => r.status === 'saved')), config, manual: manualOf(r.fields) }),
    p_expected_version_no: args.version_no,
    p_actor: who.person.id,
    p_login: { user_id: loginUserId(token), email: who.login_email ?? null },
    p_changes: r.applied,
  })
  return response(200, { ok: true, ...saved, lead_status: req.verdict === 'lead' ? 'lead' : 'missing' })
}

// deps：{ db, provider, fallback? }（兩個都是 AI 的供應者，測試時換成假的；sleep 也只給測試換）
export async function handleRequirement(deps, token, args) {
  const { db } = deps
  if (!token) return problem(401, '請先登入')
  if (!ACTIONS.has(args?.action) || typeof args.case_no !== 'string' || !args.case_no.trim()) return problem(400, '請提供案件編號及支援的操作')
  try {
    const who = await db.whoami(token)
    if (!who?.person?.id || !who.client?.code) return problem(403, '請先登入或在頁首選身分')
    const caseRow = await db.readCase(token, args.case_no.trim(), who.client.code)
    // PERM-02：讀不到（別家公司的案件或不存在）一律說找不到
    if (!caseRow || caseRow.client_code !== who.client.code) return problem(404, '找不到這個案件')
    // PERM-03：只有這個案件的負責業務；待指派的案件沒有人能操作
    if (caseRow.owner_person_id !== who.person.id || !['sales', 'manager'].includes(who.role)) return problem(403, '只有這個案件的負責業務可以操作')
    const ctx = { who, caseRow }
    return args.action === 'build' ? await build(deps, token, ctx) : await save(deps, token, ctx, args)
  } catch (error) {
    return dataFailure(error)
  }
}

// 步驟 9 R-11b（EXT-01）：收回信後由後端整理，沒有登入者，排程與按按鈕的人也不一定是負責業務。
// 只給 reply-fetch 呼叫（前端的入口只收權杖字串，走不到這裡）。讀取用管理金鑰，每一次都帶案件的公司代碼（PERM-02）。
// 版本不記操作人、不帶手動修改；資料庫函式照樣處理版本、衝突與案件狀態（REQ-11）
export async function buildCaseAsSystem(deps, caseRow) {
  if (!caseRow?.id || !caseRow.client_code) return problem(400, '案件資料不完整')
  try {
    return await build(deps, SYSTEM, { who: { person: { id: null } }, caseRow })
  } catch (error) {
    return dataFailure(error)
  }
}
