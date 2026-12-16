// 後端函式 config-import：W10 匯入產業設定檔與試用客戶設定（1-d，T-9）
// 規則：CORE-01、CORE-02、CORE-07、CALC-04、PERM-02、PERM-04、TECH-02、TECH-03；設計 R-10、R-11、INV-10
//
// 呼叫方式（前端 supabase.functions.invoke）：POST，內容是 xlsx 檔本身；
//   x-import-kind：config（產業設定檔）或 roster（試用客戶設定）；x-file-name：檔名（encodeURIComponent）
// 身分：用呼叫者的登入權杖問資料庫「目前是誰」（whoami），只有業務主管能匯入（PERM-04）。
//   讀資料、寫人員名單都用呼叫者的權杖，列級權限與總經理列觸發器照樣生效（設計「後端函式怎麼遵守列級權限」）。
//   產業設定檔版本前端不能寫（1-a），所以存檔用管理金鑰呼叫 save_industry_config；
//   那個函式只收匯入人的代碼，裡面再確認一次是不是業務主管，公司也從匯入人來（PERM-02）。
// 讀 xlsx：SheetJS 0.20.3，從官方網站載入，版本寫死，不在 package.json（設計 Q-022-3）。
// 不計算金額（CORE-03）；算例驗算在步驟 5 接上（CALC-05）。資料庫用 fetch 呼叫，不另加套件。
import * as XLSX from 'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs'
import { configNameOf, parseConfigBook } from './config-book.js'
import { diffParams } from './params.js'
import { parseRoster } from './roster.js'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const MAX_BYTES = 1024 * 1024 // 設定檔都在 20KB 以下；超過 1MB 不讀（TECH-03 每次 2 秒 CPU，壓縮檔解開會變大）

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-import-kind, x-file-name',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

