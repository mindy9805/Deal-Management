// W07 報價單（負責：Hsuan；步驟 6-c，T-8）。
// 規則：QUOTE-01～QUOTE-06、APV-01、APV-05、APV-08、FLOW-03、FUP-08、SEC-04、PERM-03、TECH-02、CORE-03
// 這一頁讀後端 quote-doc 組好的客戶版報價資料、掃描結果與報價信預覽，把按鈕接到 quote-doc；
// 金額、日期、單號都由後端決定，畫面只顯示（CORE-03）。docx 與 PDF 在瀏覽器產生（TECH-02）。
// 網址帶案件編號（#/cases/案件編號/quote），用 useParams() 讀。
import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import PageFrame from '../components/PageFrame.jsx'
import { downloadStored, loadQuote, previewFile, sendQuote, submitQuote, toBase64 } from '../features/quote/api.js'
import W07View from '../features/quote/W07View.jsx'
import { buildW07 } from '../features/quote/w07-view.js'
import { supabase } from '../lib/supabase.js'
import { useSession } from '../lib/session.js'

// PDF 要內嵌中文字型（public/fonts/，開源授權見同資料夾的 OFL 說明）；第一次用到才下載，之後沿用
let fontPromise = null
function loadFont() {
  fontPromise ??= fetch(`${import.meta.env.BASE_URL}fonts/NotoSansTC-Regular.ttf`)
    .then((res) => {
      if (!res.ok) throw new Error('font')
      return res.arrayBuffer()
    })
    .then(toBase64)
    .catch((error) => {
      fontPromise = null
      throw error
    })
  return fontPromise
}

function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function W07QuotePage() {
  const { caseNo } = useParams()
  const { person } = useSession()
  const personId = person?.id ?? null
  // 讀到的結果連同它屬於哪個案件、哪個身分一起存；換案件或換身分時舊結果自動不算數（顯示載入中）
  const key = `${caseNo}|${personId}`
  const [entry, setEntry] = useState({ key: null, error: null, body: null })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)

  const fetchBody = useCallback(
    () => (supabase ? loadQuote({ client: supabase, caseNo }) : Promise.resolve({ ok: false, error: '尚未連上資料庫，請檢查設定' })),
    [caseNo],
  )
  const store = (result) => setEntry({ key, error: result.ok ? null : result.error, body: result.ok ? result.data : null })

  // 案件或身分（DEMO-02）改變就重讀
  useEffect(() => {
    let active = true
    fetchBody().then((result) => {
      if (!active) return
      setEntry({ key, error: result.ok ? null : result.error, body: result.ok ? result.data : null })
      setMessage(null)
    })
    return () => {
      active = false
    }
  }, [fetchBody, key, personId])

  const loading = entry.key !== key
  const body = loading ? null : entry.body
  const error = loading ? null : entry.error
  const view = body ? buildW07({ body, busy }) : null

  async function act(run, doneText) {
    setBusy(true)
    setMessage(null)
    let result
    try {
      result = await run()
    } catch {
      result = { ok: false, error: '處理失敗，請稍後再試' }
    }
    setBusy(false)
    setMessage(result.ok ? { kind: 'success', text: doneText(result) } : { kind: result.sent ? 'partial' : 'error', text: result.error })
    store(await fetchBody()) // 成功或失敗都重讀，畫面才是最新的（寄信結果不明時，重讀後寄出鈕會鎖住）
  }

  // APV-01、APV-05：送核（後端先掃描）
  const onSubmit = () => act(() => submitQuote({ client: supabase, caseNo, quoteId: body.quote.id }), () => '已送核，等待核准。')

  // QUOTE-06、FLOW-03：寄出＝帶入單號 → 產生並存檔 → 經寄信出口寄出
  const onSend = () =>
    act(
      async () => sendQuote({ client: supabase, caseNo, quoteId: body.quote.id, fontBase64: view.send.resume ? null : await loadFont(), resume: view.send.resume }),
      (r) => `報價單 ${r.data.quote?.quote_no ?? ''} 已寄出（測試信箱模式：實際寄到組內測試信箱）。`,
    )

  // 已寄出：下載存好的檔；還沒寄出：用畫面上的資料當場產生預覽檔（TECH-02）
  async function onDownload(kind) {
    setMessage(null)
    try {
      if (view.downloads.stored) {
        const r = await downloadStored({ client: supabase, path: view.downloads[kind] })
        if (!r.ok) return setMessage({ kind: 'error', text: r.error })
        return saveBlob(r.blob, view.downloads[kind].split('/').pop())
      }
      const data = body.document.data
      const blob = await previewFile({ data, kind, fontBase64: kind === 'pdf' ? await loadFont() : undefined })
      saveBlob(blob, `${data.quote_no ?? `報價單預覽-${caseNo}`}.${kind}`)
    } catch {
      setMessage({ kind: 'error', text: '檔案產生不了，請稍後再試' })
    }
  }

  const subtitle = body ? `${body.case.customer_name ?? ''}　${body.case.case_no}　${body.case.stage ?? ''}` : `案件 ${caseNo}`

  return (
    <PageFrame page="w07" title="報價單" subtitle={subtitle}>
      {loading && <p role="status">載入中…</p>}
      {error && (
        <div className="cd-notice" role="alert">
          <p>{error}</p>
        </div>
      )}
      {view && <W07View view={view} busy={busy} message={message} onSubmit={onSubmit} onSend={onSend} onDownload={onDownload} />}
    </PageFrame>
  )
}
