// session-core.js 的測試。執行：node --test src/lib/
// 登入（一次性登入連結、人員名單比對）、登入狀態、路由守門、頁首的值（步驟 1-b）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  decideRoute,
  headerFrom,
  identityGroups,
  loginRedirectUrl,
  normalizeEmail,
  requestLoginLink,
  statusFrom,
} from './session-core.js'

// 假的 Supabase：記下被呼叫了什麼，回傳事先設定好的結果
function fakeClient({ canSignIn = true, rpcError = null, otpError = null } = {}) {
  const calls = { rpc: [], otp: [] }
  return {
    calls,
    rpc: async (name, args) => {
      calls.rpc.push({ name, args })
      return rpcError ? { data: null, error: rpcError } : { data: canSignIn, error: null }
    },
    auth: {
      signInWithOtp: async (params) => {
        calls.otp.push(params)
        return { data: {}, error: otpError }
      },
    },
  }
}

const REDIRECT = 'http://localhost:5173/Deal-Management/'

test('信箱一律去空白、轉小寫（CORE-02：人員名單的信箱存小寫）', () => {
  assert.equal(normalizeEmail('  T1-Manager@Example.TEST '), 't1-manager@example.test')
  assert.equal(normalizeEmail(''), '')
  assert.equal(normalizeEmail(null), '')
})

test('登入連結點完回到網站首頁（TECH-03：base 是 /Deal-Management/）', () => {
  assert.equal(loginRedirectUrl('http://localhost:5173', '/Deal-Management/'), REDIRECT)
  assert.equal(
    loginRedirectUrl('https://mindy9805.github.io', '/Deal-Management/'),
    'https://mindy9805.github.io/Deal-Management/',
  )
  assert.equal(loginRedirectUrl('http://localhost:5173/', 'Deal-Management'), REDIRECT)
})

test('信箱格式不對：不查名單、不寄信', async () => {
  const c = fakeClient()
  assert.deepEqual(await requestLoginLink(c, '   ', REDIRECT), { result: 'invalid' })
  assert.deepEqual(await requestLoginLink(c, 'not-an-email', REDIRECT), { result: 'invalid' })
  assert.equal(c.calls.rpc.length, 0)
  assert.equal(c.calls.otp.length, 0)
})

test('名單外的信箱：顯示無法登入，不寄登入信（AC-1；CORE-02、PERM-04）', async () => {
  const c = fakeClient({ canSignIn: false })
  const r = await requestLoginLink(c, 'Outsider@Example.Test', REDIRECT)
  assert.deepEqual(r, { result: 'denied', email: 'outsider@example.test' })
  assert.deepEqual(c.calls.rpc, [{ name: 'can_sign_in', args: { p_email: 'outsider@example.test' } }])
  assert.equal(c.calls.otp.length, 0, '名單外不能寄出登入信')
})

test('名單內的信箱：寄一次性登入連結，點完回到網站（TECH-02）', async () => {
  const c = fakeClient({ canSignIn: true })
  const r = await requestLoginLink(c, ' T1-Sales@Example.Test', REDIRECT)
  assert.deepEqual(r, { result: 'sent', email: 't1-sales@example.test' })
  assert.deepEqual(c.calls.otp, [
    { email: 't1-sales@example.test', options: { emailRedirectTo: REDIRECT, shouldCreateUser: true } },
  ])
})

test('查名單失敗：不寄信，回報錯誤', async () => {
  const c = fakeClient({ rpcError: { message: 'network' } })
  assert.deepEqual(await requestLoginLink(c, 't1-sales@example.test', REDIRECT), { result: 'error' })
  assert.equal(c.calls.otp.length, 0)
})

test('寄信太頻繁：回報稍後再試（Supabase 內建寄信每小時有上限，TECH-03）', async () => {
  const c = fakeClient({ otpError: { status: 429, message: 'email rate limit exceeded' } })
  const r = await requestLoginLink(c, 't1-sales@example.test', REDIRECT)
  assert.deepEqual(r, { result: 'rate-limited', email: 't1-sales@example.test' })
  const c2 = fakeClient({ otpError: { status: 500, message: 'x' } })
  assert.deepEqual(await requestLoginLink(c2, 't1-sales@example.test', REDIRECT), {
    result: 'error',
    email: 't1-sales@example.test',
  })
})

const SESSION = { user: { id: 'u1' } }
const PERSON = {
  kind: 'person',
  login_email: 't1-manager@example.test',
  person: { id: 'p1', name: '主管一號', title: '業務主管' },
  client: { code: 'T1', name: '虛構一號公司', short_name: '一號' },
  role: 'manager',
  switch_enabled: false,
}
const DEMO_NO_ID = { kind: 'demo', login_email: 'demo@example.test', person: null, client: null, role: null, switch_enabled: true }
const DEMO_AS_SALES = {
  ...DEMO_NO_ID,
  person: { id: 'p2', name: '業務二號', title: '業務專員' },
  client: { code: 'T2', name: '虛構二號公司', short_name: null },
  role: 'sales',
}
const NONE = { kind: 'none', login_email: 'x@example.test', person: null, client: null, role: null, switch_enabled: false }

