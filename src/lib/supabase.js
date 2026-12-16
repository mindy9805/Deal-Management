import { createClient } from '@supabase/supabase-js'

// 共用的 Supabase 連線（共用檔案，改之前先在群組說）。TECH-02
// TECH-03：前端只讀這兩個 VITE_ 變數（網址與公開金鑰）。本機的值放 .env.local，部署的值放 GitHub Actions 變數。
// 其他金鑰（管理金鑰、外部 AI 金鑰、Gmail 授權）一律不能出現在前端。
const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim()

function isHttpUrl(value) {
  try {
    const { protocol } = new URL(value)
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}

// 網址格式正確、公開金鑰有值，才算設定好。
export const isSupabaseConfigured = isHttpUrl(supabaseUrl) && supabaseAnonKey !== ''

// 沒設定好時不建立連線，supabase 是 null：createClient 遇到空的或格式錯的網址會直接出錯，整個網頁會變空白。
// 其他檔案使用前先看 isSupabaseConfigured。
// 登入用 PKCE 流程（TECH-03）：登入連結點完，結果用網址問號後面的 ?code= 帶回，不放在 # 後面，
// 才不會和 hash 路由打架。限制：登入連結要在送出登入要求的同一個瀏覽器打開。
export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, { auth: { flowType: 'pkce' } })
  : null

// 實際問 Supabase 一次，確認網址對、公開金鑰被接受。
// 用登入服務的公開設定網址，不需要任何資料表。回傳 { ok, reason }，reason 只說原因，不含網址或金鑰的值。
export async function checkSupabaseConnection() {
  if (!isSupabaseConfigured) {
    return { ok: false, reason: 'not-configured' }
  }
  try {
    const response = await fetch(`${supabaseUrl}/auth/v1/settings`, {
      headers: { apikey: supabaseAnonKey },
      signal: AbortSignal.timeout(8000),
    })
    if (response.ok) {
      return { ok: true, reason: null }
    }
    return { ok: false, reason: `http-${response.status}` }
  } catch {
    return { ok: false, reason: 'network' }
  }
}
