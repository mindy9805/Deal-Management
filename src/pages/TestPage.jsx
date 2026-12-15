import { Link } from 'react-router-dom'

// 步驟 0 的測試頁：確認 hash 路由與 Actions 變數有接上。步驟 1 接上登入後可以刪掉「Supabase 網址」那一行。
// 只判斷有沒有值，不顯示值本身（TECH-03）。
const supabaseUrlSet = Boolean(import.meta.env.VITE_SUPABASE_URL)

export default function TestPage() {
  return (
    <main>
      <h1>測試頁</h1>
      <p>直接開這個網址或按重新整理，都應該看得到這一頁。</p>
      <p>Supabase 網址：{supabaseUrlSet ? '已設定' : '未設定'}</p>
      <p>
        <Link to="/">回首頁</Link>
      </p>
    </main>
  )
}
