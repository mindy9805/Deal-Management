// W04 需求單表：依共通維度分組，每個維度一個小標題加一張表（REQ-12、18.1；設計「畫面 W04」）。
// 只負責呈現：值、標籤、來源都是 view-core.js 整理好的；業務打的字原樣交給外層，由後端換算（CORE-03）。
// 共用表格沒有「分組列」，所以每個維度一張 DataTable，不改共用元件。
import DataTable from '../../components/DataTable.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'

// edits：{ 欄位代碼: 業務打的字 }；disabled：唯讀（業務主管、總經理、不是負責業務、舊版本）
export default function FieldTable({ groups, edits, onEdit, disabled }) {
  return (
    <div className="app-stack" data-rule="REQ-12、REQ-02、REQ-14">
      {groups.map((group, gi) => (
        <section key={group.dimension} className="app-stack-sm" aria-labelledby={`w04-dim-${gi}`}>
          <h4 id={`w04-dim-${gi}`} className="app-h3">
            {group.dimension}
          </h4>
          <DataTable
            caption={`需求單：${group.dimension}`}
            rowHeader
            className="app-req-table"
            columns={['欄位', '值（可修改）', '標示', '來源', '原文片段']}
            rows={group.rows.map((row) => ({
              key: row.code,
              className: row.tags.some((t) => t.text === '衝突') ? 'app-row-new' : undefined,
              cells: [
                <>
                  {row.name}
                  {row.required && <span className="app-sm app-muted">　必填</span>}
                </>,
                <ValueCell key="v" row={row} value={edits[row.code] ?? row.text} onChange={(text) => onEdit(row.code, text)} disabled={disabled} />,
                <span key="t" className="app-row">
                  {row.tags.map((t) => (
                    <StatusTag key={t.text} kind={t.kind}>
                      {t.text}
                    </StatusTag>
                  ))}
                </span>,
                row.source,
                <>
                  {row.excerpt}
                  {row.note && <div className="app-sm app-muted">{row.note}</div>}
                </>,
              ],
            }))}
          />
        </section>
      ))}
    </div>
  )
}

function ValueCell({ row, value, onChange, disabled }) {
  const id = `w04-f-${row.code}`
  return (
    <div className="cd-field">
      <label className="app-visually-hidden" htmlFor={id}>
        {row.name}
      </label>
      {row.control === 'select' ? (
        <select id={id} className="cd-select" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          {/* 選項外的值不替客戶猜，預設停在「請選擇」，由業務歸類（REQ-14） */}
          <option value="">請選擇</option>
          {row.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      ) : (
        <span className="app-row">
          <input id={id} className="cd-input" type="text" size={Math.max(8, value.length + 4)} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
          {row.unit && <span className="app-sm app-muted">{row.unit}</span>}
        </span>
      )}
      {row.offOption && <span className="app-sm app-muted">客戶說：{row.rawHint}</span>}
    </div>
  )
}
