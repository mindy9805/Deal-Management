// 角色、選單與按鈕權限（照 mockup js/roles.js；PERM-01、PERM-03、PERM-04）。
// 這裡只決定「選單和按鈕怎麼顯示」。真正擋資料的是資料庫的列級權限（PERM-02、NFR-05），
// 擋網址的路由守門在 src/App.jsx（步驟 1-b）。

// 各畫面的網址（hash 網址，TECH-03）。整個專案只寫在這裡，路由表（src/App.jsx）也從這裡讀。
// 步驟 1-b 定案，之後不改。W04～W07 是案件內的畫面，網址帶案件編號 :caseNo。
const PATHS = {
  login: '/login',
  w01: '/todo',
  w02: '/inbox',
  w03: '/cases',
  w04: '/cases/:caseNo/requirements',
  w05: '/cases/:caseNo/followups',
  w06: '/cases/:caseNo/calc',
  w07: '/cases/:caseNo/quote',
  w08: '/approvals',
  w09: '/reports',
  w10: '/settings',
}

// 三種系統角色（PERM-01）。pages：可進的畫面；edit＝可操作、readonly＝唯讀。
const ROLES = {
  sales: {
    key: 'sales',
    label: '業務',
    home: 'w01',
    menu: [
      { page: 'w01', label: '今日待辦' },
      { page: 'w02', label: '進件匣' },
      { page: 'w03', label: '案件清單' },
    ],
    pages: { w01: 'edit', w02: 'edit', w03: 'edit', w04: 'edit', w05: 'edit', w06: 'edit', w07: 'edit' },
  },
  manager: {
    key: 'manager',
    label: '業務主管',
    home: 'w01',
    menu: [
      { page: 'w01', label: '今日待辦（全公司）' },
      { page: 'w02', label: '進件匣' },
      { page: 'w03', label: '案件清單' },
      { page: 'w08', label: '核准匣' },
      { page: 'w09', label: '主管週報' },
      { page: 'w10', label: '設定' },
    ],
    pages: {
      w01: 'edit', w02: 'edit', w03: 'edit', w04: 'readonly', w05: 'readonly', w06: 'readonly', w07: 'readonly',
      w08: 'edit', w09: 'edit', w10: 'edit',
    },
  },
  gm: {
    key: 'gm',
    label: '總經理',
    home: 'w01',
    menu: [
      { page: 'w01', label: '今日待辦' },
      { page: 'w08', label: '核准匣' },
      { page: 'w03', label: '案件清單' },
      { page: 'w09', label: '主管週報' },
      { page: 'w10', label: '設定' },
    ],
    pages: { w01: 'edit', w03: 'edit', w04: 'readonly', w05: 'readonly', w06: 'readonly', w07: 'readonly', w08: 'edit', w09: 'edit', w10: 'edit' },
  },
}

// 動作權限（PERM-03、PERM-04）。
// edit＝業務的動作（補登、結案、改價、寄出、送核…）；reassign＝改派負責業務，只有業務主管。
const PERMS = {
  edit: { sales: true, manager: false, gm: false },
  reassign: { sales: false, manager: true, gm: false },
}

export const ROLE_KEYS = ['sales', 'manager', 'gm']

export function getRole(role) {
  return ROLES[role] || null
}

// 路由表用的網址樣式，例 routePath('w06') → '/cases/:caseNo/calc'
export function routePath(page) {
  return PATHS[page] || '/'
}

// 實際要去的網址，例 pathOf('w06', { caseNo: 'C-001' }) → '/cases/C-001/calc'
export function pathOf(page, params = {}) {
  return routePath(page).replace(/:(\w+)/g, (_, key) => encodeURIComponent(params[key] ?? ''))
}

// 該角色的左側選單：[{ page, label, path }]
export function menuFor(role) {
  const r = ROLES[role]
  return r ? r.menu.map((m) => ({ ...m, path: pathOf(m.page) })) : []
}

export function canAccess(role, page) {
  return !!(ROLES[role] && ROLES[role].pages[page])
}

export function isReadOnly(role, page) {
  return !!(ROLES[role] && ROLES[role].pages[page] === 'readonly')
}

// 這個角色能不能做這個動作；不能做就把按鈕設成 disabled。
export function can(perm, role) {
  return !!(PERMS[perm] && PERMS[perm][role])
}
