/* W09 主管週報：畫面元件（只負責呈現；步驟 7-c，T-8）
   規則：RPT-01～RPT-07、RPT-03、RPT-04、DEMO-01、FLOW-03、FUP-04、FUP-08、FUP-09、STG-04、STG-06、INT-07、PERM-01、CORE-03
   - 版面照 mockup w09（業務主管版 wf09、總經理版 wf09g，內容相同）：區間選單與按鈕、寄送紀錄提示框、①～⑥、⑦ 表格、⑧⑨。
   - 資料與動作都從 props 進來（view 由 w09-view.js 的 buildW09 產生）；不連資料庫、不讀網址。
   - 件數、金額、日期、順序一律顯示 props 的值，不估、不算、不改（CORE-03）。 */
import Button from '../../components/Button.jsx'
import DataTable from '../../components/DataTable.jsx'
import { StatusTag, Tag } from '../../components/StatusTag.jsx'

const NOTICE_KIND = { info: 'info', warning: 'warning', success: 'success', error: 'danger' }

export default function W09View({ view, busy, message, onSelect, onGenerate, onResend, onDownload }) {
  const { buttons, range } = view
  return (
    <div className="app-stack" data-rule="RPT-01～RPT-07、FUP-04、FUP-06、FUP-09、QUOTE-04、STG-04、STG-06、INT-07、18.5">
      <div className="app-row-end">
        {range.options.length > 0 && (
          <div className="cd-field app-row">
            <label htmlFor="w09-range">區間</label>
            <select id="w09-range" className="cd-select" value={range.selectedId ?? ''} disabled={busy} onChange={(e) => onSelect(e.target.value)}>
              {range.options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        )}
        {buttons.generate.visible && (
          <Button kind={buttons.generate.kind} disabled={!buttons.generate.enabled} onClick={onGenerate} title={buttons.generate.reason ?? undefined} data-rule="FLOW-03">
            {buttons.generate.label}
          </Button>
        )}
        {buttons.resend.visible && (
          <Button disabled={!buttons.resend.enabled} onClick={onResend} title={buttons.resend.reason ?? undefined} data-rule="FLOW-03">
            {buttons.resend.label}
          </Button>
        )}
        {buttons.download.visible && (
          <Button disabled={!buttons.download.enabled} onClick={onDownload}>
            {buttons.download.label}
          </Button>
        )}
      </div>

      {message && (
        <div className={`cd-notice${message.kind === 'success' || message.kind === 'info' ? '' : ' cd-notice-warning'}`} role={message.kind === 'error' ? 'alert' : 'status'}>
          <p>{message.text}</p>
        </div>
      )}

      {view.empty && (
        <div className="cd-notice cd-notice-info" role="status">
          <p>{view.empty}</p>
          {buttons.generate.visible && <p className="app-muted">按「產出週報」，系統會依目前的基準日算出這週的內容並寄出。</p>}
        </div>
      )}

      {view.notice && (
        <div className={`cd-notice cd-notice-${view.notice.kind}`} data-rule="RPT-04、DEMO-01" role={view.notice.kind === 'warning' ? 'alert' : 'status'}>
          <StatusTag kind={NOTICE_KIND[view.notice.kind]}>{view.notice.title}</StatusTag>
          <p>{view.notice.text}</p>
        </div>
      )}

      {view.lines.length > 0 && (
        <ul className="app-plain-list app-stack-sm">
          {view.lines.map((l) => (
            <li key={l.key} className="cd-list-row" data-rule={l.rule}>
              <span>
                {l.text}
                {l.items.length > 0 && (
                  <ul className="app-plain-list">
                    {l.items.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      {view.todos && (
        <section className="app-stack-sm" aria-labelledby="w09-todo">
          <h2 id="w09-todo" className="app-h2">
            {view.todos.title}
          </h2>
          {view.todos.empty ? (
            <p className="app-muted">{view.todos.empty}</p>
          ) : (
            <DataTable
              caption={view.todos.title}
              columns={['負責業務', '急迫順序', '案件', '要做的事']}
              rows={view.todos.rows.map((r) => ({
                key: r.key,
                className: r.unassigned ? 'app-row-new' : undefined,
                cells: [r.owner, <Tag key="u" text={r.urgency} />, r.caseLabel, r.todo],
              }))}
              data-rule="RPT-03"
            />
          )}
        </section>
      )}

      {view.line8 && (
        <ul className="app-plain-list app-stack-sm">
          <li className="cd-list-row" data-rule={view.line8.rule}>
            {view.line8.text}
          </li>
          <li className="cd-list-row" data-rule={view.line9.rule}>
            {view.line9.text}
          </li>
        </ul>
      )}
    </div>
  )
}
