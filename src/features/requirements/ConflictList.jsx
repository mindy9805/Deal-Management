// W04 衝突清單：採用值、捨棄值、檔名、日期、規則、兩邊原句（REQ-01、REQ-02）。
// 衝突都是後端存好的；不同素材的值不同時一定有一筆（INV-4）。
// 可疑信蓋掉其他來源的值時，那一筆排最上面並標「來源：可疑信」（SEC-02、R-10）；排序與判斷在 view-core.js，這裡只顯示。
import { StatusTag } from '../../components/StatusTag.jsx'
import { SUSPICIOUS_TAG } from './view-core.js'

export default function ConflictList({ conflicts }) {
  return (
    <section className="cd-card app-stack-sm" aria-labelledby="w04-conf" data-rule="REQ-01、REQ-02">
      <h3 id="w04-conf" className="app-h3">
        衝突清單（{conflicts.length}）
      </h3>
      {conflicts.length === 0 && <p className="app-sm app-muted">沒有衝突：不同素材沒有講出不一樣的值。</p>}
      {conflicts.map((c) => (
        <div key={c.id} className="cd-notice cd-notice-warning app-stack-sm">
          <span className="app-row">
            <StatusTag kind="warning">{c.title}</StatusTag>
            {c.suspicious && <StatusTag kind="danger">{SUSPICIOUS_TAG}</StatusTag>}
          </span>
          <p>
            <strong>採用 {c.adopted.text}</strong>
            {c.adopted.source && <span className="app-sm app-muted">　{c.adopted.source}</span>}
          </p>
          {c.adopted.excerpt && <p className="app-sm app-muted">「{c.adopted.excerpt}」</p>}
          {c.dropped.map((d, i) => (
            <div key={i} className="app-stack-sm">
              <p>
                捨棄 {d.text}
                {d.source && <span className="app-sm app-muted">　{d.source}</span>}
              </p>
              {d.excerpt && <p className="app-sm app-muted">「{d.excerpt}」</p>}
              {d.rule && <p className="app-sm">規則：{d.rule}</p>}
            </div>
          ))}
        </div>
      ))}
    </section>
  )
}
