// 共用外框（照 mockup js/app.js 的 shell()）：
// 左側欄（Logo、系統名、依角色的選單）＋內容區第一列（試用客戶、測試信箱模式、登入帳號、身分切換、登出）
// ＋標題列（左頁名、右基準日）。窄畫面自動換成手機版頁首（TECH-02、DEMO-01、DEMO-02、CORE-05）。
// 頁首的值由 header 傳入。畫面頁面不直接用 AppShell，改用 PageFrame（步驟 1-b，接上登入與設定資料表）；
// 沒傳 header 時用假值，只給元件展示頁（#/ui）用。
import { useLayoutEffect } from 'react'
import logoFull from '../assets/logos/logo-full.svg'
import logoMark from '../assets/logos/logo-mark.svg'
import { dateFull, dateShort } from '../lib/format.js'
import { isReadOnly, pathOf } from '../lib/roles.js'
import Button from './Button.jsx'
import IdentitySwitch from './IdentitySwitch.jsx'
import SideNav from './SideNav.jsx'
import { StatusTag } from './StatusTag.jsx'

const SYSTEM_NAME = '業務案件系統'

// 假值：只供元件展示頁（#/ui）使用，不是素材資料。
const FAKE_HEADER = {
  clientName: '範例公司',
  clientShortName: '範例',
  baseDate: '2026-10-14',
  account: '展示帳號',
  email: 'test@example.com',
}

// 依 Design System 的斷點 token，在 <html> 加 is-mobile／is-tablet（app.css 依此排版）。
function token(name) {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0
}
// 用 useLayoutEffect：在畫面第一次畫出來之前就套上，手機上不會先閃一下桌機版。
function useBreakpoints() {
  useLayoutEffect(() => {
    const root = document.documentElement
    const apply = () => {
      const w = window.innerWidth
      const mobile = token('--layout-break-mobile')
      const tablet = token('--layout-break-tablet')
      root.classList.toggle('is-mobile', w <= mobile)
      root.classList.toggle('is-tablet', w > mobile && w <= tablet)
    }
    apply()
    window.addEventListener('resize', apply)
    return () => {
      window.removeEventListener('resize', apply)
      root.classList.remove('is-mobile', 'is-tablet')
    }
  }, [])
}

// role：sales｜manager｜gm。page：目前畫面（例 'w01'），決定選單選中哪一項、是不是唯讀。
// identity：{ groups, value, onChange, placeholder }，有傳才顯示身分切換（展示帳號才有）。
// onSignOut：按「登出」時執行；沒傳時「登出」只是連到登入頁（展示頁用）。
// header 傳了就整個照用，不混入假值：還沒選身分時公司、基準日是空的，就不顯示（CORE-05）。
export default function AppShell({ role, page, title, subtitle, header, identity, onSignOut, children }) {
  useBreakpoints()
  const h = header ?? FAKE_HEADER
  // DEMO-01、NFR-04：測試信箱模式永遠開著，頁首一律顯示
  const testMode = <StatusTag kind="info">測試信箱模式</StatusTag>
  const logout = onSignOut ? <Button onClick={onSignOut}>登出</Button> : <Button to={pathOf('login')}>登出</Button>
  const clientName = h.clientName ?? '（尚未選擇身分）'

  return (
    <div className="cd-app app-shell">
      <aside className="cd-sidebar">
        <div className="app-brand">
          <img className="app-logo-full" src={logoFull} alt="千早數位 CHIHAYA DIGITAL" />
          <img className="app-logo-mark" src={logoMark} alt="千早數位" />
          <span>{SYSTEM_NAME}</span>
        </div>
        <SideNav role={role} page={page} />
      </aside>
      <main className="cd-main" id="main" data-role={role} data-readonly={isReadOnly(role, page) ? 'true' : undefined}>
        <header className="app-firstrow app-only-desktop">
          <span>試用客戶：{clientName}</span>
          {testMode}
          <span className="app-account">
            登入：{h.account} {h.email}
          </span>
          {identity && <IdentitySwitch {...identity} />}
          {logout}
        </header>
        <header className="app-firstrow app-only-mobile">
          <span>
            {h.clientShortName ?? clientName}
            {h.baseDate && `｜基準日 ${dateShort(h.baseDate)}`}
          </span>
          {identity && <IdentitySwitch {...identity} compact />}
          {testMode}
          {logout}
        </header>
        {title && (
          <div className="app-titlebar">
            <div className="app-row">
              <h1 className="cd-app-title">{title}</h1>
              {subtitle && <span className="app-subtitle">{subtitle}</span>}
            </div>
            {h.baseDate && <time dateTime={h.baseDate}>基準日 {dateFull(h.baseDate)}</time>}
          </div>
        )}
        {children}
      </main>
    </div>
  )
}