// 呼叫資料庫（PostgREST）。token：呼叫者的權杖；service：改用管理金鑰
type RestOptions = { token?: string; service?: boolean; method?: string; body?: unknown; prefer?: string }
async function rest(path: string, { token, service = false, method = 'GET', body, prefer }: RestOptions) {
  const key = service ? SERVICE_KEY : ANON_KEY
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json' }
  // 呼叫者的權杖一定帶；管理金鑰是舊式（JWT）才放 Authorization，新式（sb_secret_…）只放 apikey
  if (!service) headers.Authorization = `Bearer ${token}`
  else if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`
  if (prefer) headers.Prefer = prefer
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = { message: text }
  }
  return res.ok ? { data, error: null } : { data: null, error: data ?? { message: res.statusText } }
}

const enc = encodeURIComponent

// 資料庫的錯誤 → 白話（觸發器與函式本身的訊息已經是中文，照原文）
function dbMessage(error: { code?: string; message?: string } | null) {
  const msg = error?.message ?? ''
  if (/[一-鿿]/.test(msg)) return msg
  if (error?.code === '42501') return '檔案裡有信箱已經是別家公司的人員，或沒有權限修改這些人（PERM-02、PERM-04）'
  if (error?.code === '23505') return '檔案裡有信箱和系統裡的其他人重複（信箱就是登入帳號）'
  console.error('config-import db error', error) // 細節只留在後端紀錄，不給畫面看
  return '存檔失敗，請稍後再試；一直失敗請告訴組內'
}

// 存檔失敗的 HTTP 狀態：沒權限 403、版本衝突 409、資料不對 400、其他 500
function saveStatus(code?: string) {
  if (code === '42501') return 403
  if (code === '40001') return 409
  if (code === '22023') return 400
  return 500
}

// SheetJS 讀出的分頁 → { 分頁: [{ row: 檔案列號, values: [A 欄, B 欄, …] }] }，列號照 Excel
// deno-lint-ignore no-explicit-any
function toBook(wb: any) {
  const book: Record<string, { row: number; values: unknown[] }[]> = {}
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name]
    if (!ws || !ws['!ref']) {
      book[name] = []
      continue
    }
    const range = XLSX.utils.decode_range(ws['!ref'])
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, blankrows: true, raw: true }) as unknown[][]
    const pad = Array(range.s.c).fill(null)
    book[name] = rows.map((values, i) => ({ row: range.s.r + 1 + i, values: [...pad, ...values] }))
  }
  return book
}

async function sha256(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

type Who = { person: { id: string }; client: { code: string }; role: string }

// 產業設定檔（R-10）：檢查 → 比對試算參數 → 存成新版本（狀態由資料庫決定）
async function importConfig(token: string, who: Who, fileName: string, bytes: Uint8Array, book: ReturnType<typeof toBook>) {
  const configName = configNameOf(fileName) // CORE-01：設定名稱＝檔名去掉 .xlsx
  const code = who.client.code
  const checked = parseConfigBook(book)

  // 目前的生效版（同公司、同一份設定；列級權限只回自己公司）
  const act = await rest(`industry_configs?select=id,content&client_code=eq.${enc(code)}&config_name=eq.${enc(configName)}&status=eq.active`, { token })
  if (act.error) return reply(500, { error: dbMessage(act.error) })
  const active = act.data[0] ?? null
  const changes = checked.ok ? diffParams(active ? (active.content?.params ?? []) : null, checked.content.params) : []

  const structureOk = !checked.errors.some((e: { step: string }) => e.step === 'structure')
  const formulaOk = !checked.errors.some((e: { step: string }) => e.step === 'formula')
  const checkResult = {
    steps: [
      { key: 'structure', label: '結構檢查（分頁、欄位、代碼、值）', ok: structureOk },
      { key: 'formula', label: '公式語法檢查（只認試算說明 §4）', ok: formulaOk },
      { key: 'cases', label: '算例驗算', ok: null, note: '步驟 5 接上（CALC-05）' },
      {
        key: 'params',
        label: '試算參數變動',
        ok: null,
        note: !checked.ok ? '檢查沒過，沒有比對' : !active ? '第一次匯入，沒有可比對的生效版' : changes.length ? `${changes.length} 個參數有變動，要總經理覆核` : '沒有變動',
      },
    ],
    errors: checked.errors,
  }

  const saved = await rest('rpc/save_industry_config', {
    service: true,
    method: 'POST',
    body: {
      p_person_id: who.person.id,
      p_config_name: configName,
      p_file_name: fileName,
      p_file_sha256: await sha256(bytes),
      p_content: checked.content,
      p_check_result: checkResult,
      p_param_changes: changes,
      p_base_active_id: active?.id ?? null,
    },
  })
  if (saved.error) return reply(saveStatus(saved.error.code), { error: dbMessage(saved.error) })

  // 這家用哪一份設定（clients.config_file，CORE-01）；檔名不同時提醒，匯入照樣存
  const client = await rest(`clients?select=config_file&code=eq.${enc(code)}`, { token })
  // 「產業設定檔」欄的值可能帶 .xlsx，回傳前統一成設定名稱（CORE-01）
  const usedName = client.data?.[0]?.config_file ? configNameOf(client.data[0].config_file) : null
  return reply(200, {
    kind: 'config',
    ...saved.data,
    config_name: configName,
    used_config_name: usedName,
    errors: checked.errors,
    param_changes: changes,
    check_result: checkResult,
  })
}

// 試用客戶設定的「人員」分頁（R-11）：檢查 → 一次寫入（有錯就整份不寫）
async function importRoster(token: string, who: Who, book: ReturnType<typeof toBook>) {
  const code = who.client.code
  const list = await rest(`people?select=id,email,system_role,active&client_code=eq.${enc(code)}`, { token })
  if (list.error) return reply(500, { error: dbMessage(list.error) })
  const self = list.data.find((p: { id: string }) => p.id === who.person.id)
  const r = parseRoster(book, { clientCode: code, existing: list.data, selfEmail: self?.email ?? null })
  const summary = { kind: 'roster', errors: r.errors, skipped: r.skipped, still_inactive: r.stillInactive, other_company_rows: r.otherCompanyRows }
  if (!r.ok) return reply(200, { ...summary, ok: false, inserted: 0, updated: 0 })
  if (!r.upserts.length) return reply(200, { ...summary, ok: true, inserted: 0, updated: 0 })

  const known = new Set(list.data.map((p: { email: string }) => p.email))
  const rows = r.upserts.map((u) => ({ client_code: code, name: u.name, title: u.title || null, email: u.email, system_role: u.system_role }))
  // 一次寫入：信箱已有就更新、沒有就新增；任何一列被擋，整批都不寫（一個資料庫指令）
  const up = await rest('people?on_conflict=email', { token, method: 'POST', body: rows, prefer: 'resolution=merge-duplicates,return=minimal' })
  if (up.error) return reply(200, { ...summary, ok: false, inserted: 0, updated: 0, errors: [{ sheet: '人員', row: null, field: '寫入', reason: dbMessage(up.error), suggestion: '整份都沒有寫入。確認檔案裡的信箱都是本公司的人、沒有和其他人重複，改好後重新匯入' }] })
  const inserted = r.upserts.filter((u) => !known.has(u.email)).length
  return reply(200, { ...summary, ok: true, inserted, updated: r.upserts.length - inserted })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return reply(405, { error: '只接受上傳檔案（POST）' })

  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!token) return reply(401, { error: '請先登入' })

  // 目前是誰（展示帳號＝頁首切換的身分，DEMO-02）；只有業務主管能匯入（PERM-04、R-9）
  const who = await rest('rpc/whoami', { token, method: 'POST', body: {} })
  if (who.error || !who.data?.person || !who.data?.client) return reply(403, { error: '沒有登入身分，請先登入或在頁首選身分' })
  if (who.data.role !== 'manager') return reply(403, { error: '只有業務主管能匯入（PERM-04）' })

  const kind = req.headers.get('x-import-kind')
  let fileName = ''
  try {
    fileName = decodeURIComponent(req.headers.get('x-file-name') ?? '').split(/[\\/]/).pop() ?? ''
  } catch {
    return reply(400, { error: '檔名讀不了，請改用一般的檔名' })
  }
  if (!/\.xlsx$/i.test(fileName)) return reply(400, { error: '請上傳 Excel 的 .xlsx 檔' })

  const bytes = new Uint8Array(await req.arrayBuffer())
  if (!bytes.length) return reply(400, { error: '檔案是空的' })
  if (bytes.length > MAX_BYTES) return reply(413, { error: '檔案太大（上限 5MB），請確認選對檔案' })

  let book
  try {
    book = toBook(XLSX.read(bytes, { type: 'array', cellFormula: false, cellHTML: false, cellText: false }))
  } catch {
    return reply(400, { error: '讀不了這個檔案，請確認是 Excel 的 .xlsx 檔' })
  }

  if (kind === 'config') return importConfig(token, who.data, fileName, bytes, book)
  if (kind === 'roster') return importRoster(token, who.data, book)
  return reply(400, { error: '不知道要匯入哪一種檔案（x-import-kind 要是 config 或 roster）' })
})
