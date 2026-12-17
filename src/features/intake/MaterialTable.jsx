// W02 的結果表：處理結果、待指定歸戶、已略過、處理失敗四個頁籤共用（INT-01、INT-02、INT-04、INT-08；wireframe wf02）。
import Button from '../../components/Button.jsx'
import DataTable from '../../components/DataTable.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'
import { KIND_TEXT, caseText, dateText, describe, statusOf, tabOf } from './view-core.js'

// all：這家的全部素材（查重複的是哪一份）；rows：這個頁籤要列的
export default function MaterialTable({ caption, rows, all, cases, empty, busy, onRetry, onAssign }) {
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
          describe(m, all),
          caseText(m, cases),
          <span key="s" className="app-tagcell">
            <StatusTag kind={statusOf(m).kind}>{statusOf(m).text}</StatusTag>
            {m.status === 'failed' && m.storage_path && <Button kind="text" disabled={Boolean(busy)} onClick={() => onRetry(m.id)}>重新處理</Button>}
            {tabOf(m) === 'assign' && <Button kind="text" onClick={() => onAssign(m.id)}>指定歸戶</Button>}
          </span>,
        ],
      }))}
    />
  )
}
