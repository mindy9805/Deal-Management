import { Link, Navigate, Route, Routes } from 'react-router-dom'
import PageFrame from './components/PageFrame.jsx'
import { routePath } from './lib/roles.js'
import { decideRoute } from './lib/session-core.js'
import { useSession } from './lib/session.js'
import LoginPage from './pages/LoginPage.jsx'
import UiDemoPage from './pages/UiDemoPage.jsx'
import W01TodoPage from './pages/W01TodoPage.jsx'
import W02InboxPage from './pages/W02InboxPage.jsx'
import W03CasesPage from './pages/W03CasesPage.jsx'
import W04RequirementsPage from './pages/W04RequirementsPage.jsx'
import W05FollowupsPage from './pages/W05FollowupsPage.jsx'
import W06CalcPage from './pages/W06CalcPage.jsx'
import W07QuotePage from './pages/W07QuotePage.jsx'
import W08ApprovalsPage from './pages/W08ApprovalsPage.jsx'
import W09ReportsPage from './pages/W09ReportsPage.jsx'
import W10SettingsPage from './pages/W10SettingsPage.jsx'

// 路由表（共用檔案，改之前先在群組說）。步驟 1-b 一次列好，之後不改：各人只改自己的頁面檔。
// 網址都是 hash 形式，例如 #/cases（TECH-03）；網址本身寫在 src/lib/roles.js。
// 每一頁都經過 Guard：沒登入去登入頁；角色不能開的畫面轉回今日待辦（PERM-01）。資料由列級權限擋（PERM-02）。
export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Guard page="home" />} />
      <Route path={routePath('login')} element={<Guard page="login"><LoginPage /></Guard>} />
      <Route path={routePath('w01')} element={<Guard page="w01"><W01TodoPage /></Guard>} />
      <Route path={routePath('w02')} element={<Guard page="w02"><W02InboxPage /></Guard>} />
      <Route path={routePath('w03')} element={<Guard page="w03"><W03CasesPage /></Guard>} />
      <Route path={routePath('w04')} element={<Guard page="w04"><W04RequirementsPage /></Guard>} />
      <Route path={routePath('w05')} element={<Guard page="w05"><W05FollowupsPage /></Guard>} />
      <Route path={routePath('w06')} element={<Guard page="w06"><W06CalcPage /></Guard>} />
      <Route path={routePath('w07')} element={<Guard page="w07"><W07QuotePage /></Guard>} />
      <Route path={routePath('w08')} element={<Guard page="w08"><W08ApprovalsPage /></Guard>} />
      <Route path={routePath('w09')} element={<Guard page="w09"><W09ReportsPage /></Guard>} />
      <Route path={routePath('w10')} element={<Guard page="w10"><W10SettingsPage /></Guard>} />
      {/* 共用元件展示頁（e-1），不用登入、只有假資料 */}
      <Route path="/ui" element={<UiDemoPage />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  )
}

// 路由守門（判斷規則在 session-core.js 的 decideRoute，有測試）
function Guard({ page, children }) {
  const { status, role } = useSession()
  const decision = decideRoute({ status, role, page })
  if (decision.action === 'loading') return <Loading />
  if (decision.action === 'redirect') return <Navigate to={decision.to} replace />
  if (decision.action === 'need-identity') return <NeedIdentity />
  return children
}

function Loading() {
  return (
    <div className="app-login">
      <p className="app-muted" role="status">
        讀取中…
      </p>
    </div>
  )
}

// 展示帳號還沒選身分：只顯示頁首，請他先選，頁面不載資料（DEMO-02）
function NeedIdentity() {
  return (
    <PageFrame page={null} title="請先選擇身分">
      <div className="cd-notice" data-need-identity>
        <p>你用展示帳號登入。請先在上方「身分切換［展示用］」選擇要扮演的人員，選好後會看到那個人的公司資料與選單。</p>
      </div>
    </PageFrame>
  )
}

function NotFound() {
  return (
    <div className="app-login">
      <div className="cd-card app-stack-sm">
        <h1>找不到這一頁</h1>
        <p>
          <Link to="/">回首頁</Link>
        </p>
      </div>
    </div>
  )
}