test('登入狀態（PERM-01、DEMO-02）', () => {
  assert.equal(statusFrom(undefined, undefined), 'loading', '還在讀登入狀態')
  assert.equal(statusFrom(null, undefined), 'signed-out')
  assert.equal(statusFrom(SESSION, undefined), 'loading', '已登入，還在問 whoami')
  assert.equal(statusFrom(SESSION, NONE), 'denied', '登入了但不在名單（INV-2）')
  assert.equal(statusFrom(SESSION, DEMO_NO_ID), 'need-identity', '展示帳號還沒選身分')
  assert.equal(statusFrom(SESSION, DEMO_AS_SALES), 'ready')
  assert.equal(statusFrom(SESSION, PERSON), 'ready')
})

test('路由守門：沒登入去登入頁；角色不能開的畫面轉回今日待辦（PERM-01；AC-6）', () => {
  assert.deepEqual(decideRoute({ status: 'loading', page: 'w01' }), { action: 'loading' })
  assert.deepEqual(decideRoute({ status: 'signed-out', page: 'w03' }), { action: 'redirect', to: '/login' })
  assert.deepEqual(decideRoute({ status: 'denied', page: 'w03' }), { action: 'redirect', to: '/login' })
  assert.deepEqual(decideRoute({ status: 'need-identity', page: 'w03' }), { action: 'need-identity' })
  assert.deepEqual(decideRoute({ status: 'ready', role: 'manager', page: 'w08' }), { action: 'render' })
  assert.deepEqual(decideRoute({ status: 'ready', role: 'sales', page: 'w08' }), { action: 'redirect', to: '/todo' })
  assert.deepEqual(decideRoute({ status: 'ready', role: 'gm', page: 'w02' }), { action: 'redirect', to: '/todo' })
  assert.deepEqual(decideRoute({ status: 'ready', role: 'sales', page: 'w06' }), { action: 'render' })
})

test('路由守門：讀不到登入資料（例如斷線）時回登入頁顯示錯誤，不進畫面', () => {
  assert.deepEqual(decideRoute({ status: 'error', page: 'w01' }), { action: 'redirect', to: '/login' })
  assert.deepEqual(decideRoute({ status: 'error', page: 'login' }), { action: 'render' })
})

test('路由守門：登入頁與首頁', () => {
  assert.deepEqual(decideRoute({ status: 'signed-out', page: 'login' }), { action: 'render' })
  assert.deepEqual(decideRoute({ status: 'denied', page: 'login' }), { action: 'render' })
  assert.deepEqual(decideRoute({ status: 'loading', page: 'login' }), { action: 'loading' })
  assert.deepEqual(decideRoute({ status: 'ready', role: 'sales', page: 'login' }), { action: 'redirect', to: '/todo' })
  assert.deepEqual(decideRoute({ status: 'need-identity', page: 'login' }), { action: 'redirect', to: '/todo' })
  assert.deepEqual(decideRoute({ status: 'signed-out', page: 'home' }), { action: 'redirect', to: '/login' })
  assert.deepEqual(decideRoute({ status: 'ready', role: 'gm', page: 'home' }), { action: 'redirect', to: '/todo' })
})

test('頁首：一般帳號顯示姓名職稱，沒有身分切換（AC-5；CORE-05、DEMO-01）', () => {
  const h = headerFrom(PERSON, { base_date: '2026-10-14', test_mode: true })
  assert.deepEqual(h, {
    clientName: '虛構一號公司',
    clientShortName: '一號',
    baseDate: '2026-10-14',
    account: '主管一號（業務主管）',
    email: 't1-manager@example.test',
    testMode: true,
    canSwitch: false,
  })
})

test('頁首：展示帳號顯示「展示帳號」和登入信箱，可以切換身分（DEMO-02）', () => {
  const h = headerFrom(DEMO_AS_SALES, { base_date: '2026-10-14', test_mode: true })
  assert.equal(h.account, '展示帳號')
  assert.equal(h.email, 'demo@example.test')
  assert.equal(h.clientName, '虛構二號公司')
  assert.equal(h.clientShortName, '虛構二號公司', '沒有簡稱時用全名')
  assert.equal(h.canSwitch, true)
})

test('頁首：還沒選身分時沒有公司和基準日，不顯示假值', () => {
  const h = headerFrom(DEMO_NO_ID, null)
  assert.equal(h.clientName, null)
  assert.equal(h.baseDate, null)
  assert.equal(h.testMode, true, '測試信箱模式永遠顯示（DEMO-01）')
  assert.equal(h.canSwitch, true)
})

test('身分切換選單：依公司分組，顯示姓名與職稱（DEMO-02）', () => {
  const people = [
    { id: 'a', name: '業務一號', title: '業務專員', client_code: 'T1', client_name: '虛構一號公司' },
    { id: 'b', name: '主管一號', title: '業務主管', client_code: 'T1', client_name: '虛構一號公司' },
    { id: 'c', name: '業務二號', title: '業務專員', client_code: 'T2', client_name: '虛構二號公司' },
  ]
  assert.deepEqual(identityGroups(people), [
    {
      label: '虛構一號公司',
      options: [
        { value: 'a', label: '業務一號（業務專員）' },
        { value: 'b', label: '主管一號（業務主管）' },
      ],
    },
    { label: '虛構二號公司', options: [{ value: 'c', label: '業務二號（業務專員）' }] },
  ])
  assert.deepEqual(identityGroups([]), [])
})
