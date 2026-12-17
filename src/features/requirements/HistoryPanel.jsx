// W04 階段與異動紀錄（STG-01～STG-03）：紀錄只能新增、不能修改。
// 標記客戶確認範圍、議價、成交、結案的按鈕先停用（設計「這次不做」L-5），不假裝能按。
import Button from '../../components/Button.jsx'

const STAGE_BUTTONS = ['標記客戶確認範圍', '標記進入議價', '標記成交', '結案（未成交）']

export default function HistoryPanel({ history }) {
  return (
    <section className="cd-card app-stack-sm" aria-labelledby="w04-hist" data-rule="STG-01～STG-03">
      <h3 id="w04-hist" className="app-h3">
        階段與異動紀錄
      </h3>
      {history.length === 0 ? (
        <p className="app-sm app-muted">還沒有紀錄。</p>
      ) : (
        <div className="cd-timeline">
          {history.map((h) => (
            <div key={h.id} className="cd-list-row app-sm">
              <span>
                {h.at} {h.actor}
              </span>
              <span>{h.text}</span>
            </div>
          ))}
        </div>
      )}
      <p className="app-sm app-muted" data-rule="STG-03">
        紀錄只能新增、不能修改
      </p>
      <div className="app-row">
        {STAGE_BUTTONS.map((label) => (
          <Button key={label} disabled>
            {label}
          </Button>
        ))}
      </div>
      <p className="app-sm app-muted">階段標記與結案之後才開放。</p>
    </section>
  )
}
