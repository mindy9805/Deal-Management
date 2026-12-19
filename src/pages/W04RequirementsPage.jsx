// W04 需求單確認（負責：Mindy；步驟 3 里程碑 3-d，T-7、T-8）。
// 規則：REQ-01～REQ-14、LEAD-01、LEAD-02、FLOW-03、STG-01～STG-03、PERM-02、PERM-03、CORE-01、CORE-03
// 這一頁讀後端存好的需求單、把按鈕接到後端函式 requirement 與資料庫函式 confirm_requirement；
// 值、衝突、判定都由後端算好，畫面只顯示、不換算（CORE-03）。
// 網址帶案件編號（#/cases/案件編號/requirements），用 useParams() 讀。
// 流程（REQ-11、FLOW-03）：改欄位 → 儲存修改（產生新版本、回到待確認、試算鎖住）→ 確認需求單（解鎖試算）。
import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import Button from '../components/Button.jsx'
import CaseHead from '../components/CaseHead.jsx'
import PageFrame from '../components/PageFrame.jsx'
import { StatusTag } from '../components/StatusTag.jsx'
import CheckPanel from '../features/requirements/CheckPanel.jsx'
import ConflictList from '../features/requirements/ConflictList.jsx'
import { confirmVersion, loadW04, refreshRequirement, saveChanges } from '../features/requirements/data.js'
import FieldTable from '../features/requirements/FieldTable.jsx'
import HistoryPanel from '../features/requirements/HistoryPanel.jsx'
import StageMarks from '../features/quote/StageMarks.jsx'
import { changesFrom } from '../features/requirements/view-core.js'
import { supabase } from '../lib/supabase.js'
import { useSession } from '../lib/session.js'

// 換案件或換身分（DEMO-02）時，整個重新開始：編輯中的字、訊息、版本都不帶過去
export default function W04RequirementsPage() {
  const { caseNo } = useParams()
  const { person } = useSession()
  return <W04Screen key={`${caseNo}|${person?.id ?? ''}`} caseNo={caseNo} />
}

