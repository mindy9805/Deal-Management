import { Link, Route, Routes } from 'react-router-dom'
import HomePage from './pages/HomePage.jsx'
import TestPage from './pages/TestPage.jsx'
import UiDemoPage from './pages/UiDemoPage.jsx'

// 路由表（共用檔案，改之前先在群組說）。網址都是 hash 形式，例如 #/test（TECH-03）。
export default function App() {
  return (
    <Routes>
      <Route path="/" element={<HomePage />} />
      <Route path="/test" element={<TestPage />} />
      <Route path="/ui" element={<UiDemoPage />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  )
}

function NotFound() {
  return (
    <main>
      <h1>找不到這一頁</h1>
      <p>
        <Link to="/">回首頁</Link>
      </p>
    </main>
  )
}
