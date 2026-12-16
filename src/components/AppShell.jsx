// 共用外框（照 mockup js/app.js 的 shell()）：
// 左側欄（Logo、系統名、依角色的選單）＋內容區第一列（試用客戶、測試信箱模式、登入帳號、身分切換、登出）
// ＋標題列（左頁名、右基準日）。窄畫面自動換成手機版頁首（TECH-02、DEMO-01、DEMO-02、CORE-05）。
// 頁首的值由 header 傳入；目前預設是假值，步驟 1-b 接上登入與設定資料表後改傳真的值。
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

// 假值：只供 e-1 展示與 1-b 接真資料前使用，不是素材資料。
const FAKE_HEADER = {
  clientName: '範例公司',
  clientShortName: '範例',
  baseDate: '2026-10-14',
  account: '展示帳號',
  testMailbox: 'test@example.com',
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
// identity：{ groups, value, onChange }，有傳才顯示身分切換（展示帳號才有）。
export default function AppShell({ role, page, title, subtitle, header = FAKE_HEADER, identity, children }) {
  useBreakpoints()
  const h = { ...FAKE_HEADER, ...header }
  const testMode = <StatusTag kind="info">測試信箱模式</StatusTag>
  const logout = <Button to={pathOf('login')}>登出</Button>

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
          <span>試用客戶：{h.clientName}</span>
          {testMode}
          <span className="app-account">
            登入：{h.account} {h.testMailbox}
          </span>
          {identity && <IdentitySwitch {...identity} />}
          {logout}
        </header>
        <header className="app-firstrow app-only-mobile">
          <span>
            {h.clientShortName}｜基準日 {dateShort(h.baseDate)}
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
            <time dateTime={h.baseDate}>基準日 {dateFull(h.baseDate)}</time>
          </div>
        )}
        {children}
      </main>
    </div>
  )
}
