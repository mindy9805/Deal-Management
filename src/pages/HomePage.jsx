import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { checkSupabaseConnection } from '../lib/supabase.js'

// 步驟 0 的首頁：顯示前端有沒有連上 Supabase（TECH-02）。只顯示狀態文字，不顯示網址或金鑰（TECH-03）。
function describe(result) {
  if (result === null) return '正在連線 Supabase…'
  if (result.ok) return '已連上 Supabase'
  if (result.reason === 'not-configured') {
    return '尚未連上 Supabase：還沒設定 .env.local 的網址或公開金鑰，或網址格式不對'
  }
  if (result.reason === 'network') return '尚未連上 Supabase：連不到伺服器，請檢查網址或網路'
  const status = result.reason.replace('http-', '')
  if (status === '401' || status === '403') return `尚未連上 Supabase：公開金鑰不對（HTTP ${status}）`
  if (status === '404') return '尚未連上 Supabase：網址不對（HTTP 404）'
  return `尚未連上 Supabase：Supabase 伺服器暫時有問題（HTTP ${status}）`
}

export default function HomePage() {
  const [result, setResult] = useState(null)

  useEffect(() => {
    let active = true
    checkSupabaseConnection().then((value) => {
      if (active) setResult(value)
    })
    return () => {
      active = false
    }
  }, [])

  return (
    <main>
      <h1>Hello 千早</h1>
      <p>{describe(result)}</p>
      <p>
        <Link to="/test">前往測試頁</Link>
      </p>
    </main>
  )
}
