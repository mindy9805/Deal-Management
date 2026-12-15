import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import './index.css'
import App from './App.jsx'

// TECH-03：GitHub Pages 沒有伺服器端轉址，前端路由一律用 hash 網址（…/#/cases）。不能改成 BrowserRouter。
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <HashRouter>
      <App />
    </HashRouter>
  </StrictMode>,
)
