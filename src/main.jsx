import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
// 全站樣式：Design System 的 token（照抄不改）與 mockup 的元件樣式（e-1）。要放在 index.css 前面。
import './styles/tokens.css'
import './styles/app.css'
import './index.css'
import App from './App.jsx'
import { SessionProvider } from './lib/session.js'

// TECH-03：GitHub Pages 沒有伺服器端轉址，前端路由一律用 hash 網址（…/#/cases）。不能改成 BrowserRouter。
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <HashRouter>
      {/* 登入與目前身分：每一頁都用 useSession() 讀（步驟 1-b） */}
      <SessionProvider>
        <App />
      </SessionProvider>
    </HashRouter>
  </StrictMode>,
)
