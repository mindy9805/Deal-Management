// 步驟 5 驗收（里程碑 5-d，T-14）：開發順序步驟 5「做完怎麼檢查」，走真的登入、真的 calc 函式、真的資料庫，
// 資料層用前端同一份 api.js 與 w06-view.js、w08-view.js（畫面只是把這些結果畫出來）。
// 規則：CALC-02、CALC-06、CALC-07、CALC-09、QUOTE-02、APV-01～APV-06、STG-01、CORE-02、PERM-02、PERM-03、AC-9、AC-10、AC-13、AC-15、AC-17～AC-19
//
// 只在本機跑，會在本機資料庫（虛構公司 T1）新增案件與報價，所以不跟著 node --test 一起跑。步驟：
//   1. supabase start               （本機資料庫要先開著；有 seed 的虛構公司 T1～T3、T1 有「示範設定一」）
//   2. supabase functions serve     （另開一個終端機，開著不關）
//   3. node --test tests/acceptance/step5.js
// 每次執行都用新的案件編號（E5-時間），不會撞到上次的資料；最後留下兩件送核中的展示案件，
// 讓你用網頁看 W08（見下面最後一個測試印出的說明）。
import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import { callCalc, decideQuote, loadW06, loadW08 } from '../../src/features/calc/api.js'
import { buildW08 } from '../../src/features/calc/w08-view.js'
import { decideRoute } from '../../src/lib/session-core.js'

const local = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString())
const { API_URL: URL_, PUBLISHABLE_KEY: KEY, SECRET_KEY: ADMIN } = local
const A = JSON.parse(readFileSync(new URL('../fixtures/calc/example-a.json', import.meta.url), 'utf8'))

