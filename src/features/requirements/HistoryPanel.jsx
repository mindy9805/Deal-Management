// W04 階段與異動紀錄（STG-01～STG-03）：紀錄只能新增、不能修改。
// 標記客戶確認範圍、議價、成交與結案（未成交）的按鈕由 W04 放進 children（步驟 9 補做：引用 6-d 的 StageMarks）。

export default function HistoryPanel({ history, children }) {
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
      {children}
    </section>
  )
}
