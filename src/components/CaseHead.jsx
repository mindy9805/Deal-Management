// 案件表頭（共用元件；W04～W07 都放在內容區最上面）：案件階段列、說明列、四個畫面的頁籤。
// 規則：STG-01（階段）、REQ-11（需求單確認前，試算相關頁籤標鎖頭）
// 規則在 case-head-core.js（有測試）；這裡只負責畫出來。樣式用已載入的 app-casehead、app-stagebar、cd-stage。
import { caseTabs, stageSteps } from './case-head-core.js'
import Icon from './Icon.jsx'
import Tabs from './Tabs.jsx'

// caseNo：案件編號；stage：案件目前階段；current：這個畫面（'w04'…'w07'）；
// locked：這個案件現在不能試算；meta：說明列（負責業務、設定版本…），可以放任何內容
export default function CaseHead({ caseNo, stage, current, locked = false, meta, ...rest }) {
  const tabs = caseTabs({ caseNo, current, locked }).map((t) => ({
    key: t.key,
    to: t.to,
    selected: t.selected,
    label: t.locked ? (
      <>
        {t.label} <Icon name="lock" label="試算鎖住中" />
      </>
    ) : (
      t.label
    ),
  }))
  return (
    <div className="app-casehead" data-rule="STG-01" {...rest}>
      <ol className="app-stagebar" aria-label="案件階段">
        {stageSteps(stage).map((s) => (
          <li key={s.name}>
            <span className="cd-stage" aria-current={s.current ? 'step' : undefined}>
              {s.name}
            </span>
          </li>
        ))}
      </ol>
      {meta && <div className="app-meta">{meta}</div>}
      <Tabs items={tabs} />
    </div>
  )
}
