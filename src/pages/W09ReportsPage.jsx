// W09 主管週報（負責：Hsuan；步驟 7-c，T-8）。
// 規則：RPT-01～RPT-07、RPT-04、DEMO-01、FLOW-03、FUP-08、PERM-01、PERM-02、CORE-03、TECH-02
// 這一頁讀後端 weekly-report 存好的週報與寄送紀錄，把「產出週報」「重寄」接到 weekly-report；
// 件數、金額、日期、順序都由後端算好（CORE-03），畫面只顯示。業務主管與總經理才進得來（路由守門），總經理只能看。
import { useCallback, useEffect, useRef, useState } from 'react'
import PageFrame from '../components/PageFrame.jsx'
import { generateReport, loadReport, resendReport } from '../features/report/api.js'
import W09View from '../features/report/W09View.jsx'
import { buildW09, describePublish } from '../features/report/w09-view.js'
import { supabase } from '../lib/supabase.js'
import { useSession } from '../lib/session.js'

function saveText(text, fileName) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function W09ReportsPage() {
  const { person } = useSession()
  const personId = person?.id ?? null
  // 選到哪一週，連同身分一起記；換身分（DEMO-02）時回到最新一份
  const [pick, setPick] = useState({ personId: null, reportId: null })
  const reportId = pick.personId === personId ? pick.reportId : null
  // 讀到的結果連同它屬於哪個身分、哪一週一起存；不一樣的舊結果自動不算數（顯示載入中）
  const key = `${personId}|${reportId}`
  const [entry, setEntry] = useState({ key: null, error: null, body: null })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const loadedKey = useRef(null) // 按鈕處理完已經讀過的那一週：換到它時不用再讀一次，也不清掉剛顯示的訊息

  const fetchBody = useCallback(
    () => (supabase ? loadReport({ client: supabase, reportId }) : Promise.resolve({ ok: false, error: '尚未連上資料庫，請檢查設定' })),
    [reportId],
  )

  useEffect(() => {
    if (loadedKey.current === key) {
      loadedKey.current = null
      return undefined
    }
    let active = true
    fetchBody().then((result) => {
      if (!active) return
      setEntry({ key, error: result.ok ? null : result.error, body: result.ok ? result.data : null })
      setMessage(null)
    })
    return () => {
      active = false
    }
  }, [fetchBody, key])

  const loading = entry.key !== key
  const body = loading ? null : entry.body
  const error = loading ? null : entry.error
  const view = body ? buildW09({ body, busy }) : null

  async function act(run) {
    setBusy(true)
    setMessage(null)
    let result
    try {
      result = await run()
    } catch {
      result = { ok: false, error: '處理失敗，請稍後再試' }
    }
    setBusy(false)
    setMessage(describePublish(result))
    // 成功或失敗都重讀，畫面才是最新的（寄信結果不確定時，重讀後兩個按鈕會鎖住）；產出成功就跳到那一份
    const nextId = result.ok ? result.data.report.id : reportId
    const fresh = await loadReport({ client: supabase, reportId: nextId })
    const nextKey = `${personId}|${nextId}`
    if (nextKey !== key) loadedKey.current = nextKey
    setPick({ personId, reportId: nextId })
    setEntry({ key: nextKey, error: fresh.ok ? null : fresh.error, body: fresh.ok ? fresh.data : null })
  }

  // R-7：產出並寄出；這一份已經寄過就只更新內容
  const onGenerate = () => act(() => generateReport({ client: supabase }))
  // FLOW-03：重寄（用最新資料重算再寄一封）
  const onResend = () => act(() => resendReport({ client: supabase, reportId: body.report.id }))
  const onDownload = () => saveText(view.download.text, view.download.fileName)

  return (
    <PageFrame page="w09" title="主管週報">
      {loading && <p role="status">載入中…</p>}
      {error && (
        <div className="cd-notice" role="alert">
          <p>{error}</p>
        </div>
      )}
      {view && (
        <W09View
          view={view}
          busy={busy}
          message={message}
          onSelect={(id) => setPick({ personId, reportId: id })}
          onGenerate={onGenerate}
          onResend={onResend}
          onDownload={onDownload}
        />
      )}
    </PageFrame>
  )
}
