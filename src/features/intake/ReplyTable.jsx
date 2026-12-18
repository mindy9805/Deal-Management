// EXT-01、INT-10：W02「回信紀錄」頁籤。寄件人、主旨是客戶寫的字，只當文字顯示。
import DataTable from '../../components/DataTable.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'

export default function ReplyTable({ rows }) {
  if (!rows.length) return <div className="cd-empty">還沒有回信</div>
  return (
    <DataTable
      caption="回信紀錄"
      columns={['寄信時間', '寄件人', '主旨', '歸到案件', '處理結果']}
      rows={rows.map((r) => ({
        key: r.key,
        cells: [
          r.sentAtText,
          r.from,
          r.subject,
          r.caseText,
          <span key="s" className="app-tagcell">
            <StatusTag kind={r.status.kind}>{r.status.text}</StatusTag>
            {r.reason && <span className="app-sm app-muted">{r.reason}</span>}
          </span>,
        ],
      }))}
    />
  )
}
