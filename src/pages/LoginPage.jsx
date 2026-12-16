// 登入頁（共用；照 mockup login.js，wflogin）。步驟 1-b。
// 一次性登入連結（TECH-02）：輸入信箱 → 先比對人員名單（CORE-02、PERM-04）→ 名單內才寄登入信。
// mockup 右卡「以角色進入」三顆按鈕是示意用（直接跳頁不登入），正式版不做，改成說明：展示帳號登入後用頁首的身分切換（DEMO-02）。
import { useState } from 'react'
import logoMark from '../assets/logos/logo-mark.svg'
import Button from '../components/Button.jsx'
import { StatusTag } from '../components/StatusTag.jsx'
import { loginRedirectUrl, requestLoginLink } from '../lib/session-core.js'
import { useSession } from '../lib/session.js'
import { isSupabaseConfigured, supabase } from '../lib/supabase.js'

const SYSTEM_NAME = '業務案件系統'

function Notice({ kind, label, children }) {
  return (
    <div className="cd-notice" role={kind === 'danger' ? 'alert' : 'status'} data-login-result={label}>
      <StatusTag kind={kind}>{label}</StatusTag>
      {children}
    </div>
  )
}

export default function LoginPage() {
  const { status, deniedEmail, linkError, clearNotices } = useSession()
  const [email, setEmail] = useState('')
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)

  async function send(event) {
    event?.preventDefault()
    if (!isSupabaseConfigured || busy) return
    clearNotices()
    setBusy(true)
    // 登入連結點完回到網站首頁：本機是 http://localhost:5173/Deal-Management/，正式是 GitHub Pages 的網址（TECH-03）
    const redirectTo = loginRedirectUrl(window.location.origin, import.meta.env.BASE_URL)
    const r = await requestLoginLink(supabase, email, redirectTo)
    setResult(r)
    setBusy(false)
  }

  let notice = null
  if (!isSupabaseConfigured) {
    notice = (
      <Notice kind="danger" label="還沒設定連線">
        <p>這個網站還沒設定 Supabase 的網址與公開金鑰（TECH-03）。本機開發請在 .env.local 填好，部署請在 GitHub Actions 變數設定。</p>
      </Notice>
    )
  } else if (result?.result === 'sent') {
    notice = (
      <Notice kind="success" label="已寄出">
        <p>登入連結已寄到 {result.email}，請到信箱點連結登入。請用這個瀏覽器打開連結。</p>
        <p>沒收到可以重新寄送</p>
        <div className="app-row">
          <Button onClick={send} disabled={busy}>
            重新寄送
          </Button>
        </div>
      </Notice>
    )
  } else if (result?.result === 'denied' || deniedEmail !== null) {
    // AC-1：名單外的信箱不寄登入信。deniedEmail：登入了卻不在名單（INV-2），已自動登出
    notice = (
      <Notice kind="danger" label="無法登入">
        <p>這個信箱不在人員名單裡，無法進入系統。</p>
        <p>請洽公司的業務主管把你加入人員名單（W10 設定）。</p>
      </Notice>
    )
  } else if (result?.result === 'invalid') {
    notice = (
      <Notice kind="warning" label="信箱格式不對">
        <p>請輸入完整的信箱，例如 name@example.com。</p>
      </Notice>
    )
  } else if (result?.result === 'rate-limited') {
    notice = (
      <Notice kind="warning" label="寄送次數太多">
        <p>登入信每小時能寄的數量有上限，請稍後再試。</p>
      </Notice>
    )
  } else if (result?.result === 'error' || status === 'error') {
    notice = (
      <Notice kind="danger" label="連不上系統">
        <p>現在連不上系統，請稍後再試一次；一直不行請通知組內。</p>
      </Notice>
    )
  } else if (linkError) {
    notice = (
      <Notice kind="warning" label="登入連結無法使用">
        <p>這個登入連結已經過期或用過了，請重新寄送登入連結。</p>
      </Notice>
    )
  }

  return (
    <div className="app-login">
      <div className="app-login-wrap">
        <div className="app-login-cards">
          <section className="cd-card" aria-labelledby="login-title">
            <div className="app-row">
              <img className="cd-logo cd-logo-mark" src={logoMark} alt="千早數位" />
              <h1 id="login-title">{SYSTEM_NAME}</h1>
            </div>
            <p>用你在人員名單裡的信箱登入，不用密碼</p>
            <form className="app-stack-sm" onSubmit={send} noValidate>
              <div className="cd-field">
                <label htmlFor="login-email">信箱</label>
                <input
                  id="login-email"
                  className="cd-input"
                  type="email"
                  placeholder="name@example.com"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <div className="app-row">
                <Button kind="primary" type="submit" disabled={busy || !isSupabaseConfigured}>
                  寄送登入連結
                </Button>
              </div>
            </form>
            <p className="app-sm app-muted">系統會寄一封一次性登入連結到這個信箱，點連結就能進入；連結只能用一次。</p>
            <p className="app-sm app-muted">信箱要對得到人員名單才能進系統，職務決定能做的事。</p>
            {notice}
          </section>
          <section className="cd-card" aria-labelledby="demo-title">
            <h2 id="demo-title" className="app-h2">
              教學展示：展示帳號
            </h2>
            <p className="app-sm">展示帳號登入後，用頁首的「身分切換」選擇要扮演的人員（業務、業務主管或總經理）。</p>
            <p className="app-sm app-muted">三個角色看到的首頁與左側選單不同。</p>
          </section>
        </div>
        <div className="cd-notice">
          <StatusTag kind="info">教學展示怎麼登入</StatusTag>
          <p>人員名單的信箱是虛構的，收不到登入信，所以展示時用展示帳號（組內測試信箱）登入，再用頁首的身分切換扮演各角色。</p>
          <p>
            Supabase 內建登入信只寄給專案團隊成員、每小時最多 2 封：展示帳號先加入 Supabase 團隊，展示前先登入好；正式導入改用企業自己的寄信帳號寄登入信。
          </p>
        </div>
      </div>
    </div>
  )
}
