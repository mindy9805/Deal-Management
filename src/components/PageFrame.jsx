// 畫面頁面的外框（共用元件；步驟 1-b）：AppShell 接上登入者與設定資料表。
// 每個畫面頁面最外層用它，不直接用 AppShell，也不自己查登入者或設定。
// 頁首：試用客戶、基準日（CORE-05）、測試信箱模式（DEMO-01）、登入帳號、身分切換（只有展示帳號，DEMO-02）、登出。
// 左側選單依角色（PERM-01）。能不能進這一頁由路由表（src/App.jsx）先擋。
import { useState } from 'react'
import { headerFrom } from '../lib/session-core.js'
import { useIdentityGroups, useSession } from '../lib/session.js'
import { useSettings } from '../lib/settings.js'
import AppShell from './AppShell.jsx'

// page：畫面代碼，例 'w01'；title、subtitle：標題列；children：畫面內容
export default function PageFrame({ page, title, subtitle, children }) {
  const session = useSession()
  const { systemSettings } = useSettings()
  const groups = useIdentityGroups()
  const [switchError, setSwitchError] = useState(null)
  const header = headerFrom(session.who, systemSettings)

  const identity = header.canSwitch
    ? {
        groups,
        value: session.person?.id ?? '',
        placeholder: '請選擇身分',
        onChange: async (personId) => {
          setSwitchError(null)
          try {
            await session.switchIdentity(personId)
          } catch {
            setSwitchError('切換身分失敗，請重新整理後再試一次。')
          }
        },
      }
    : undefined

  return (
    <AppShell
      role={session.role}
      page={page}
      title={title}
      subtitle={subtitle}
      header={header}
      identity={identity}
      onSignOut={session.signOut}
    >
      {switchError && (
        <div className="cd-notice" role="alert">
          <p>{switchError}</p>
        </div>
      )}
      {children}
    </AppShell>
  )
}
