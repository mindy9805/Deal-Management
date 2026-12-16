// 讀設定（共用檔案，改之前先在群組說）。步驟 1-b。
// PRD 0.2：基準日、核准門檻、週報產出日、追問信寄出方式、測試信箱等都放設定資料表，程式不寫死。
// 頁面只用 useSettings() 拿設定，不自己查設定資料表。
import { useEffect, useState } from 'react'
import { useSession } from './session.js'
import { supabase } from './supabase.js'

// 換頁時不要每次都等、讓頁首的基準日閃一下：同一個身分讀過就先用上次的結果，同時在背景重新讀
let cache = { key: null, value: null }

const EMPTY = { systemSettings: null, clientSettings: null }

// 回傳 { systemSettings, clientSettings, loading }：
// systemSettings＝system_settings 那一列（基準日 base_date，CORE-05；測試信箱模式 test_mode，DEMO-01…）
// clientSettings＝自己公司的 client_settings（追問信寄出方式、週報產出日…）
// 還沒選身分（展示帳號）或沒登入時是 null：列級權限不給讀（PERM-02）
export function useSettings() {
  const { status, person, client } = useSession()
  const clientCode = client?.code
  const key = status === 'ready' ? `${person.id}:${clientCode}` : null
  const [entry, setEntry] = useState(cache)

  useEffect(() => {
    if (!key) return undefined
    let active = true
    Promise.all([
      supabase.from('system_settings').select('*').eq('id', 1).maybeSingle(),
      supabase.from('client_settings').select('*').eq('client_code', clientCode).maybeSingle(),
    ]).then(([system, own]) => {
      if (!active) return
      const next = { key, value: { systemSettings: system.data ?? null, clientSettings: own.data ?? null } }
      cache = next
      setEntry(next)
    })
    return () => {
      active = false
    }
  }, [key, clientCode])

  if (!key) return { ...EMPTY, loading: false }
  const found = entry.key === key ? entry : cache.key === key ? cache : null
  return found ? { ...found.value, loading: false } : { ...EMPTY, loading: true }
}
