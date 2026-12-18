// W06 報價試算（負責：Hsuan；步驟 5-d，T-12）。
// 規則：CALC-06、CALC-07、CALC-09、QUOTE-02、APV-05、PERM-03、CORE-03、TECH-02
// 這一頁讀存好的資料、把按鈕接到後端函式 calc；金額、毛利率、核准層級都由後端算，畫面只顯示（CORE-03）。
// 畫面是 Carolyn 產出的 W06View（只收 props）；網址帶案件編號（#/cases/案件編號/calc），用 useParams() 讀。
// 沒有送核按鈕：送核在步驟 6 的 W07。
import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import CaseHead from '../components/CaseHead.jsx'
import PageFrame from '../components/PageFrame.jsx'
import { callCalc, loadW06 } from '../features/calc/api.js'
import W06View from '../features/calc/W06View.jsx'
import { supabase } from '../lib/supabase.js'
import { useSession } from '../lib/session.js'

// 按鈕成功後的白話訊息（後端的錯誤原因另外原文顯示）
const DONE_TEXT = {
  run: '已重新試算。',
  reprice: '已套用改價，這一版需要重新送核。',
  restore: '已恢復成建議報價，這一版需要重新送核。',
  add_item: '已新增手動項目並重新試算。',
  remove_item: '已刪除手動項目並重新試算。',
}

export default function W06CalcPage() {
  const { caseNo } = useParams()
  const { person } = useSession()
  const personId = person?.id ?? null
  // 讀到的結果連同它屬於哪個案件、哪個身分一起存；換案件或換身分時舊結果自動不算數（顯示載入中）
  const key = `${caseNo}|${personId}`
  const [entry, setEntry] = useState({ key: null, error: null, view: null })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)

  const fetchView = useCallback(
    () => (supabase ? loadW06({ client: supabase, caseNo, whoPersonId: personId }) : Promise.resolve({ ok: false, error: '尚未連上資料庫，請檢查設定' })),
    [caseNo, personId],
  )
  const store = (result) => setEntry({ key, error: result.ok ? null : result.error, view: result.ok ? result.view : null })

  // 案件或身分（DEMO-02）改變就重讀
  useEffect(() => {
    let active = true
    fetchView().then((result) => {
      if (!active) return
      setEntry({ key, error: result.ok ? null : result.error, view: result.ok ? result.view : null })
      setMessage(null)
    })
    return () => {
      active = false
    }
  }, [fetchView, key])

  async function act(kind, body) {
    setBusy(true)
    setMessage(null)
    const result = await callCalc(supabase, { ...body, case_no: caseNo })
    setBusy(false)
    setMessage(result.ok ? { kind: 'success', text: DONE_TEXT[kind] } : { kind: 'error', text: result.error })
    store(await fetchView()) // 成功或失敗都重讀，畫面才是最新的
  }

  const loading = entry.key !== key
  const view = loading ? null : entry.view
  const error = loading ? null : entry.error
  const subtitle = view ? `${view.case.customer_name}　${view.case.case_no}　${view.case.stage}` : `案件 ${caseNo}`

  return (
    <PageFrame page="w06" title="報價試算" subtitle={subtitle}>
      {loading && <p role="status">載入中…</p>}
      {error && (
        <div className="cd-notice" role="alert">
          <p>{error}</p>
        </div>
      )}
      {view && (
        <CaseHead
          caseNo={view.case.case_no}
          stage={view.case.stage}
          current="w06"
          locked={view.requirement.calc_locked}
          meta={
            <span>
              負責業務 {view.case.owner_name ?? '尚未指派'}｜產業設定：{view.case.config_label ?? '—'}
            </span>
          }
        />
      )}
      {view && (
        <W06View
          view={view}
          busy={busy}
          message={message}
          onRun={() => act('run', { action: 'run' })}
          onReprice={(price, reason) => act('reprice', { action: 'reprice', price, reason })}
          // 恢復建議報價：用後端存好的建議報價（CALC-07），畫面不自己算
          onRestore={() => {
            const price = view.calc?.suggested_price
            if (price === null || price === undefined) return setMessage({ kind: 'error', text: '沒有可恢復的建議報價，請先重新試算' })
            return act('restore', { action: 'reprice', price, reason: null })
          }}
          onAddItem={(name, amount) => act('add_item', { action: 'add_item', name, amount })}
          onRemoveItem={(key) => act('remove_item', { action: 'remove_item', item_key: key })}
        />
      )}
    </PageFrame>
  )
}
