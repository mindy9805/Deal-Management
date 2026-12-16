// 步驟 1 驗收（里程碑 1-v）：開發順序步驟 1「做完怎麼檢查」四條，走真的登入、真的匯入函式、真的資料庫 API。
// 規則：CORE-01、CORE-02、CALC-04、PERM-02、PERM-04、DEMO-02；設計 AC-1b、AC-3、AC-4、AC-10、AC-11
//
// 只在本機跑，會寫入本機資料庫，所以不跟著 node --test 一起跑。步驟：
//   1. supabase db reset            （回到 seed.sql 的虛構公司 T1～T3）
//   2. supabase functions serve     （另開一個終端機，開著不關）
//   3. node --test tests/acceptance/step1.js
//   4. supabase db reset            （清掉測試留下的資料）
// 要有 _private/設定檔/（只在組員電腦）。正式網站的驗收由人操作，不用這個檔案。
import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CLIENT_TABLES, sweep } from './rls-sweep.js'
import { CONFIG_DIR, TARGET, badFormulaFile, changedParamFile } from './step1-files.js'

// 本機 Supabase 的網址與金鑰（每台電腦都一樣的示範值，只能連本機）
const local = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString())
const { API_URL: URL_, PUBLISHABLE_KEY: KEY, SECRET_KEY: ADMIN } = local

const CODES = ['T1', 'T2', 'T3']
// 客服委外用 REQ-13 版（上傳用的檔名和原檔一樣）
const CONFIGS = { T1: '上傳用/產業設定_客服委外.xlsx', T2: TARGET, T3: '產業設定_裝潢.xlsx' }

