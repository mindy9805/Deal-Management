// 案件表頭（W04～W07 共用）的規則：階段列、頁籤（STG-01、REQ-11）。
// 純 JavaScript，沒有畫面，node --test 可以直接測；畫面在 CaseHead.jsx。
// 網址一律用 roles.js 的 pathOf，不自己寫（TECH-03）。
import { pathOf } from '../lib/roles.js'

// 案件階段（STG-01，資料庫 cases.stage 的五個值），依先後順序
export const STAGES = ['可行性評估', '提案', '範圍確認', '議價', '簽約']

// 案件內的四個畫面頁籤；lockable：需求單確認前，試算相關的畫面標鎖頭（REQ-11）
export const CASE_TABS = [
  { page: 'w04', label: '需求單（W04）', lockable: false },
  { page: 'w05', label: '追問信（W05）', lockable: false },
  { page: 'w06', label: '報價試算（W06）', lockable: true },
  { page: 'w07', label: '報價單（W07）', lockable: true },
]

// current：這個案件目前的階段（cases.stage）。不在清單內就都不標，不猜
export function stageSteps(current) {
  return STAGES.map((name) => ({ name, current: name === current }))
}

// current：現在這個畫面（'w04'…'w07'）；locked：這個案件現在不能試算（REQ-11）
export function caseTabs({ caseNo, current, locked }) {
  return CASE_TABS.map((t) => ({
    key: t.page,
    label: t.label,
    to: pathOf(t.page, { caseNo }),
    selected: t.page === current,
    locked: Boolean(locked) && t.lockable,
  }))
}
