// W10 設定（共用；mockup w10.js；PERM-04、設計 R-9、INV-9）。步驟 1-c（Hsuan，T-7）。
// 頁籤用網址 ?tab=（設計「路由表」）：業務主管＝人員名單、公司別名、假日、系統設定（核准門檻反灰）；
// 總經理＝核准門檻（其他反灰）。產業設定檔的匯入與覆核在 1-d（T-9）。
// 畫面只決定怎麼顯示；誰能改哪一列由資料庫的列級權限與觸發器擋（PERM-02、PERM-04）。
import { useSearchParams } from 'react-router-dom'
import PageFrame from '../components/PageFrame.jsx'
import Tabs from '../components/Tabs.jsx'
import { useSession } from '../lib/session.js'
import AliasesTab from '../features/settings/AliasesTab.jsx'
import ConfigsTab from '../features/settings/ConfigsTab.jsx'
import HolidaysTab from '../features/settings/HolidaysTab.jsx'
import PeopleTab from '../features/settings/PeopleTab.jsx'
import SystemTab from '../features/settings/SystemTab.jsx'
import ThresholdsTab from '../features/settings/ThresholdsTab.jsx'
import { resolveTab, tabsFor } from '../features/settings/w10-core.js'

const CONTENT = {
  configs: ConfigsTab,
  people: PeopleTab,
  aliases: AliasesTab,
  holidays: HolidaysTab,
  thresholds: ThresholdsTab,
  system: SystemTab,
}

export default function W10SettingsPage() {
  const { role, client } = useSession()
  const [params] = useSearchParams()
  const tab = resolveTab(role, params.get('tab'))
  const Content = CONTENT[tab]
  const subtitle =
    role === 'gm' ? '總經理：覆核產業設定檔的試算參數變動、維護核准門檻' : '名單、別名、放假日存檔後馬上生效；產業設定檔要通過檢查才生效'

  return (
    <PageFrame page="w10" title="設定" subtitle={subtitle}>
      <div className="app-stack" data-rule="PERM-04">
        <Tabs items={tabsFor(role, tab)} />
        {/* key：換公司（展示帳號切換身分）時整個頁籤重來，不留上一家的資料（PERM-02） */}
        <Content key={`${client.code}:${tab}`} />
      </div>
    </PageFrame>
  )
}
