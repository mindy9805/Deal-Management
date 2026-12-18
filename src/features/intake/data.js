// W02 的資料：讀素材與案件、呼叫後端函式 material-import、指定歸戶（INT-04、INT-11、TECH-03）。
// 前端只能讀自己公司的素材（列級權限，PERM-02）；寫入都由後端做。
import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase.js'
import { readableError, useRows } from '../settings/data.js'
import { fetchSummary, isUnfinished, nextStep, uploadSummary } from './view-core.js'

const COLUMNS = 'id,batch_id,file_name,storage_path,kind,material_date,material_time,status,error,identity,uploaded_at,author:content->>author,forwarded_by:content->forwarded_by,missing_original:content->missing_original,skip_reason,duplicate_of,case_id,assign_status,assign_reason,assigned_by:people!materials_assigned_by_person_id_fkey(name),screened_at,screen_error,suspicious,suspicious_reasons,suspicious_handled_at,suspicious_handled_memo,contact_change,contact_decision,contact_method,contact_checked_at,contact_result,contact_decided_at,decided_by:people!materials_contact_decided_by_person_id_fkey(name),handled_by:people!materials_suspicious_handled_by_person_id_fkey(name),batch:material_batches(source)'
const CASES = 'id,case_no,customer_name,contact_name,contact_email,status,is_imported,owner_person_id'
const REPLIES = 'id,received_at,from_address,subject,case_id,status,reason'

// 收客戶回信（EXT-01）。回信內容只經過後端
async function fetchReplies(clientCode) {
  const { data, error } = await supabase.functions.invoke('reply-fetch', { body: { action: 'fetch', client_code: clientCode } })
  if (!error) return data
  const reply = await error.context?.json?.().catch(() => null)
  throw new Error(reply?.error ?? '連不上系統，請檢查網路後再試一次；已經收下的不會重複')
}

async function call(clientCode, action, body, headers = {}) {
  const { data, error } = await supabase.functions.invoke('material-import', { body, headers: { 'x-action': action, 'x-client-code': clientCode, ...headers } })
  if (!error) return data
  // 後端回的錯誤訊息是白話，照原文顯示
  const reply = await error.context?.json?.().catch(() => null)
  throw new Error(reply?.error ?? '連不上系統，請檢查網路後再試一次；已經上傳的不會重複')
}

const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000))