const RUN = `E5-${Date.now()}`
const admin = async (path, { method = 'GET', body, prefer } = {}) => {
  const res = await fetch(`${URL_}/rest/v1/${path}`, {
    method,
    headers: { apikey: ADMIN, Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, data: text ? JSON.parse(text) : null }
}

// 一次性登入連結 → 真的登入（和瀏覽器點連結一樣），回傳登入後的 supabase 連線
async function signIn(email) {
  const link = await fetch(`${URL_}/auth/v1/admin/generate_link`, {
    method: 'POST', headers: { apikey: ADMIN, Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'magiclink', email }),
  }).then((r) => r.json())
  const client = createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
  const { data, error } = await client.auth.verifyOtp({ token_hash: link.hashed_token, type: link.verification_type })
  assert.ok(!error && data.session, `本機登入失敗：${email}`)
  return client
}

let sales, manager, gm, outsider, people, configId
const personId = (email) => people.find((p) => p.email === email).id

// 建一件已確認需求單的案件（和步驟 3 做完之後的狀態一樣），回傳案件編號
async function newCase(suffix, fieldValues = A.field_values) {
  const caseNo = `${RUN}-${suffix}`
  const c = await admin('cases', { method: 'POST', prefer: 'return=representation', body: { client_code: 'T1', case_no: caseNo, customer_name: '驗收範例公司', owner_person_id: personId('t1-new1@example.test'), industry_config_id: configId } })
  assert.equal(c.status, 201, JSON.stringify(c.data))
  const r = await admin('requirement_versions', {
    method: 'POST', prefer: 'return=representation',
    body: { client_code: 'T1', case_id: c.data[0].id, version_no: 1, status: 'confirmed', industry_config_id: configId, field_values: fieldValues, lead_status: 'lead' },
  })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  return { caseNo, caseId: c.data[0].id, requirementId: r.data[0].id }
}
const view = async (client, caseNo, who) => {
  const r = await loadW06({ client, caseNo, whoPersonId: personId(who) })
  assert.ok(r.ok, r.error)
  return r.view
}
const calc = async (client, body) => {
  const r = await callCalc(client, body)
  assert.ok(r.ok, r.error)
  return r.data
}
const submit = async (client, quoteId) => {
  const { error } = await client.rpc('submit_quote', { p_quote_id: quoteId })
  assert.equal(error, null, error?.message)
}
const queue = async (client, role, tab) => {
  const data = await loadW08({ client })
  assert.ok(data.ok, data.error)
  return buildW08({ role, tab, ...data })
}
const SALES = 't1-new1@example.test'

before(async () => {
  assert.match(URL_, /^http:\/\/(127\.0\.0\.1|localhost):/, '只能對本機跑')
  const fn = await fetch(`${URL_}/functions/v1/calc`, { method: 'OPTIONS' }).catch(() => null)
  assert.equal(fn?.status, 200, 'calc 函式沒有開：另開一個終端機執行 supabase functions serve')
  people = (await admin('people?select=id,email,system_role&client_code=eq.T1')).data
  const cfg = (await admin('industry_configs?select=id&client_code=eq.T1&config_name=eq.%E7%A4%BA%E7%AF%84%E8%A8%AD%E5%AE%9A%E4%B8%80&status=eq.active')).data
  assert.equal(cfg.length, 1, '本機資料庫要有 T1 的「示範設定一」（seed）')
  configId = cfg[0].id
  ;[sales, manager, gm, outsider] = await Promise.all([signIn(SALES), signIn('t1-manager@example.test'), signIn('t1-gm@example.test'), signIn('t2-manager@example.test')])
})

// ── 第 1、2 條：算例 A、手動項目、自動進提案（AC-9、AC-13、AC-15）──

let main
test('第 1 條：算例 A 走真的 calc 函式，畫面資料等於試算說明的數字；試算成功，案件自動進到提案（CALC-02、STG-01、AC-15）', async () => {
  main = await newCase('main')
  const ran = await calc(sales, { action: 'run', case_no: main.caseNo })
  assert.equal(ran.status, 'ok')
  assert.equal(ran.stage_changed, true)
  const v = await view(sales, main.caseNo, SALES)
  const e = A.expected
  assert.deepEqual(
    [v.calc.cost, v.calc.mgmt_fee, v.calc.cost_plus_mgmt, v.calc.suggested_price, v.calc.floor_price, v.calc.price_with_tax, v.calc.margin_pct],
    [e.cost, e.mgmt_fee, e.cost_plus_mgmt, e.suggested_price, e.floor_price, e.price_with_tax, `${e.margin_pct_1dp.toFixed(1)}%`],
  )
  assert.equal(v.quote.price_net, e.suggested_price)
  assert.equal(v.quote.status_label, '草稿')
  assert.equal(v.quote.level_label, '只需業務主管')
  assert.equal(v.case.stage, '提案')
  assert.equal(v.can_edit, true)
  assert.equal(v.case.config_label, '示範設定一 v1')
})

test('第 6 條：手動新增一個項目，建議報價、底價、含稅與核准層級跟著重算；填寫人才能刪（QUOTE-02、APV-05）', async () => {
  await calc(sales, { action: 'add_item', case_no: main.caseNo, name: '範例燈條', amount: 3000 })
  const v = await view(sales, main.caseNo, SALES)
  // 成本 53,550、管理費 6,426（12%）、建議報價 85,680、底價 73,141、含稅 89,964、毛利率 30.0%
  assert.deepEqual(
    [v.calc.cost, v.calc.mgmt_fee, v.calc.suggested_price, v.calc.floor_price, v.calc.price_with_tax, v.calc.margin_pct],
    [53550, 6426, 85680, 73141, 89964, '30.0%'],
  )
  assert.equal(v.quote.price_net, 85680)
  assert.equal(v.quote.version_no, 2)
  const item = v.calc.items.find((i) => i.manual)
  assert.equal(item.author_name, '新業務甲')
  assert.equal(item.can_remove, true)
  // 主管看同一件：只看、不能操作、不能刪（PERM-03、CORE-02）
  const asManager = await view(manager, main.caseNo, 't1-manager@example.test')
  assert.equal(asManager.can_edit, false)
  assert.ok(asManager.calc.items.every((i) => !i.can_remove))
  const denied = await callCalc(manager, { action: 'remove_item', case_no: main.caseNo, item_key: item.key })
  assert.equal(denied.ok, false)
  // 刪掉之後回到算例 A 的數字
  await calc(sales, { action: 'remove_item', case_no: main.caseNo, item_key: item.key })
  const back = await view(sales, main.caseNo, SALES)
  assert.equal(back.quote.price_net, A.expected.suggested_price)
})

// ── 第 5 條：改價、重新送核（CALC-07、APV-05）──

test('第 5 條：改價降 5%：80,880 → 76,836，毛利率 26.3%，仍只需主管；改回報價要重新送核（CALC-07、APV-05）', async () => {
  await calc(sales, { action: 'reprice', case_no: main.caseNo, price: 76836, reason: null })
  const v = await view(sales, main.caseNo, SALES)
  assert.equal(v.quote.price_net, 76836)
  assert.equal(v.quote.margin_pct, '26.3%')
  assert.equal(v.quote.level_label, '只需業務主管')
  assert.equal(v.quote.status, 'draft')
  assert.equal(v.history[0].from_price, 80880)
  assert.equal(v.history[0].to_price, 76836)
  assert.equal(v.history[0].kind_label, '改價')
})

test('改到公司底價以下（69,044）沒填理由被擋；填了理由可以，理由留在這一版；毛利率仍高於 15% 只需主管（CORE-04、APV-04）', async () => {
  const noReason = await callCalc(sales, { action: 'reprice', case_no: main.caseNo, price: 69000, reason: null })
  assert.deepEqual(noReason, { ok: false, error: '報價低於底價，請填寫一句理由' })
  await calc(sales, { action: 'reprice', case_no: main.caseNo, price: 69000, reason: '範例：長期合作客戶' })
  const v = await view(sales, main.caseNo, SALES)
  assert.equal(v.quote.below_floor, true)
  assert.equal(v.quote.below_floor_reason, '範例：長期合作客戶')
  assert.equal(v.quote.level_label, '只需業務主管')
})

// ── 第 4 條：核准流程與權限（AC-13、AC-18、PERM-02）──

test('送核 → 主管在 W08 看得到內部數字與理由 → 核准 → 已核准；業務不能核准、別家的主管看不到（APV-01、APV-06、PERM-02、AC-18）', async () => {
  const v = await view(sales, main.caseNo, SALES)
  await submit(sales, v.quote.id)
  // 別家（T2）的主管看不到這筆
  assert.equal((await queue(outsider, 'manager')).rows.filter((r) => r.case_no === main.caseNo).length, 0)
  // 業務不能核准
  const bySales = await decideQuote({ client: sales, quoteId: v.quote.id, decision: 'approved' })
  assert.equal(bySales.ok, false)
  // 主管看到內部數字、理由與層級判定
  const row = (await queue(manager, 'manager')).rows.find((r) => r.case_no === main.caseNo)
  assert.ok(row, '主管的待核清單裡要有這一筆')
  assert.equal(row.submitter_name, '新業務甲')
  assert.equal(row.detail.below_floor_reason, '範例：長期合作客戶')
  assert.deepEqual(row.detail.internal.find((r) => r.item === '公司底價'), { item: '公司底價', value: 69044, kind: 'money' })
  assert.ok(row.detail.level_lines.length > 0)
  // 總經理的「待我加核」沒有它，「代核」有（主管關未決）
  assert.equal((await queue(gm, 'gm', 'add')).rows.filter((r) => r.case_no === main.caseNo).length, 0)
  assert.equal((await queue(gm, 'gm', 'proxy')).rows.filter((r) => r.case_no === main.caseNo).length, 1)
  const done = await decideQuote({ client: manager, quoteId: v.quote.id, decision: 'approved' })
  assert.deepEqual([done.ok, done.result.status], [true, 'approved'])
  const after = await view(sales, main.caseNo, SALES)
  assert.equal(after.quote.status_label, '已核准')
  assert.deepEqual(after.quote.approvals.map((a) => [a.step_label, a.decision_label, a.approver_name, a.is_proxy]), [['業務主管', '核准', '主管一號', false]])
  assert.equal((await queue(manager, 'manager')).rows.filter((r) => r.case_no === main.caseNo).length, 0)
})

test('毛利率低於 15% 要加總經理：主管先核、總經理後核，兩關都核才算已核准（APV-01、APV-02、AC-13）', async () => {
  // 60,000：毛利率 5.6%（成本＋管理費 56,616），低於門檻 15%
  await calc(sales, { action: 'reprice', case_no: main.caseNo, price: 60000, reason: '範例：搶標價' })
  const v = await view(sales, main.caseNo, SALES)
  assert.equal(v.quote.level_label, '業務主管＋總經理')
  assert.equal(v.quote.version_no > 3, true)
  await submit(sales, v.quote.id)
  const byManager = await decideQuote({ client: manager, quoteId: v.quote.id, decision: 'approved' })
  assert.equal(byManager.result.status, 'submitted')
  assert.equal((await queue(manager, 'manager')).rows.filter((r) => r.case_no === main.caseNo).length, 0)
  const gmRow = (await queue(gm, 'gm', 'add')).rows.find((r) => r.case_no === main.caseNo)
  assert.ok(gmRow, '總經理的「待我加核」要有這一筆')
  assert.equal(gmRow.manager_name, '主管一號')
  const byGm = await decideQuote({ client: gm, quoteId: v.quote.id, decision: 'approved' })
  assert.equal(byGm.result.status, 'approved')
  const after = await view(sales, main.caseNo, SALES)
  assert.deepEqual(after.quote.approvals.map((a) => `${a.step_label}:${a.decision_label}`), ['業務主管:核准', '總經理:核准'])
})

test('總經理代核：主管關未決時總經理直接核，要加總經理的一次完成兩關，主管關標代理（CORE-02、APV-01）', async () => {
  await calc(sales, { action: 'reprice', case_no: main.caseNo, price: 60500, reason: '範例：搶標價' })
  const v = await view(sales, main.caseNo, SALES)
  await submit(sales, v.quote.id)
  const done = await decideQuote({ client: gm, quoteId: v.quote.id, decision: 'approved' })
  assert.deepEqual([done.result.status, done.result.steps], ['approved', ['manager', 'gm']])
  const after = await view(sales, main.caseNo, SALES)
  assert.deepEqual(after.quote.approvals.map((a) => [a.step_label, a.is_proxy]), [['業務主管', true], ['總經理', false]])
})

test('退回要原因；退回後業務在 W06 看到原因，改過重新送核要重新核（APV-01、APV-05）', async () => {
  await calc(sales, { action: 'reprice', case_no: main.caseNo, price: 76836, reason: null })
  const v = await view(sales, main.caseNo, SALES)
  await submit(sales, v.quote.id)
  const noReason = await decideQuote({ client: manager, quoteId: v.quote.id, decision: 'rejected', reason: '  ' })
  assert.deepEqual(noReason, { ok: false, error: '退回要填原因' })
  const rejected = await decideQuote({ client: manager, quoteId: v.quote.id, decision: 'rejected', reason: '請再確認人數' })
  assert.equal(rejected.result.status, 'rejected')
  const after = await view(sales, main.caseNo, SALES)
  assert.equal(after.quote.status_label, '退回')
  assert.equal(after.quote.reject.reason, '請再確認人數')
  assert.equal(after.quote.reject.approver_name, '主管一號')
  // 重新送核之後，上一輪的退回不算，要重新核
  await submit(sales, v.quote.id)
  assert.equal((await queue(manager, 'manager')).rows.filter((r) => r.case_no === main.caseNo).length, 1)
})

// ── 第 3 條：試算失敗只顯示錯誤（AC-19、CALC-09）──

test('試算失敗：少一個必填欄位 → W06 只顯示原因與缺少的欄位，沒有任何金額（CALC-09、AC-19）', async () => {
  const { guests: _omit, ...withoutGuests } = A.field_values
  void _omit
  const failing = await newCase('failed', withoutGuests)
  const ran = await calc(sales, { action: 'run', case_no: failing.caseNo })
  assert.equal(ran.status, 'failed')
  const v = await view(sales, failing.caseNo, SALES)
  assert.equal(v.calc.status, 'failed')
  assert.ok(v.calc.error.missing_fields.includes('guests'))
  assert.ok(v.calc.error.reason.length > 0)
  for (const key of ['cost', 'mgmt_fee', 'suggested_price', 'floor_price', 'price_with_tax', 'margin_pct']) assert.equal(v.calc[key] ?? null, null, key)
  assert.equal(v.quote, null)
  const stage = (await admin(`cases?select=stage&id=eq.${failing.caseId}`)).data[0].stage
  assert.equal(stage, '可行性評估', '試算失敗不進提案')
})

// ── 路由守門與展示資料（AC-18）──

test('業務進不了核准匣（PERM-01、AC-18）', () => {
  assert.equal(decideRoute({ status: 'ready', role: 'sales', page: 'w08' }).action, 'redirect')
  assert.equal(decideRoute({ status: 'ready', role: 'manager', page: 'w08' }).action, 'render')
  assert.equal(decideRoute({ status: 'ready', role: 'gm', page: 'w08' }).action, 'render')
})

test('留下兩件送核中的展示案件：一件只需主管、一件要加總經理（給網頁檢查 W08 用）', async () => {
  for (const [suffix, price, reason] of [['show-manager', 80880, null], ['show-gm', 60000, '範例：搶標價']]) {
    const c = await newCase(suffix)
    await calc(sales, { action: 'run', case_no: c.caseNo })
    if (price !== 80880) await calc(sales, { action: 'reprice', case_no: c.caseNo, price, reason })
    await submit(sales, (await view(sales, c.caseNo, SALES)).quote.id)
  }
  assert.equal((await queue(manager, 'manager')).rows.filter((r) => r.case_no.startsWith(RUN)).length >= 2, true)
  console.log(`\n展示案件：${RUN}-show-manager、${RUN}-show-gm（送核中）。用網頁看 W08：見 5-d 說明。`)
})