async function http(path, { key = KEY, token, method = 'POST', body, headers = {} } = {}) {
  const raw = body instanceof Uint8Array
  const res = await fetch(`${URL_}${path}`, {
    method,
    headers: { apikey: key, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(raw ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  })
  return { status: res.status, data: await res.json().catch(() => null) }
}
const get = (token, path) => http(`/rest/v1/${path}`, { token, method: 'GET' })
const rpc = (token, name, body = {}) => http(`/rest/v1/rpc/${name}`, { token, body })

// 一次性登入連結：後台產生連結 → 照點連結的方式換成登入權杖
async function login(email) {
  const link = await http('/auth/v1/admin/generate_link', { key: ADMIN, body: { type: 'magiclink', email } })
  // 第一次登入的信箱，連結類型是 signup，之後是 magiclink，照後台回的用
  const session = await http('/auth/v1/verify', { body: { type: link.data?.verification_type, token_hash: link.data?.hashed_token } })
  assert.ok(session.data?.access_token, `本機登入失敗：${email}`)
  return session.data.access_token
}

async function upload(token, path, bytes = readFileSync(join(CONFIG_DIR, path))) {
  const name = encodeURIComponent(path.split('/').pop())
  return http('/functions/v1/config-import', { token, body: new Uint8Array(bytes), headers: { 'x-import-kind': 'config', 'x-file-name': name, 'Content-Type': 'application/octet-stream' } })
}
const versions = async (token, code) => (await get(token, `industry_configs?select=id,version_no,status,content,param_changes&client_code=eq.${code}&order=version_no`)).data
const statuses = async (token, code) => (await versions(token, code)).map((v) => v.status)
const paramOf = (version, code) => version.content.params.find((p) => p.code === code).value

const token = {}
before(async () => {
  assert.match(URL_, /^http:\/\/(127\.0\.0\.1|localhost):/, '只能對本機跑')
  for (const f of Object.values(CONFIGS)) assert.ok(existsSync(join(CONFIG_DIR, f)), `缺 _private/設定檔/${f}`)
  const fn = await fetch(`${URL_}/functions/v1/config-import`, { method: 'OPTIONS' }).catch(() => null)
  assert.equal(fn?.status, 200, '匯入函式沒有開：另開一個終端機執行 supabase functions serve')
  const used = await http('/rest/v1/industry_configs?select=id', { key: ADMIN, method: 'GET' })
  assert.deepEqual(used.data, [], '本機資料庫不是乾淨的：先執行 supabase db reset')
  for (const c of ['t1', 't2', 't3']) for (const r of ['sales', 'manager', 'gm']) token[`${c}-${r}`] = await login(`${c}-${r}@example.test`)
  token.demo = await login('demo@example.test')
  token.outsider = await login('outsider@example.test')
})

// ── 第 1 條：三份產業設定檔匯入通過；不支援的函數被擋並指出列號（CALC-04、CORE-01）──

test('第 1 條：三份產業設定檔由業務主管匯入，都直接生效、0 個錯誤（AC-10）', async () => {
  for (const code of CODES) {
    const r = await upload(token[`${code.toLowerCase()}-manager`], CONFIGS[code])
    assert.equal(r.status, 200, `${code}：${r.data?.error}`)
    assert.deepEqual([r.data.status, r.data.version_no, r.data.errors], ['active', 1, []], code)
  }
})

test('第 1 條：公式改用 max( → 被擋下，指出分頁、列號、原因；生效的還是舊版（AC-10、INV-10）', async () => {
  const bad = badFormulaFile()
  const r = await upload(token['t2-manager'], TARGET, bad.bytes)
  assert.equal(r.data.status, 'failed')
  assert.equal(r.data.errors.length, 1)
  assert.deepEqual([r.data.errors[0].sheet, r.data.errors[0].row], ['計價項目', bad.row])
  assert.match(r.data.errors[0].reason, /不支援的函數「max」/)
  assert.deepEqual(await statuses(token['t2-manager'], 'T2'), ['active', 'failed'])
})

// ── 第 2 條：試算參數變動要總經理覆核才生效（PERM-04）──

test('第 2 條：改一個試算參數 → 待覆核，生效的還是舊值；業務主管和別家總經理不能覆核（AC-11）', async () => {
  const changed = changedParamFile()
  const r = await upload(token['t2-manager'], TARGET, changed.bytes)
  assert.equal(r.data.status, 'pending_review')
  assert.deepEqual(r.data.param_changes.map((c) => [c.code, c.old, c.new]), [[changed.code, changed.from, changed.to]])

  const list = await versions(token['t2-manager'], 'T2')
  assert.deepEqual(list.map((v) => v.status), ['active', 'failed', 'pending_review'])
  assert.equal(paramOf(list[0], changed.code), changed.from)

  for (const who of ['t2-manager', 't2-sales', 't1-gm', 'outsider']) {
    const review = await rpc(token[who], 'review_industry_config', { p_id: list[2].id, p_approve: true })
    assert.notEqual(review.status, 200, `${who} 不應該能覆核`)
  }
  assert.deepEqual(await statuses(token['t2-manager'], 'T2'), ['active', 'failed', 'pending_review'])
})

test('第 2 條：總經理覆核通過 → 新值生效，舊版已被取代（AC-11）', async () => {
  const changed = changedParamFile()
  const pending = (await versions(token['t2-gm'], 'T2')).find((v) => v.status === 'pending_review')
  const r = await rpc(token['t2-gm'], 'review_industry_config', { p_id: pending.id, p_approve: true, p_note: '驗收' })
  assert.equal(r.status, 200, r.data?.message)
  const list = await versions(token['t2-gm'], 'T2')
  assert.deepEqual(list.map((v) => v.status), ['superseded', 'failed', 'active'])
  assert.equal(paramOf(list[2], changed.code), changed.to)
})

test('第 2 條：再匯入原檔、總經理覆核 → 回到原本的數值（正式網站驗收後照這樣還原）', async () => {
  const changed = changedParamFile()
  const r = await upload(token['t2-manager'], TARGET)
  assert.equal(r.data.status, 'pending_review')
  const review = await rpc(token['t2-gm'], 'review_industry_config', { p_id: r.data.id, p_approve: true, p_note: '還原' })
  assert.equal(review.status, 200, review.data?.message)
  const active = (await versions(token['t2-gm'], 'T2')).filter((v) => v.status === 'active')
  assert.equal(active.length, 1)
  assert.equal(paramOf(active[0], changed.code), changed.from)
})

test('匯入只有業務主管能做：業務、總經理、名單外、沒登入都被擋（PERM-04）', async () => {
  for (const who of ['t1-sales', 't1-gm', 'outsider', undefined]) {
    const r = await upload(token[who], CONFIGS.T1)
    assert.ok([401, 403].includes(r.status), `${who ?? '沒登入'}：${r.status}`)
  }
  assert.deepEqual(await statuses(token['t1-manager'], 'T1'), ['active'])
})

// ── 第 3 條：名單外的信箱登不進來（CORE-02）──

test('第 3 條：名單外的信箱比對不到；就算繞過登入頁拿到權杖，每張表都讀不到（AC-1、AC-1b）', async () => {
  assert.equal((await rpc(undefined, 'can_sign_in', { p_email: 'outsider@example.test' })).data, false)
  assert.equal((await rpc(undefined, 'can_sign_in', { p_email: ' T1-Sales@example.test ' })).data, true)
  assert.equal((await rpc(token.outsider, 'whoami')).data.kind, 'none')
  for (const table of [...CLIENT_TABLES, 'system_settings', 'holidays']) {
    assert.deepEqual((await get(token.outsider, `${table}?select=*`)).data, [], `名單外讀得到 ${table}`)
    assert.notEqual((await get(undefined, `${table}?select=*`)).status, 200, `沒登入讀得到 ${table}`)
  }
})

// ── 第 4 條：只看得到自己公司；直接查也拿不到別家；展示帳號切到哪家就只看得到哪家（PERM-02、DEMO-02）──

test('第 4 條：每家每種角色直接向資料庫查別家 → 0 筆，也改不到別家（AC-3）', async () => {
  // 三家各放一件案件、一個別名，讓「看不到別家」不是因為沒有資料
  for (const table of ['cases', 'company_aliases']) {
    const rows = CODES.map((c) => table === 'cases' ? { client_code: c, case_no: `${c}-ACC-1`, customer_name: '驗收客戶' } : { client_code: c, canonical_name: '驗收客戶', alias: '驗收' })
    assert.equal((await http(`/rest/v1/${table}`, { key: ADMIN, body: rows })).status, 201)
  }
  for (const code of CODES) for (const role of ['sales', 'manager', 'gm']) {
    const who = token[`${code.toLowerCase()}-${role}`]
    const other = CODES.find((c) => c !== code)
    for (const table of ['people', 'cases', 'company_aliases', 'industry_configs', 'client_settings', 'approval_thresholds']) {
      const all = (await get(who, `${table}?select=client_code`)).data
      assert.ok(all.length > 0 && all.every((r) => r.client_code === code), `${code} ${role}：${table}`)
      assert.deepEqual((await get(who, `${table}?select=client_code&client_code=eq.${other}`)).data, [], `${code} ${role} 查 ${other} 的 ${table}`)
    }
    for (const [table, body] of [['people', { title: '被改' }], ['client_settings', { weekly_report_weekday: 1 }], ['approval_thresholds', { margin_min: 0 }]]) {
      const r = await http(`/rest/v1/${table}?client_code=eq.${other}`, { token: who, method: 'PATCH', body, headers: { Prefer: 'return=representation' } })
      assert.ok(r.status >= 400 || r.data.length === 0, `${code} ${role} 改到 ${other} 的 ${table}`)
    }
  }
})

test('第 4 條：展示帳號輪流切成每一個人，每張表都只看得到那一家；一般帳號不能切換（AC-4）', async () => {
  const r = await sweep({ url: URL_, key: KEY, token: token.demo, tables: CLIENT_TABLES })
  assert.deepEqual(r.problems, [])
  assert.deepEqual([r.identities, r.companies], [9, 3])
  for (const table of ['clients', 'people', 'cases', 'company_aliases', 'industry_configs', 'client_settings', 'approval_thresholds', 'audit_logs']) {
    for (const code of CODES) assert.ok(r.ownRows[table][code] > 0, `${table} 沒有 ${code} 的資料，這一項等於沒檢查到`)
  }
  // 一般帳號不能切換身分，也拿不到切換清單（INV-3）
  const target = (await rpc(token.demo, 'list_switchable_people')).data[0].id
  for (const who of ['t1-sales', 't1-manager', 't1-gm', 'outsider']) {
    assert.notEqual((await rpc(token[who], 'switch_identity', { p_person_id: target })).status, 200, who)
    assert.notEqual((await rpc(token[who], 'list_switchable_people')).status, 200, who)
  }
})