// 換公司時頁面會整個重來（W02InboxPage 的 key），所以 clientCode 在這裡不會變
export function useIntake(clientCode) {
  const list = useRows(() => supabase.from('materials').select(COLUMNS).eq('client_code', clientCode).order('uploaded_at', { ascending: false }).order('file_name'), clientCode)
  const cases = useRows(() => supabase.from('cases').select(CASES).eq('client_code', clientCode).order('case_no'), clientCode)
  // EXT-01：回信紀錄、最後收信時間、收信間隔（設定值）
  const replies = useRows(() => supabase.from('inbound_mails').select(REPLIES).eq('client_code', clientCode).order('received_at', { ascending: false }).order('gmail_message_id'), clientCode)
  const company = useRows(() => supabase.from('clients').select('reply_fetched_at').eq('code', clientCode), clientCode)
  const settings = useRows(() => supabase.from('system_settings').select('reply_fetch_interval_minutes').eq('id', 1), clientCode)
  const { rows, reload: reloadList } = list
  const { reload: reloadCases } = cases
  const { reload: reloadReplies } = replies
  const { reload: reloadCompany } = company
  const reload = useCallback(() => {
    reloadList()
    reloadCases()
    reloadReplies()
    reloadCompany()
  }, [reloadList, reloadCases, reloadReplies, reloadCompany])
  const [fetching, setFetching] = useState(false)
  const [fetched, setFetched] = useState(null) // 上一次按「收取回信」的結果
  const [busy, setBusy] = useState(null) // 正在做什麼（文字）；null＝沒有在做
  const [problem, setProblem] = useState(null)
  const [summary, setSummary] = useState(null)
  const working = useRef(false)
  const alive = useRef(false)
  const resumed = useRef(false)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false // 離開這一頁就不再開始下一批；回來時會接著做
    }
  }, [])

  // 一次只做一件事；離開頁面後不再更新畫面
  const exclusive = useCallback(async (job) => {
    if (working.current) return
    working.current = true
    setProblem(null)
    try {
      await job()
    } catch (e) {
      if (alive.current) setProblem(e.message)
    } finally {
      working.current = false
      if (alive.current) {
        setBusy(null)
        reload()
      }
    }
  }, [reload])

  // 一批一批做到完（TECH-03）。extra：剛上傳完的批次，或要重新處理的那一份
  const runAll = useCallback(async (extra = {}) => {
    let idle = 0
    for (let body = extra; alive.current; body = {}) {
      setBusy('正在處理，可以先去做別的事')
      const result = await call(clientCode, 'run', body)
      if (!alive.current) return
      reload()
      const next = nextStep(result, idle)
      if (next.done) return
      if (next.message) throw new Error(next.message)
      idle = next.idle
      if (next.wait) {
        setBusy(result.stop === 'locked' ? '另一個視窗正在處理，等它做完' : `AI 忙線中，${next.wait} 秒後自動再試`)
        await sleep(next.wait)
      }
    }
  }, [clientCode, reload])

  const upload = (files) => exclusive(async () => {
    setSummary(null)
    const { batch_id: batchId } = await call(clientCode, 'start', { total: files.length })
    const results = []
    for (const [i, file] of files.entries()) {
      if (!alive.current) return
      setBusy(`正在上傳 ${i + 1}／${files.length}：${file.name}`)
      try {
        const r = await call(clientCode, 'upload', file, { 'x-batch-id': batchId, 'x-file-name': encodeURIComponent(file.name), 'Content-Type': 'application/octet-stream' })
        results.push({ ...r, name: file.name })
      } catch (e) {
        results.push({ result: 'failed', name: file.name, error: { message: e.message } }) // 一份傳失敗，其他照傳（INT-08）
      }
    }
    if (!alive.current) return
    setSummary(uploadSummary(results))
    await runAll({ batch_id: batchId })
  })

  const resume = useCallback(() => exclusive(() => runAll()), [exclusive, runAll])
  const retry = (id) => exclusive(() => runAll({ retry_id: id }))

  // 收取回信（EXT-01）。失敗的訊息留在回信卡片裡
  const fetchMail = () => exclusive(async () => {
    setFetching(true)
    setFetched(null)
    setBusy('正在收取回信，有新回信時要一兩分鐘')
    try {
      const result = await fetchReplies(clientCode)
      if (alive.current) setFetched(fetchSummary(result))
    } catch (e) {
      if (alive.current) setFetched({ kind: 'danger', text: e.message })
    } finally {
      if (alive.current) setFetching(false)
    }
  })

  // 上次沒做完的，打開這一頁就自動接著做（TECH-03）
  useEffect(() => {
    if (!rows || resumed.current) return
    resumed.current = true
    if (rows.some(isUnfinished)) resume()
  }, [rows, resume])

  // 業務指定歸戶（INT-04、FLOW-01）：資料庫檢查身分並留紀錄；之後重新比對一次，其他素材可能就對得上了
  const assign = async (id, args) => {
    const { error } = await supabase.rpc('resolve_material', { p_material_id: id, ...args })
    if (error) throw new Error(readableError(error))
    reload()
    resume()
  }

  // 可疑信「已處理」（SEC-01）：資料庫檢查是不是負責業務並留紀錄
  const handle = async (id, memo) => {
    const { error } = await supabase.rpc('mark_suspicious_handled', { p_material_id: id, p_memo: memo })
    if (error) throw new Error(readableError(error))
    reload()
  }

  // 換窗口查證（SEC-03）：資料庫檢查身分、原電話與選的信箱，寫查證紀錄
  const decide = async (id, { decision, email, name, checkedAt, result }) => {
    const { error } = await supabase.rpc('decide_contact_change', {
      p_material_id: id, p_decision: decision, p_new_email: decision === 'changed' ? email : null,
      p_new_name: decision === 'changed' ? name : null, p_checked_at: checkedAt, p_result: result,
    })
    if (error) throw new Error(readableError(error))
    reload()
  }

  const reply = {
    mails: replies.rows ?? [],
    error: replies.error ?? company.error ?? settings.error,
    lastFetchedAt: company.rows?.[0]?.reply_fetched_at ?? null,
    intervalMinutes: settings.rows?.[0]?.reply_fetch_interval_minutes ?? null,
    fetching,
    result: fetched,
    fetchMail,
  }

  return { rows, cases: cases.rows, error: list.error ?? cases.error, loading: list.loading || cases.loading, assign, handle, decide, busy, problem, summary, upload, resume, retry, reply }
}
