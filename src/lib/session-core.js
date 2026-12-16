// 登入與目前身分的規則（步驟 1-b）。只放判斷，不直接連 Supabase，所以能用 node --test 測。
// React 的部分在 session.js。頁面不要直接用這個檔，改用 session.js 的 useSession()。
import { canAccess, pathOf } from './roles.js'

// CORE-02：人員名單的信箱存小寫、沒有前後空白，比對前先轉成一樣的格式
export function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase()
}

// 點完登入連結要回到的網址：網站首頁（TECH-03：GitHub Pages 的 base 是 /Deal-Management/）
// origin 例 'https://mindy9805.github.io'，basePath 例 '/Deal-Management/'
export function loginRedirectUrl(origin, basePath) {
  const base = `/${String(basePath).replace(/^\/+|\/+$/g, '')}/`
  return String(origin).replace(/\/+$/, '') + base
}

// 寄一次性登入連結（TECH-02）。先比對人員名單（CORE-02、PERM-04；Q-022-7 選 A），名單外不寄信。
// 名單比對只回是或否；真正擋資料的是資料庫的列級權限（INV-2）。
// client：Supabase 連線（測試時傳假的）。回傳 { result: 'invalid'|'denied'|'sent'|'rate-limited'|'error', email }
export async function requestLoginLink(client, rawEmail, redirectTo) {
  const email = normalizeEmail(rawEmail)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { result: 'invalid' }

  const { data: allowed, error: checkError } = await client.rpc('can_sign_in', { p_email: email })
  if (checkError) return { result: 'error' }
  if (allowed !== true) return { result: 'denied', email }

  const { error } = await client.auth.signInWithOtp({
    email,
    // 第一次登入時 Supabase 還沒有這個登入帳號，要讓它建立（shouldCreateUser）
    options: { emailRedirectTo: redirectTo, shouldCreateUser: true },
  })
  if (error) {
    // TECH-03：Supabase 內建寄信每小時有上限
    if (error.status === 429) return { result: 'rate-limited', email }
    return { result: 'error', email }
  }
  return { result: 'sent', email }
}

// 登入狀態。session：Supabase 的登入（undefined＝還在讀，null＝沒登入）；who：whoami() 的結果（undefined＝還在問）
// loading｜signed-out｜denied（登入了但不在名單，INV-2）｜need-identity（展示帳號還沒選身分，DEMO-02）｜ready
export function statusFrom(session, who) {
  if (session === undefined) return 'loading'
  if (session === null) return 'signed-out'
  if (who === undefined || who === null) return 'loading'
  if (who.kind === 'none') return 'denied'
  if (!who.person) return 'need-identity'
  return 'ready'
}

// 路由守門（PERM-01；AC-6）。page：'login'、'home'（網址 #/）或畫面代碼 'w01'～'w10'
// 回傳 { action: 'loading'|'render'|'need-identity'|'redirect', to }
export function decideRoute({ status, role, page }) {
  if (status === 'loading') return { action: 'loading' }
  const signedIn = status === 'ready' || status === 'need-identity'
  const home = pathOf('w01')
  if (page === 'login') return signedIn ? { action: 'redirect', to: home } : { action: 'render' }
  if (!signedIn) return { action: 'redirect', to: pathOf('login') }
  if (page === 'home') return { action: 'redirect', to: home }
  if (status === 'need-identity') return { action: 'need-identity' }
  // 角色不能開的畫面轉回今日待辦（和 mockup 一樣）。資料本身由列級權限擋（PERM-02）
  return canAccess(role, page) ? { action: 'render' } : { action: 'redirect', to: home }
}

// 頁首的值（AC-5）：試用客戶、基準日（CORE-05）、測試信箱模式（DEMO-01）、登入帳號、能不能切換身分（DEMO-02）
// systemSettings：system_settings 那一列；還沒選身分時讀不到，傳 null
export function headerFrom(who, systemSettings) {
  const isDemo = who?.kind === 'demo'
  const person = who?.person
  return {
    clientName: who?.client?.name ?? null,
    clientShortName: who?.client ? who.client.short_name || who.client.name : null,
    baseDate: systemSettings?.base_date ?? null,
    account: isDemo ? '展示帳號' : person ? `${person.name}（${person.title}）` : '',
    email: who?.login_email ?? '',
    // DEMO-01、NFR-04：測試信箱模式永遠開著，頁首一律顯示
    testMode: true,
    canSwitch: isDemo && who?.switch_enabled === true,
  }
}

// 身分切換選單（DEMO-02）：list_switchable_people() 的結果依公司分組，順序照原本的排序
export function identityGroups(people) {
  const groups = []
  for (const p of people) {
    let g = groups.find((x) => x.code === p.client_code)
    if (!g) {
      g = { code: p.client_code, label: p.client_name, options: [] }
      groups.push(g)
    }
    g.options.push({ value: p.id, label: `${p.name}（${p.title}）` })
  }
  return groups.map(({ label, options }) => ({ label, options }))
}
