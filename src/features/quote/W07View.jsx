/* W07 報價單：畫面元件（只負責呈現；步驟 6-c，T-8）
   規則：QUOTE-01～QUOTE-06、APV-01、APV-05、APV-08、FLOW-03、FUP-08、SEC-04、STG-01、PERM-03、CORE-03、DEMO-01
   - 版面照 mockup w07（業務版 wf07；主管、總經理唯讀版 wf07s、wf07g）。
   - 資料與動作都從 props 進來（view 由 w07-view.js 的 buildW07 產生）；不連資料庫、不讀網址。
   - 報價單預覽只放客戶看得到的欄位（QUOTE-01）；金額、日期、單號一律顯示 props 的值，不估、不算、不改（CORE-03）。 */
import { useState } from 'react'
import Button from '../../components/Button.jsx'
import DataTable from '../../components/DataTable.jsx'
import Icon from '../../components/Icon.jsx'
import Modal from '../../components/Modal.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'
import Tabs from '../../components/Tabs.jsx'
import { money } from '../../lib/format.js'
import { pathOf } from '../../lib/roles.js'

// STG-01：案件階段（W04～W07 共用的案件頁首，照 mockup case.js）
const STAGES = ['可行性評估', '提案', '範圍確認', '議價', '簽約']
const CASE_TABS = [
  { page: 'w04', label: '需求單（W04）' },
  { page: 'w05', label: '追問信（W05）' },
  { page: 'w06', label: '報價試算（W06）' },
  { page: 'w07', label: '報價單（W07）' },
]
const EMPTY = '—'
const show = (v) => (v === null || v === undefined || v === '' ? EMPTY : v)

function CaseHead({ head }) {
  return (
    <div className="app-casehead" data-rule="STG-01">
      <div className="app-row-between">
        <div className="app-row">
          <StatusTag kind={head.status_kind}>{`第 ${head.version_no} 版 ${head.status_label}`}</StatusTag>
        </div>
        <ol className="app-stagebar" aria-label="案件階段">
          {STAGES.map((s) => (
            <li key={s}>
              <span className="cd-stage" aria-current={s === head.stage ? 'step' : undefined}>
                {s}
              </span>
            </li>
          ))}
        </ol>
      </div>
      <div className="app-meta">
        負責業務 {show(head.owner_name)}｜報價單號 {head.quote_no}
        {head.level_label ? `｜核准層級：${head.level_label}` : ''}
      </div>
      <Tabs items={CASE_TABS.map((t) => ({ key: t.page, label: t.label, selected: t.page === 'w07', to: pathOf(t.page, { caseNo: head.case_no }) }))} />
    </div>
  )
}

