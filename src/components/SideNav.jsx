// 左側選單：依角色列出可以去的畫面（照 mockup js/app.js 的 shell() 選單；PERM-01）。
// page：目前所在的畫面（例 'w01'），會標成選中。
import { Link } from 'react-router-dom'
import { menuFor } from '../lib/roles.js'

export default function SideNav({ role, page }) {
  return (
    <nav aria-label="主選單">
      {menuFor(role).map((m) => (
        <Link key={m.page} className="cd-nav-item" to={m.path} aria-current={m.page === page ? 'page' : undefined}>
          {m.label}
        </Link>
      ))}
    </nav>
  )
}
