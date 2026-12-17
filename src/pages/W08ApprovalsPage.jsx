// W08 核准匣（負責：Hsuan；步驟 5-d，T-13）。
// 規則：APV-01～APV-06、APV-08、CORE-02、CORE-03、PERM-01、PERM-02、DEMO-02、NFR-06
// 業務主管：待核清單與明細；總經理：「待我加核」「代核」兩個頁籤；手機：清單 → 明細 → 完成。
// 業務進不了這一頁（路由守門在 src/App.jsx）。誰能核准由資料庫檢查（decide_quote），這裡只負責顯示與呼叫。
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import PageFrame from '../components/PageFrame.jsx'
import { decideQuote, loadW08 } from '../features/calc/api.js'
import W08View from '../features/calc/W08View.jsx'
import { buildW08, decisionDone } from '../features/calc/w08-view.js'
import { supabase } from '../lib/supabase.js'
import { useSession } from '../lib/session.js'

const LOADING = { loading: true, error: null }

export default function W08ApprovalsPage() {
  const { role, person } = useSession()
  const [params, setParams] = useSearchParams()
  // 讀到的結果連同它屬於哪個身分一起存；換身分時舊結果自動不算數（顯示載入中）
  const personId = person?.id ?? null
  const [entry, setEntry] = useState({ key: undefined })
  const [tab, setTab] = useState('add')
  const [pickedId, setPickedId] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const [done, setDone] = useState(null)

  // 手機版用網址的 ?quote= 記住目前看的那一筆，重新整理也在同一筆（不動路由表）
  const mobileId = params.get('quote')

  const fetchData = useCallback(
    () => (supabase ? loadW08({ client: supabase }) : Promise.resolve({ ok: false, error: '尚未連上資料庫，請檢查設定' })),
    [],
  )
  const toEntry = (result) => (result.ok ? { key: personId, error: null, ...result } : { key: personId, error: result.error })

  // 換身分（DEMO-02）或第一次進來都重讀，讀到的是目前身分、目前公司的資料（PERM-02）
  useEffect(() => {
    let active = true
    fetchData().then((result) => {
      if (!active) return
      setEntry(result.ok ? { key: personId, error: null, ...result } : { key: personId, error: result.error })
      setDone(null)
      setMessage(null)
    })
    return () => {
      active = false
    }
  }, [fetchData, personId])
  const data = entry.key === personId ? entry : LOADING

  const view = useMemo(
    () => (data.loading || data.error ? { tabs: null, rows: [] } : buildW08({ role, tab, quotes: data.quotes, approvals: data.approvals, cases: data.cases, people: data.people })),
    [data, role, tab],
  )

  async function onDecide(quoteId, decision, reason) {
    setBusy(true)
    setMessage(null)
    const result = await decideQuote({ client: supabase, quoteId, decision, reason })
    setBusy(false)
    if (result.ok) {
      setDone(decisionDone(result.result, decision))
      setParams({})
      setPickedId(null)
    } else {
      setMessage({ kind: 'error', text: result.error })
    }
    setEntry(toEntry(await fetchData())) // 成功或被拒都重讀，畫面才是最新的
  }

  const waiting = view.rows.length
  const subtitle = role === 'gm' ? '待我加核與代核' : data.loading ? '' : `等我核准 ${waiting} 筆`

  return (
    <PageFrame page="w08" title="核准匣" subtitle={subtitle}>
      <W08View
        role={role}
        loading={data.loading}
        error={data.error}
        tabs={view.tabs}
        rows={view.rows}
        selectedId={mobileId ?? pickedId}
        mobileDetail={Boolean(mobileId)}
        busy={busy}
        message={message}
        done={done}
        onSelect={(id, fromMobile) => {
          setMessage(null)
          if (fromMobile) setParams({ quote: id })
          else setPickedId(id)
        }}
        onBack={() => setParams({})}
        onTab={(key) => {
          setTab(key)
          setPickedId(null)
          setMessage(null)
        }}
        onDecide={onDecide}
        onDoneClose={() => setDone(null)}
      />
    </PageFrame>
  )
}