// QUOTE-01：對外報價單預覽。順序照範本：標題、抬頭、基本資料、項目明細、金額、範圍包含、範圍不包含、備註
function QuotePreview({ data }) {
  const pending = (v) => (v ? v : '寄出時帶入')
  return (
    <div className="cd-quote app-quote-doc" data-customer-facing="true" data-rule="QUOTE-01～QUOTE-06、APV-08">
      <h3>報價單</h3>
      <div className="app-sm app-stack-sm">
        <p>
          <strong>{show(data.company?.name)}</strong>
        </p>
        <p data-rule="QUOTE-05、APV-08">
          報價單號 {pending(data.quote_no)}｜報價日 {pending(data.quote_date)}｜有效期限 {data.valid_until ? data.valid_until : `寄出日起 ${data.valid_days} 天`}
        </p>
        <p>
          客戶 {show(data.customer?.name)}｜窗口 {show(data.customer?.contact_name)}
          {data.customer?.contact_email ? `（${data.customer.contact_email}）` : ''}
        </p>
        <p>
          負責業務 {show(data.owner?.name)}
          {data.owner?.email ? `（${data.owner.email}）` : ''}
        </p>
      </div>

      <DataTable
        caption="項目明細"
        columns={['項目明細']}
        rows={data.items.length ? data.items.map((it, i) => ({ key: `i-${i}`, cells: [it.name] })) : [{ key: 'none', cells: ['（無）'] }]}
      />

      {data.monthly && (
        <DataTable
          caption="每月費用"
          rowHeader
          columns={[{ label: '月費制' }, { label: '新台幣（元）', money: true }]}
          data-rule="APV-03"
          rows={[
            { key: 'fee', cells: ['每月費用', <span key="v" className="app-num">{money(data.monthly.monthly_fee)}</span>] },
            { key: 'months', cells: ['合約月數', <span key="v" className="app-num">{`${data.monthly.months} 個月`}</span>] },
            { key: 'setup', cells: ['前置費', <span key="v" className="app-num">{money(data.monthly.setup_fee)}</span>] },
          ]}
        />
      )}

      <DataTable
        caption="金額"
        rowHeader
        columns={[{ label: '金額' }, { label: '新台幣（元）', money: true }]}
        rows={[
          { key: 'net', cells: ['未稅', <span key="v" className="app-num">{money(data.price_net)}</span>] },
          { key: 'tax', cells: [show(data.tax_label), <span key="v" className="app-num">{money(data.tax)}</span>] },
          { key: 'gross', cells: [<strong key="l">含稅總價</strong>, <span key="v" className="app-num app-quote-total">{money(data.gross)}</span>] },
        ]}
      />

      <DataTable
        caption="服務範圍"
        columns={['服務範圍', '']}
        rows={[
          { key: 'in-h', className: 'app-group', cells: ['包含', ''] },
          ...(data.scope_included.length ? data.scope_included.map((t, i) => ({ key: `in-${i}`, cells: [t, '包含'] })) : [{ key: 'in-none', cells: ['（無）', ''] }]),
          { key: 'ex-h', className: 'app-group', cells: ['不包含', ''] },
          ...(data.scope_excluded.length ? data.scope_excluded.map((t, i) => ({ key: `ex-${i}`, cells: [t, '不包含'] })) : [{ key: 'ex-none', cells: ['（無）', ''] }]),
        ]}
      />

      {data.note && <p className="app-sm">備註：{data.note}</p>}
    </div>
  )
}

function ScanCard({ scan }) {
  return (
    <section className="cd-card app-stack-sm" aria-labelledby="w07-scan" data-rule="QUOTE-01、SEC-04">
      <h3 id="w07-scan" className="app-h3">
        寄前自動掃描
      </h3>
      {scan.state === 'hidden' && <p className="app-sm app-muted">掃描結果只有負責業務看得到。</p>}
      {scan.state === 'ok' && (
        <ul className="app-plain-list">
          <li>
            <StatusTag kind="success">沒有內部用詞（成本、管理費、毛利、底價、議價、核准層級）</StatusTag>
          </li>
          <li>
            <StatusTag kind="success">沒有試算的內部金額</StatusTag>
          </li>
          <li>
            <StatusTag kind="success">沒有其他案件的客戶名稱、編號或金額</StatusTag>
          </li>
        </ul>
      )}
      {scan.state === 'fail' && (
        <>
          <ul className="app-plain-list" role="alert">
            {scan.items.map((m, i) => (
              <li key={i}>
                <StatusTag kind="danger">{m}</StatusTag>
              </li>
            ))}
          </ul>
          <p className="app-sm">掃描沒過，送核與寄出都停用。請回報價試算畫面修改項目名稱，或通知系統管理員。</p>
        </>
      )}
      <p className="app-sm app-muted">報價單每一欄和報價信都會掃描；按寄出時系統會再掃一次。</p>
    </section>
  )
}

