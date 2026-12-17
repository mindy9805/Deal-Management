// W04 檢查結果：三要素、必填已填幾個、判定與缺項、約值、選項外、能不能試算（LEAD-01、LEAD-02、REQ-13、REQ-14、REQ-11）。
// 全部是後端存好的結果，畫面只顯示、不重判（CORE-03）。
// 有欄位的採用值來自可疑信時，多一行說明有幾處（SEC-02）。
import Icon from '../../components/Icon.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'
import { SUSPICIOUS_TAG } from './view-core.js'

export default function CheckPanel({ check, lock }) {
  return (
    <section className="cd-card app-stack-sm" aria-labelledby="w04-check" data-rule="LEAD-01、LEAD-02、REQ-13、REQ-14">
      <h3 id="w04-check" className="app-h3">
        檢查結果
      </h3>
      {check.keys.length > 0 && (
        <div className="app-row app-sm">
          三要素：
          {check.keys.map((k) => (
            <StatusTag key={k.name} kind={k.filled ? 'success' : 'danger'}>
              {k.name}
              {k.filled ? '' : '　未填'}
            </StatusTag>
          ))}
        </div>
      )}
      <p className="app-sm">
        必填欄位：{check.requiredFilled}／{check.requiredTotal} 已填
      </p>
      <p className="app-sm" data-rule="STG-01">
        判定：<StatusTag kind={check.lead.text === '線索' ? 'neutral' : 'danger'}>{check.lead.text}</StatusTag>（{check.lead.hint}）
      </p>
      {check.missing.length > 0 && (
        <ul className="app-sm" aria-label="缺項">
          {check.missing.map((m) => (
            <li key={m.code}>
              {m.name}：{m.reason}
            </li>
          ))}
        </ul>
      )}
      <p className="app-sm">
        約值：數字 {check.approxNumbers} 處、日期 {check.approxDates} 處｜選項外 {check.offOption}｜待確認 {check.needsCheck}
      </p>
      {check.suspiciousFields > 0 && (
        <p className="app-sm" data-rule="SEC-02">
          <StatusTag kind="danger">{SUSPICIOUS_TAG}</StatusTag> {check.suspiciousFields} 個欄位的採用值來自可疑信，需求資料照用，確認前請看過這些欄位
        </p>
      )}
      {check.blockers.length > 0 && (
        <div className="cd-notice cd-notice-warning" role="alert" data-rule="REQ-14">
          <p>擋住試算的原因：</p>
          {check.blockers.map((b) => (
            <p key={b}>{b}</p>
          ))}
        </div>
      )}
      <p className="app-sm" data-rule="REQ-11">
        <Icon name={lock.locked ? 'lock' : 'success'} label={lock.locked ? '試算鎖住中' : '可以試算'} /> {lock.text}
      </p>
    </section>
  )
}
