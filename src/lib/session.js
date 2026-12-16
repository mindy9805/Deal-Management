// 登入與目前身分（共用檔案，改之前先在群組說）。步驟 1-b。
// 頁面只用 useSession() 拿登入者，不自己查 people 或判斷角色（PERM-01）。
// 用 React 內建的 context，不加套件。這個檔不寫 JSX（.js 檔），所以用 createElement。
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { identityGroups, statusFrom } from './session-core.js'
import { supabase } from './supabase.js'

const SessionContext = createContext(null)

// 登入連結點完回來時，網址會帶 ?code=（成功）或 error_description（連結過期、用過了）。
// 讀完就從網址拿掉，免得重新整理或分享網址時又帶著它。
// 錯誤也可能放在 # 後面（#error=…），hash 路由會把它當成網址而顯示「找不到」，
// 所以在畫面出現之前（這個檔載入時）就先換成 #/login。
const hashError = (() => {
  if (typeof window === 'undefined' || !window.location.hash.startsWith('#error')) return null
  const params = new URLSearchParams(window.location.hash.slice(1))
  const url = new URL(window.location.href)
  url.hash = '#/login'
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
  return params.get('error_description') || '登入連結無法使用'
})()

// ?code= 要等 Supabase 換成登入狀態之後才能拿掉（getSession() 之後）
function takeLinkErrorFromQuery() {
  const url = new URL(window.location.href)
  const message = url.searchParams.get('error_description')
  let changed = false
  for (const key of ['code', 'error', 'error_code', 'error_description']) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key)
      changed = true
    }
  }
  if (changed) window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
  return message || hashError
}

export function SessionProvider({ children }) {
  // undefined＝還在讀；null＝沒登入
  const [session, setSession] = useState(supabase ? undefined : null)
  // whoami 的結果連同它屬於哪個登入帳號一起存，換帳號時舊結果自動不算數
  const [whoEntry, setWhoEntry] = useState({ userId: null, who: undefined, error: false })
  const [deniedEmail, setDeniedEmail] = useState(null)
  const [linkError, setLinkError] = useState(null)

  useEffect(() => {
    if (!supabase) return undefined
    let active = true
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return
      setLinkError(takeLinkErrorFromQuery())
      setSession(data.session ?? null)
    })
    // 這裡只記下登入狀態，不在回呼裡再呼叫 Supabase（官方建議，避免卡住）
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s ?? null))
    return () => {
      active = false
      data.subscription.unsubscribe()
    }
  }, [])

  // 登入後問資料庫「我是誰」（whoami；PERM-01、DEMO-02）
  const userId = session?.user?.id
  const current = userId && whoEntry.userId === userId ? whoEntry : { who: undefined, error: false }
  const who = current.who
  const loadError = current.error
  useEffect(() => {
    if (!supabase || !userId) return undefined
    let active = true
    supabase.rpc('whoami').then(({ data, error }) => {
      if (!active) return
      setWhoEntry({ userId, who: error ? undefined : data, error: Boolean(error) })
      // 登入了但不在人員名單（INV-2）：登出，登入頁顯示「無法登入」
      if (!error && data?.kind === 'none') {
        setDeniedEmail(data.login_email || '')
        supabase.auth.signOut()
      }
    })
    return () => {
      active = false
    }
  }, [userId])

  // 展示帳號切換身分（DEMO-02）：資料庫記下新身分並寫一筆異動紀錄，回傳新的 whoami
  const switchIdentity = useCallback(
    async (personId) => {
      const { data, error } = await supabase.rpc('switch_identity', { p_person_id: personId })
      if (error) throw error
      setWhoEntry({ userId, who: data, error: false })
    },
    [userId],
  )

  const signOut = useCallback(async () => {
    setDeniedEmail(null)
    await supabase.auth.signOut()
  }, [])

  const clearNotices = useCallback(() => {
    setDeniedEmail(null)
    setLinkError(null)
  }, [])

  const value = useMemo(() => {
    const status = loadError ? 'error' : statusFrom(session, who)
    return {
      status,
      who: who ?? null,
      isDemo: who?.kind === 'demo',
      person: who?.person ?? null,
      client: who?.client ?? null,
      role: who?.role ?? null,
      switchEnabled: who?.switch_enabled === true,
      loginEmail: who?.login_email ?? session?.user?.email ?? '',
      deniedEmail,
      linkError,
      switchIdentity,
      signOut,
      clearNotices,
    }
  }, [session, who, loadError, deniedEmail, linkError, switchIdentity, signOut, clearNotices])

  return createElement(SessionContext.Provider, { value }, children)
}

// 回傳：status（loading｜signed-out｜denied｜need-identity｜ready｜error）、isDemo、person、client、role、
// switchEnabled、loginEmail、switchIdentity(personId)、signOut()。登入頁另外用 deniedEmail、linkError、clearNotices。
export function useSession() {
  const value = useContext(SessionContext)
  if (!value) throw new Error('useSession() 要放在 <SessionProvider> 裡面（見 src/main.jsx）')
  return value
}

// 身分切換的選單（只有展示帳號；DEMO-02）：依公司分組
export function useIdentityGroups() {
  const { switchEnabled, who } = useSession()
  const loginEmail = who?.login_email
  const [entry, setEntry] = useState({ loginEmail: null, groups: [] })
  useEffect(() => {
    if (!switchEnabled) return undefined
    let active = true
    supabase.rpc('list_switchable_people').then(({ data, error }) => {
      if (active && !error) setEntry({ loginEmail, groups: identityGroups(data ?? []) })
    })
    return () => {
      active = false
    }
  }, [switchEnabled, loginEmail])
  return switchEnabled && entry.loginEmail === loginEmail ? entry.groups : []
}
