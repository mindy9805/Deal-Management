// W02 的結果表：處理結果、處理失敗兩個頁籤共用（INT-01、INT-08；wireframe wf02）。
import Button from '../../components/Button.jsx'
import DataTable from '../../components/DataTable.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'
import { KIND_TEXT, STATUS, dateText, describe } from './view-core.js'

export default function MaterialTable({ caption, rows, empty, busy, onRetry }) {
  if (!rows.length) return <div className="cd-empty">{empty}</div>
  return (
    <DataTable
      caption={caption}
      columns={['素材', '類型', '素材日期', '系統處理', '歸到案件', '狀態']}
      rows={rows.map((m) => ({
        key: m.id,
        cells: [
          m.file_name,
          KIND_TEXT[m.kind] ?? '—',
          dateText(m),
          describe(m),
          '—', // 歸戶是下一個里程碑（INT-04）
          <span key="s" className="app-tagcell">
            <StatusTag kind={STATUS[m.status]?.kind}>{STATUS[m.status]?.text ?? m.status}</StatusTag>
            {m.status === 'failed' && m.storage_path && <Button kind="text" disabled={Boolean(busy)} onClick={() => onRetry(m.id)}>重新處理</Button>}
          </span>,
        ],
      }))}
    />
  )
}
