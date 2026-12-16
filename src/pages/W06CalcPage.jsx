// W06 報價試算（負責：Hsuan）。步驟 1-b 先放空頁面，內容由負責人在之後的步驟做。
// 外框用 PageFrame；網址帶案件編號（#/cases/案件編號/…），用 useParams() 讀。
import { useParams } from 'react-router-dom'
import PageFrame from '../components/PageFrame.jsx'

export default function W06CalcPage() {
  const { caseNo } = useParams()
  return (
    <PageFrame page="w06" title="報價試算" subtitle={`案件 ${caseNo}`}>
      <p className="app-muted">尚未製作</p>
    </PageFrame>
  )
}