function SendConfirm({ open, send, busy, onClose, onConfirm }) {
  return (
    <Modal
      open={open}
      size="md"
      title="寄出前確認"
      onClose={onClose}
      footer={
        <div className="app-row-end">
          <Button disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button kind="primary" disabled={busy} onClick={onConfirm}>
            確定寄出
          </Button>
        </div>
      }
    >
      <div className="app-stack-sm" data-rule="FLOW-03、DEMO-01、QUOTE-06">
        <p className="app-sm">按「確定寄出」後，系統會帶入今天的單號、報價日與有效期限，產生 docx 與 PDF 並存檔，再寄出只附 PDF 的報價信。</p>
        <p className="app-sm">
          <strong>收件人：</strong>
          {show(send.to)}
        </p>
        <p className="app-sm">
          <strong>副本：</strong>
          {show(send.cc)}
        </p>
        <p className="app-sm">
          <strong>主旨：</strong>
          {show(send.subject)}
        </p>
        <pre className="app-quote-text app-sm" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
          {show(send.text)}
        </pre>
        <p className="app-sm app-muted">預覽的單號與有效期限寫著「寄出時帶入」，寄出時會換成實際的值。</p>
        <StatusTag kind="info">{send.testMode}</StatusTag>
      </div>
    </Modal>
  )
}

// 動作結果的標籤。partial：信已寄出、只是寄出紀錄沒寫完，不能寫成「沒有完成」（A-104 審查 #4）
const NOTICE = {
  success: { tag: 'success', label: '完成' },
  partial: { tag: 'warning', label: '已寄出，紀錄未完成' },
  error: { tag: 'danger', label: '沒有完成' },
}

