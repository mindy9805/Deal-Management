// W10「產業設定檔」頁籤（mockup wf10、wf10g、wf10x1；CORE-01、CALC-04、CALC-09、PERM-04、STG-05；1-d，T-9）。
// 業務主管匯入 xlsx → 後端函式 config-import 依序檢查 → 通過才生效；有錯沿用舊版並列出錯誤（INV-10）。
// 試算參數有變動時要總經理覆核（PERM-04），覆核走資料庫函式 review_industry_config。
// 畫面只顯示後端和資料庫的結果，不自己判斷狀態（CORE-03）。
import { useState } from 'react'
import Button from '../../components/Button.jsx'
import DataTable from '../../components/DataTable.jsx'
import Modal from '../../components/Modal.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'
import { dateTime } from '../../lib/format.js'
import { supabase } from '../../lib/supabase.js'
import { useSession } from '../../lib/session.js'
import {
  STATUS_INFO, configFileLabel, configNameNote, errorRows, importSummary, paramRows, pendingFor, stepResult, validateRejectNote,
  versionLabel, versionNote,
} from './configs-core.js'
import { readableError, useRows } from './data.js'
import { uploadImport } from './import-api.js'
import { Field, Loading, Notice } from './ui.jsx'

const VERSION_FIELDS =
  'id, config_name, version_no, status, check_result, param_changes, imported_at, reviewed_at, review_note, ' +
  'importer:people!industry_configs_imported_by_person_id_fkey(name)'

