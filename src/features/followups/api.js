import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase.js'
import { callReport } from '../report/api.js'
import { quoteItems } from './todo-view.js'

// TECH-02、PERM-02：切換身分時由頁面重建並重新讀取。
export async function followupRequest(body) {
  if (!supabase) return { ok: false, error: '尚未連上資料庫，請檢查設定。' }
  try {
    const { data, error } = await supabase.functions.invoke('followup-manage', { body })
    if (!error && data) return data
    if (error?.context instanceof Response) return await error.context.json()
  } catch {
    // 網路中斷時由畫面重讀寄送狀態。後端會用原草稿擋重複寄出。
  }
  return { ok: false, error: '追問服務暫時無法使用，請重新整理。' }
}

export function useFollowupData(action, caseNo) {
  const [revision, setRevision] = useState(0)
  const [entry, setEntry] = useState(null)
  useEffect(() => {
    let current = true
    followupRequest({ action, ...(caseNo ? { case_no: caseNo } : {}) }).then((result) => {
      if (current) setEntry({ revision, result })
    })
    return () => { current = false }
  }, [action, caseNo, revision])
  return { result: entry?.result ?? null, loading: entry?.revision !== revision, reload: () => setRevision((n) => n + 1) }
}

// QUOTE-04、STG-04：W01 的報價三類，和週報用同一支後端計算（CORE-03）。總經理版型不用讀。
export function useQuoteTodos(enabled) {
  const [result, setResult] = useState(null)
  useEffect(() => {
    if (!enabled) return undefined
    let current = true
    const read = supabase
      ? callReport(supabase, { action: 'quote_todos' })
      : Promise.resolve({ ok: false, error: '尚未連上資料庫，請檢查設定。' })
    read.catch(() => ({ ok: false, error: '網路連線中斷，請重新整理。' })).then((reply) => {
      if (current) setResult(reply.ok ? { items: quoteItems(reply.data.rows) } : { items: [], error: reply.error })
    })
    return () => { current = false }
  }, [enabled])
  return { items: result?.items ?? [], error: result?.error ?? null, loading: enabled && !result }
}