export default function W07View({ view, busy = false, message = null, onSubmit, onSend, onDownload }) {
  const [tab, setTab] = useState('docx')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const { head, document, send, submit } = view
  const fileKind = tab === 'pdf' ? 'pdf' : 'docx'

  return (
    <div className="app-stack" data-rule="QUOTE-01～QUOTE-06、APV-01、APV-08、SEC-04、STG-01">
      <CaseHead head={head} />

      {message && (
        <div className={`cd-notice${message.kind === 'success' ? '' : ' cd-notice-warning'}`} role={message.kind === 'success' ? 'status' : 'alert'}>
          <StatusTag kind={NOTICE[message.kind].tag}>{NOTICE[message.kind].label}</StatusTag>
          <p>{message.text}</p>
        </div>
      )}

      <ol className="app-steps" aria-label="報價狀態" data-rule="APV-01、APV-08、STG-01、FLOW-03">
        {view.steps.map((s, i) => (
          <li key={s.text}>
            {i > 0 && <span aria-hidden="true">→</span>}
            <span className="cd-stage" aria-current={s.current ? 'step' : undefined}>
              {s.text}
            </span>
          </li>
        ))}
      </ol>

      <div className="app-grid-main-side">
        <section className="app-stack-sm" aria-label="報價單預覽" data-rule="TECH-02、QUOTE-06、STG-05">
          {view.imported ? (
            // STG-05、設計 R-13：匯入的舊報價只有單號、日期與未稅金額，沒有項目明細，不產生預覽；這不是錯誤
            <div className="cd-notice" role="status">
              <StatusTag kind="info">匯入的報價</StatusTag>
              <p>這一版是照案件追蹤表匯入的舊報價，沒有項目明細，不產生報價單預覽，也沒有檔案可以下載。</p>
            </div>
          ) : (
            <>
              <div className="app-row-between">
                <Tabs
                  items={[
                    { key: 'docx', label: 'docx 版面', selected: tab === 'docx' },
                    { key: 'pdf', label: 'PDF 版面', selected: tab === 'pdf' },
                  ]}
                  onSelect={setTab}
                />
                <div className="app-row">
                  <Button disabled={busy || !document.ok} onClick={() => onDownload('docx')}>
                    下載 docx
                  </Button>
                  <Button disabled={busy || !document.ok} onClick={() => onDownload('pdf')}>
                    下載 PDF
                  </Button>
                </div>
              </div>
              {document.ok ? (
                <QuotePreview data={document.data} />
              ) : (
                <div className="cd-notice cd-notice-warning" role="alert">
                  <StatusTag kind="danger">報價資料產生不了</StatusTag>
                  <p>{view.documentError}</p>
                </div>
              )}
              <p className="app-sm app-muted" data-rule="QUOTE-01、TECH-02">
                不列單項金額。目前顯示的是 {fileKind === 'pdf' ? 'PDF' : 'docx'} 的內容預覽，兩種檔案內容相同；實際版面請下載檔案檢查。
                {view.downloads.stored ? '已寄出：下載的是寄出時存檔的檔案。' : '寄出前下載的是當場產生的預覽檔，單號寫「寄出時產生」。'}
              </p>
            </>
          )}
        </section>

        <div className="app-stack">
          {!view.imported && <ScanCard scan={view.scan} />}

          {view.sent && (
            <section className="cd-card app-stack-sm" aria-labelledby="w07-sent" data-rule="QUOTE-03、QUOTE-05、QUOTE-06、STG-01">
              <h3 id="w07-sent" className="app-h3">
                已寄出
              </h3>
              <p className="app-sm">報價單號 {show(view.sent.quote_no)}</p>
              <p className="app-sm">
                報價日 {show(view.sent.quote_date)}｜有效期限 {show(view.sent.valid_until)}｜寄出日 {show(view.sent.sent_on)}
              </p>
              <p className="app-sm app-muted">寄出後案子仍在「提案」，客戶確認範圍後由業務標記。</p>
            </section>
          )}

          {submit.show && (
            <section className="cd-card app-stack-sm" aria-label="送核" data-rule="APV-01、APV-05">
              <div className="app-row">
                <Button kind="primary" disabled={!submit.enabled} onClick={onSubmit}>
                  {submit.label}
                </Button>
                <span className="app-sm app-muted">送核後這一版不能改</span>
              </div>
              {submit.reason && <p className="app-sm">{submit.reason}</p>}
            </section>
          )}

          {send.show && (
            <section className="cd-card app-stack-sm" aria-labelledby="w07-send" data-rule="APV-01、FLOW-03、FUP-08、QUOTE-06">
              <h3 id="w07-send" className="app-h3">
                寄出（核准完成前鎖住）
              </h3>
              <div className="cd-field">
                <label htmlFor="w07-to">收件人（需求單窗口信箱）</label>
                <div className="app-locked">
                  <input id="w07-to" className="cd-input" type="text" value={send.to ?? '—'} disabled readOnly />
                  <Icon name="lock" />
                </div>
              </div>
              <div className="cd-field">
                <label htmlFor="w07-cc">副本</label>
                <div className="app-locked">
                  <input id="w07-cc" className="cd-input" type="text" value={send.cc ?? '—'} disabled readOnly />
                  <Icon name="lock" />
                </div>
              </div>
              <p className="app-sm">{send.attachment}</p>
              <div className="app-row" data-rule="DEMO-01">
                <StatusTag kind="info">{send.testMode}</StatusTag>
              </div>
              <div className="app-row">
                <Button kind="primary" disabled={!send.enabled} iconBefore={send.locked ? <Icon name="lock" /> : undefined} onClick={() => setConfirmOpen(true)}>
                  {send.label}
                </Button>
              </div>
              {send.reason && <p className="app-sm">{send.reason}</p>}
            </section>
          )}

          <section className="app-stack-sm" aria-labelledby="w07-ver" data-rule="APV-08、QUOTE-05">
            <h3 id="w07-ver" className="app-h3">
              版本紀錄
            </h3>
            <DataTable
              caption="版本紀錄"
              columns={['版本', '狀態', '說明']}
              rows={view.versions.map((v) => ({
                key: v.key,
                className: v.current ? 'app-row-selected' : undefined,
                cells: [v.version, <StatusTag key="s" kind={v.status_kind}>{v.status_label}</StatusTag>, show(v.note)],
              }))}
            />
          </section>
        </div>
      </div>

      <SendConfirm
        open={confirmOpen}
        send={send}
        busy={busy}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false)
          onSend()
        }}
      />
    </div>
  )
}