export default function ConfigsTab() {
  const { client, role } = useSession()
  const isGm = role === 'gm'
  const company = useRows(() => supabase.from('clients').select('config_file').eq('code', client.code), client.code)
  // PERM-02：列級權限只給看自己公司的版本；這裡再加條件只是讓查詢清楚
  const versions = useRows(
    () => supabase.from('industry_configs').select(VERSION_FIELDS).eq('client_code', client.code).order('imported_at', { ascending: false }),
    client.code,
  )
  const [file, setFile] = useState(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null) // 最近一次匯入的結果
  const [uploadError, setUploadError] = useState(null)
  const [rejecting, setRejecting] = useState(null) // 要退回的版本
  const [rejectNote, setRejectNote] = useState('')
  const [rejectError, setRejectError] = useState(null)
  const [reviewMsg, setReviewMsg] = useState(null)
  const [reviewError, setReviewError] = useState(null)

  const rows = versions.rows ?? []
  const usedFile = configFileLabel(company.rows?.[0]?.config_file) // CORE-01：帶不帶 .xlsx 都顯示成一個 .xlsx
  const pending = pendingFor(rows)
  const activeNo = (name) => rows.find((v) => v.config_name === name && v.status === 'active')?.version_no ?? null

  // PERM-04：只有業務主管能匯入；後端函式會再確認一次
  async function runImport() {
    if (!file) return
    setBusy(true)
    setUploadError(null)
    setResult(null)
    setReviewMsg(null)
    const { data, error } = await uploadImport('config', file)
    setBusy(false)
    if (error) {
      setUploadError(error)
      return
    }
    setResult(data)
    versions.reload()
  }

  // PERM-04：總經理覆核；資料庫函式確認是同公司的總經理、版本還在等覆核
  async function review(version, approve, note) {
    setBusy(true)
    setReviewError(null)
    setResult(null) // 覆核後匯入當時的說明已經過時
    const { error } = await supabase.rpc('review_industry_config', { p_id: version.id, p_approve: approve, p_note: note ?? null })
    setBusy(false)
    if (error) {
      const message = readableError(error)
      if (approve) setReviewError(message)
      else setRejectError(message)
      return
    }
    setRejecting(null)
    setReviewMsg(
      approve
        ? `${version.config_name} ${versionLabel(version.version_no)}已生效。`
        : `${version.config_name} ${versionLabel(version.version_no)}已退回，生效的版本不變。`,
    )
    versions.reload()
  }

  function openReject(version) {
    setRejecting(version)
    setRejectNote('')
    setRejectError(null)
  }

  function confirmReject() {
    const message = validateRejectNote(rejectNote)
    if (message) {
      setRejectError(message)
      return
    }
    review(rejecting, false, rejectNote.trim())
  }

  const summary = result && importSummary(result, activeNo(result.config_name))
  const nameNote = result && configNameNote(result.config_name, result.used_config_name)

  return (
    <div className="app-stack" data-rule="CORE-01、CALC-04、PERM-04">
      <section className="app-stack-sm" aria-labelledby="w10-versions">
        <h2 id="w10-versions" className="app-h2">
          產業設定檔版本
        </h2>
        {usedFile && (
          <p className="app-sm app-muted" data-rule="CORE-01">
            貴公司報價試算使用的設定檔：{usedFile}
          </p>
        )}
        {versions.error && <Notice kind="danger" label="讀取失敗">{versions.error}</Notice>}
        {versions.loading ? (
          <Loading />
        ) : rows.length === 0 ? (
          <div className="cd-empty">還沒有匯入過產業設定檔。</div>
        ) : (
          <DataTable
            caption="產業設定檔版本"
            columns={['設定檔', '版本', '狀態', '匯入人', '匯入時間', '說明']}
            rows={rows.map((v) => ({
              key: v.id,
              className: result && v.id === result.id ? 'app-row-new' : undefined,
              cells: [
                v.config_name,
                versionLabel(v.version_no),
                <StatusTag key="s" kind={STATUS_INFO[v.status].kind}>
                  {STATUS_INFO[v.status].label}
                </StatusTag>,
                v.importer?.name ?? '',
                dateTime(v.imported_at),
                versionNote(v),
              ],
            }))}
          />
        )}
      </section>

      {!isGm && (
        <div className="app-grid-2">
          <section className="app-upload" aria-label="匯入新版" data-rule="PERM-04、CORE-01">
            <label htmlFor="w10-cfg">匯入產業設定檔（.xlsx）</label>
            <input id="w10-cfg" type="file" accept=".xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <div className="app-row">
              <Button kind="primary" onClick={runImport} disabled={!file || busy}>
                {busy ? '檢查中…' : '匯入並檢查'}
              </Button>
            </div>
          </section>
          <p className="app-sm app-muted" data-rule="CORE-01、CALC-04">
            檔名就是設定名稱（例如 {usedFile ?? '設定檔名稱.xlsx'}）。匯入後依序檢查結構、公式；通過才生效，有錯就沿用舊版並列出分頁、列號與原因。試算參數有變動時要總經理覆核才生效。
          </p>
        </div>
      )}

      {uploadError && <Notice kind="danger" label="沒有匯入">{uploadError}</Notice>}
      {summary && <Notice kind={summary.kind} label={summary.label}>{summary.text}</Notice>}
      {nameNote && <Notice kind="warning" label="檔名不同">{nameNote}</Notice>}

      {result && result.status === 'failed' && (
        // CALC-09、FLOW-01：設定檔錯誤列出分頁、列號、欄位、原因、建議（mockup wf10x1）
        <section className="cd-notice app-stack-sm" aria-label="設定檔錯誤" data-rule="CORE-01、CALC-09">
          <StatusTag kind="danger">設定檔錯誤</StatusTag>
          <DataTable caption="設定檔錯誤" columns={['分頁', '列號', '欄位', '原因', '建議']} rows={errorRows(result.errors)} />
        </section>
      )}

      {result && result.status !== 'failed' && (
        <section className="app-stack-sm" aria-labelledby="w10-check" data-rule="CORE-01、CALC-04、CALC-05">
          <h2 id="w10-check" className="app-h2">
            {versionLabel(result.version_no)}檢查結果
          </h2>
          <DataTable
            caption={`${versionLabel(result.version_no)}檢查結果`}
            columns={['步驟', '結果', '說明']}
            rows={result.check_result.steps.map((s) => {
              const r = stepResult(s, result.status)
              return {
                key: s.key,
                cells: [
                  s.label,
                  <StatusTag key="r" kind={r.kind}>
                    {r.label}
                  </StatusTag>,
                  s.note ?? '',
                ],
              }
            })}
          />
        </section>
      )}

      {reviewMsg && <Notice kind="success" label="已覆核">{reviewMsg}</Notice>}
      {reviewError && <Notice kind="danger" label="沒有覆核">{reviewError}</Notice>}

      {pending.map((p) => {
        const current = activeNo(p.config_name)
        return (
          <section key={p.id} className="cd-card app-stack-sm" aria-labelledby={`w10-review-${p.id}`} data-rule="PERM-04">
            <h2 id={`w10-review-${p.id}`} className="app-h2">
              {isGm ? '總經理覆核' : '等總經理覆核'}：{p.config_name} {versionLabel(p.version_no)}
            </h2>
            <DataTable
              caption="試算參數變動"
              columns={['參數', `生效版（${current ? versionLabel(current) : '無'}）`, versionLabel(p.version_no)]}
              rows={paramRows(p.param_changes ?? [])}
            />
            {isGm ? (
              <div className="app-row">
                <Button kind="primary" onClick={() => review(p, true)} disabled={busy}>
                  覆核通過，{versionLabel(p.version_no)}生效
                </Button>
                <Button onClick={() => openReject(p)} disabled={busy}>
                  退回（附原因）
                </Button>
              </div>
            ) : (
              <p className="app-sm app-muted">總經理覆核通過前，報價試算仍用目前生效的版本。</p>
            )}
          </section>
        )
      })}
      {isGm && !versions.loading && pending.length === 0 && <div className="cd-empty">目前沒有要覆核的試算參數變動。</div>}

      {!isGm && (
        <Notice kind="info" label="舊案匯入">
          上線時把案件追蹤表的既有案件一次匯入，每筆補一筆「系統匯入」異動紀錄。只做一次，不做成畫面。
        </Notice>
      )}

      <Modal
        open={rejecting !== null}
        title="退回試算參數變動"
        onClose={() => setRejecting(null)}
        footer={
          <Button kind="danger" onClick={confirmReject} disabled={busy}>
            確定退回
          </Button>
        }
      >
        {rejecting && (
          <div className="app-stack-sm">
            <p>
              退回 {rejecting.config_name} {versionLabel(rejecting.version_no)}；生效的版本不變。
            </p>
            <Field id="reject-note" label="退回原因（業務主管會看到）">
              <textarea
                id="reject-note"
                className="cd-input"
                rows={3}
                value={rejectNote}
                onChange={(e) => setRejectNote(e.target.value)}
                aria-invalid={!!rejectError}
              />
            </Field>
            {rejectError && <Notice kind="danger" label="沒有退回">{rejectError}</Notice>}
          </div>
        )}
      </Modal>
    </div>
  )
}