function W04Screen({ caseNo }) {
  const { person, role } = useSession()
  const personId = person?.id ?? null
  const [versionNo, setVersionNo] = useState(null) // 空的＝最新版
  const [tick, setTick] = useState(0) // 加一就重新讀
  const [entry, setEntry] = useState({ key: null, error: null, view: null })
  const [edits, setEdits] = useState({}) // { 欄位代碼: 業務打的字 }，還沒儲存
  const [busy, setBusy] = useState(null) // 正在做什麼（文字）
  const [message, setMessage] = useState(null)
  const key = `${versionNo ?? 'latest'}|${tick}`

  useEffect(() => {
    let active = true
    const run = supabase
      ? loadW04({ client: supabase, caseNo, versionNo, whoPersonId: personId, role })
      : Promise.resolve({ ok: false, error: '尚未連上資料庫，請檢查設定' })
    run.then((result) => {
      if (active) setEntry({ key, error: result.ok ? null : result.error, view: result.ok ? result.view : null })
    })
    return () => {
      active = false
    }
  }, [key, caseNo, versionNo, personId, role])

  const view = entry.view
  const loading = entry.key !== key
  const rows = useMemo(() => (view?.groups ?? []).flatMap((g) => g.rows), [view])
  const changes = useMemo(() => changesFrom(rows, edits), [rows, edits])
  const reload = () => setTick((t) => t + 1)

  // 一次只做一件事；做完不管成功失敗都重讀，畫面才是最新的
  async function act(label, job) {
    setBusy(label)
    setMessage(null)
    const result = await job()
    setBusy(null)
    setMessage(result.ok ? { kind: 'success', text: result.text } : { kind: 'danger', text: result.error })
    if (result.ok || /新版本/.test(result.error ?? '')) setEdits({}) // 版本過期時，打的字是對舊版本改的，不帶到新版本
    reload()
  }

  const onSave = () =>
    act('正在儲存…', async () => {
      const r = await saveChanges({ client: supabase, caseNo, versionNo: view.version.version_no, changes })
      if (!r.ok) return r
      return { ok: true, text: r.data.created === false ? '內容沒有改變，沒有產生新版本。' : `已儲存，產生新版本 v${r.data.version_no}，狀態是待確認，試算先鎖住；確認後才能試算。` }
    })

  const onConfirm = () =>
    act('正在確認…', async () => {
      const r = await confirmVersion({ client: supabase, versionId: view.version.id })
      return r.ok ? { ok: true, text: `已確認 v${r.result.version_no}。` } : r
    })

  const onRefresh = () =>
    act('正在整理素材，可能要一分鐘…', async () => {
      const r = await refreshRequirement({ client: supabase, caseNo })
      if (!r.ok) return r
      return { ok: true, text: r.data.created === false ? '素材與設定都沒有變，沒有產生新版本。' : `已重新整理，產生新版本 v${r.data.version_no}，狀態是待確認。` }
    })

  const subtitle = view ? `${view.case.customer_name}　${view.case.case_no}　${view.case.stage}` : `案件 ${caseNo}`
  const editing = changes.length > 0

  return (
    <PageFrame page="w04" title="需求單確認" subtitle={subtitle}>
      {!view && loading && <p role="status">載入中…</p>}
      {!view && !loading && entry.error && (
        <div className="cd-notice" role="alert">
          <p>{entry.error}</p>
        </div>
      )}
      {view && (
        <div className="app-stack" aria-busy={loading || busy !== null} data-rule="REQ-01～REQ-14、LEAD-01、LEAD-02、PERM-03">
          <CaseHead
            caseNo={view.case.case_no}
            stage={view.case.stage}
            current="w04"
            locked={view.lock.locked}
            meta={
              <div className="app-row">
                {view.suspicious && (
                  <>
                    <StatusTag kind="danger" data-rule="SEC-02">
                      {view.suspicious.text}
                    </StatusTag>
                    ｜
                  </>
                )}
                負責業務 {view.case.owner_name ?? '尚未指派'}｜產業設定：{view.configLabel ?? '—'}｜來源素材 {view.materialCount} 份
                {view.state === 'ok' && (
                  <>
                    ｜
                    <div className="cd-field app-row">
                      <label htmlFor="w04-version">版本：</label>
                      <select
                        id="w04-version"
                        className="cd-select"
                        value={view.version.version_no}
                        disabled={busy !== null}
                        onChange={(e) => {
                          setEdits({})
                          setMessage(null)
                          setVersionNo(Number(e.target.value))
                        }}
                      >
                        {view.versionOptions.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                )}
              </div>
            }
          />

          {busy && (
            <div className="cd-notice" role="status">
              <p>{busy}</p>
            </div>
          )}
          {message && (
            <div className="cd-notice" role={message.kind === 'danger' ? 'alert' : 'status'}>
              <p>{message.text}</p>
            </div>
          )}

          {view.state === 'empty' && (
            <div className="cd-notice app-stack-sm" data-rule="REQ-01">
              <p>素材還沒整理，這個案件還沒有需求單。</p>
              {view.canBuild ? (
                <div className="app-row">
                  <Button kind="primary" disabled={busy !== null} onClick={onRefresh}>
                    整理需求單
                  </Button>
                </div>
              ) : (
                view.readOnlyReason && <p className="app-muted">{view.readOnlyReason}</p>
              )}
              {/* STG-02：任何階段都能結案，還沒整理需求單的案件也要能結（權限照樣由 StageMarks 與後端判斷） */}
              <StageMarks caseNo={view.case.case_no} showHistory={false} onChanged={reload} />
            </div>
          )}

          {view.state === 'no_config' && (
            <div className="cd-notice" role="alert" data-rule="CORE-01">
              <p>找不到這個案件用的產業設定檔，請總經理到 W10 確認。</p>
            </div>
          )}

          {view.state === 'ok' && (
            <div className="app-grid-4">
              <div className="app-stack app-span-3">
                <section className="app-stack-sm" aria-labelledby="w04-req">
                  <div className="app-row">
                    <h3 id="w04-req" className="app-h2">
                      需求單
                    </h3>
                    <StatusTag kind={view.version.status === 'confirmed' ? 'success' : 'info'}>{view.version.status === 'confirmed' ? '已確認' : '待確認'}</StatusTag>
                    <span className="app-sm app-muted" data-rule="REQ-12">
                      欄位與分組讀產業設定檔「需求欄位」
                    </span>
                  </div>
                  <FieldTable groups={view.groups} edits={edits} onEdit={(code, text) => setEdits((e) => ({ ...e, [code]: text }))} disabled={!view.canEdit || busy !== null} />
                </section>
                <div className="app-row" data-rule="REQ-11、FLOW-03">
                  {view.canEdit && (
                    <Button disabled={!editing || busy !== null} onClick={onSave}>
                      儲存修改{editing ? `（${changes.length} 欄）` : ''}
                    </Button>
                  )}
                  {view.canConfirm && (
                    <Button kind="primary" disabled={editing || busy !== null} onClick={onConfirm}>
                      確認需求單 v{view.version.version_no}
                    </Button>
                  )}
                  {view.canBuild && (
                    <Button disabled={busy !== null} onClick={onRefresh}>
                      重新整理需求單
                    </Button>
                  )}
                  <span className="app-sm app-muted" data-rule="REQ-11">
                    {view.confirmedText}
                    {view.canConfirm ? (editing ? '；有修改還沒儲存，先儲存才能確認' : '；確認後解鎖報價試算，記錄確認人、時間、版本') : ''}
                  </span>
                </div>
                {view.readOnlyReason && (
                  <p className="app-sm app-muted" data-rule="PERM-03">
                    {view.readOnlyReason}
                  </p>
                )}
              </div>
              <div className="app-stack">
                <CheckPanel check={view.check} lock={view.lock} />
                <ConflictList conflicts={view.conflicts} />
                <HistoryPanel history={view.history}>
                  {/* STG-01～STG-03：階段標記與結案（未成交）；標記或結案後重讀，異動紀錄與案件頁首才會跟著更新 */}
                  <StageMarks caseNo={view.case.case_no} showHistory={false} onChanged={reload} />
                </HistoryPanel>
              </div>
            </div>
          )}
        </div>
      )}
    </PageFrame>
  )
}
