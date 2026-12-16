// W10「產業設定檔」頁籤（mockup wf10、wf10g；CORE-01、CALC-04、PERM-04、STG-05）。
// 匯入、檢查結果、錯誤表、總經理覆核在下一步（1-d，T-9）製作；這裡先放說明。
import { useSession } from '../../lib/session.js'
import { Notice } from './ui.jsx'

export default function ConfigsTab() {
  const { role } = useSession()
  return (
    <div className="app-stack" data-rule="CORE-01、CALC-04、PERM-04">
      <div className="cd-empty">
        {role === 'gm'
          ? '試算參數變動的覆核在下一步（步驟 1-d）製作。'
          : '產業設定檔的匯入與檢查在下一步（步驟 1-d）製作：匯入後依序檢查，通過才生效；有錯沿用舊版，列出分頁、列號與原因。'}
      </div>
      {role !== 'gm' && (
        <Notice kind="info" label="舊案匯入">
          上線時把案件追蹤表的既有案件一次匯入，每筆補一筆「系統匯入」異動紀錄。只做一次，不做成畫面。
        </Notice>
      )}
    </div>
  )
}
