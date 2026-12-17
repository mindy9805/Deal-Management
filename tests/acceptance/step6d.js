// 步驟 6-d 驗收（AC-9）：走真的登入、真的本機資料庫，資料層用 W04 階段標記卡同一份 src/features/quote/stage-marks.js。
// 規則：STG-01（依序、寄出後才能標記範圍確認）、STG-02（成交→已成交）、STG-03（異動紀錄）、PERM-02、PERM-03
//
// 只在本機跑，會在本機資料庫（虛構公司 T1）新增案件與報價，所以不跟著 node --test 一起跑。步驟：
//   1. supabase start               （本機資料庫要先開著；有 seed 的虛構公司 T1～T3）
//   2. node --test tests/acceptance/step6d.js
// 每次執行都用新的案件編號（E6D-時間）；最後留下一件已成交的展示案件，印出案件編號。
import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'
import { buildStageMarks, loadStageMarks, markStage } from '../../src/features/quote/stage-marks.js'

const local = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString())
const { API_URL: URL_, PUBLISHABLE_KEY: KEY, SECRET_KEY: ADMIN } = local

const RUN = `E6D-${Date.now()}`
const admin = async (path, { method = 'GET', body, prefer } = {}) => {
  const res = await fetch(`${URL_}/rest/v1/${path}`, {
    method,
    headers: { apikey: ADMIN, Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  assert.ok(res.status < 300, `後端寫入失敗 ${path}：${text}`)
  return text ? JSON.parse(text) : null
}

// 一次性登入連結 → 真的登入（和瀏覽器點連結一樣）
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

let sales, manager, outsider, salesId
const FLOW = `${RUN}-1`
const NOT_SENT = `${RUN}-2`

before(async () => {
  ;[sales, manager, outsider] = await Promise.all([
    signIn('t1-sales@example.test'), signIn('t1-manager@example.test'), signIn('t2-sales@example.test'),
  ])
  ;[{ id: salesId }] = await admin('people?select=id&email=eq.t1-sales@example.test')
  // 兩件停在提案的案件：一件已寄出報價（6-c 的結果，這裡直接放），一件只有核准、還沒寄出
  const cases = await admin('cases?select=id,case_no', {
    method: 'POST', prefer: 'return=representation',
    body: [FLOW, NOT_SENT].map((no) => ({ client_code: 'T1', case_no: no, customer_name: '範例公司', owner_person_id: salesId, stage: '提案', status: '進行中' })),
  })
  const idOf = (no) => cases.find((c) => c.case_no === no).id
  await admin('quotes', {
    method: 'POST',
    body: [
      { client_code: 'T1', case_id: idOf(FLOW), version_no: 1, price_net: 100000, tax: 5000, gross: 105000, status: 'sent', quote_no: `Q-${FLOW}`, sent_on: '2026-10-14' },
      { client_code: 'T1', case_id: idOf(NOT_SENT), version_no: 1, price_net: 100000, tax: 5000, gross: 105000, status: 'approved', quote_no: null, sent_on: null },
    ],
  })
})

const load = async (client, caseNo) => {
  const r = await loadStageMarks({ client, caseNo })
  assert.equal(r.ok, true, r.error)
  return r.data
}

test('報價還沒寄出：按鈕鎖住，硬按也被後端擋下（STG-01）', async () => {
  const data = await load(sales, NOT_SENT)
  const view = buildStageMarks({ ...data, personId: salesId })
  assert.equal(view.buttons[0].enabled, false)
  assert.equal(view.hint, '報價寄出、客戶確認範圍後才能標記')
  const r = await markStage({ client: sales, caseId: data.caseRow.id, toStage: '範圍確認' })
  assert.deepEqual(r, { ok: false, error: '報價還沒寄出，不能標記客戶確認範圍' })
})

test('非負責業務（業務主管）、別家的人都標記不了（PERM-02、PERM-03）', async () => {
  const data = await load(sales, FLOW)
  const byManager = await markStage({ client: manager, caseId: data.caseRow.id, toStage: '範圍確認' })
  assert.deepEqual(byManager, { ok: false, error: '只有這個案件的負責業務能標記階段' })

  assert.deepEqual(await loadStageMarks({ client: outsider, caseNo: FLOW }), { ok: false, error: '找不到這個案件' })
  const byOutsider = await markStage({ client: outsider, caseId: data.caseRow.id, toStage: '範圍確認' })
  assert.deepEqual(byOutsider, { ok: false, error: '找不到這個案件' })
})

test('寄出後，負責業務依序標記到簽約；不能跳級；每段一筆異動紀錄；最後狀態「已成交」（AC-9）', async () => {
  const data = await load(sales, FLOW)
  const view = buildStageMarks({ ...data, personId: salesId })
  assert.deepEqual(view.buttons.map((b) => b.enabled), [true, false, false])

  const skip = await markStage({ client: sales, caseId: data.caseRow.id, toStage: '簽約' })
  assert.deepEqual(skip, { ok: false, error: '階段要依序標記：目前是「提案」，下一步是「範圍確認」' })

  for (const to of ['範圍確認', '議價', '簽約']) {
    const r = await markStage({ client: sales, caseId: data.caseRow.id, toStage: to })
    assert.equal(r.ok, true, r.error)
    assert.equal(r.data.stage, to)
  }

  const after = await load(sales, FLOW)
  assert.equal(after.caseRow.stage, '簽約')
  assert.equal(after.caseRow.status, '已成交')
  const done = buildStageMarks({ ...after, personId: salesId })
  assert.deepEqual(done.buttons.map((b) => b.enabled), [false, false, false])
  assert.deepEqual(done.history.filter((h) => h.text.startsWith('階段') || h.text.startsWith('狀態')).map((h) => [h.actor, h.text]), [
    ['業務一號', '階段：提案 → 範圍確認'],
    ['業務一號', '階段：範圍確認 → 議價'],
    ['業務一號', '階段：議價 → 簽約'],
    ['業務一號', '狀態：進行中 → 已成交'],
  ])

  // 主管看得到同公司的紀錄（PERM-03：主管看得到全部案件），但按鈕全鎖
  const asManager = await load(manager, FLOW)
  assert.equal(asManager.history.length, after.history.length)
  console.log(`展示案件：${FLOW}（已成交），在 W04 的階段與異動紀錄卡可以看到`)
})
