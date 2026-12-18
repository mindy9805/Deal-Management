// W09 主管週報：把後端 weekly-report 的回應轉成畫面要的資料（步驟 7-c，T-8）。執行：node --test
// 規則：RPT-01～RPT-07、RPT-04（每家一份）、DEMO-01（測試信箱模式）、FLOW-03、FUP-04、FUP-08、FUP-09、STG-04、STG-06、INT-07、CORE-03、PERM-01
// 設計：A-120「畫面」、AC-7、AC-10。只用虛構的「範例」資料。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildW09, describePublish } from './w09-view.js'

const CONTENT = {
  client_code: 'T1', base_date: '2026-10-14',
  range: { start: '2026-10-08', end: '2026-10-14', label: '10/8–10/14' },
  new_cases: { count: 2, items: [{ case_no: 'T1-2610-001', customer: '範例食品' }, { case_no: 'T1-2610-002', customer: '虛構科技' }] },
  stages: { counts: [{ stage: '可行性評估', count: 2 }, { stage: '提案', count: 3 }, { stage: '範圍確認', count: 0 }, { stage: '議價', count: 1 }, { stage: '簽約', count: 0 }], won_this_week: 1, lost_this_week: 0 },
  sent_quotes: { count: 2, total_net: 1031000, items: [
    { case_no: 'T1-2609-001', customer: '示範書店', version_no: 1, quote_no: 'Q-2', sent_on: '2026-10-08', price_net: 845000, violation: true },
    { case_no: 'T1-2610-003', customer: '測試旅宿', version_no: 1, quote_no: 'Q-1', sent_on: '2026-10-09', price_net: 186000, violation: false },
  ] },
  awaiting_approval: { count: 1, items: [{ case_no: 'T1-2609-004', customer: '模擬建設', version_no: 2, price_net: 480000 }] },
  overdue_followups: { connected: false, count: 0, items: [], text: '追問分類尚未接上' },
  expiring_quotes: { count: 1, items: [{ case_no: 'T1-2610-003', customer: '測試旅宿', owner: '範例業務乙', date: '2026-10-15' }] },
  todos: [
    { owner_id: 'p-a', owner: '範例業務乙', rows: [
      { category: '違規', label: '違規', case_no: 'T1-2609-001', customer: '示範書店', date: '2026-10-08', todo: '報價第 1 版未核准就寄出：由業務主管決定後續', note: null },
      { category: '快到期', label: '快到期', case_no: 'T1-2610-003', customer: '測試旅宿', date: '2026-10-15', todo: '報價有效期限 10/15 快到了：在期限前跟客戶確認', note: null },
    ] },
    { owner_id: null, owner: '待指派', rows: [
      { category: '補件與各種失敗', label: '待指派新案', case_no: 'T1-2610-001', customer: '範例食品', date: '2026-10-08', todo: '業務主管指派負責業務（指派前不能寄追問信）', note: null },
    ] },
  ],
  manual_ops: { count: 2 },
  holidays: { last_date: '2026-12-31', text: '假日表涵蓋到 2026-12-31' },
}
const MAIL_SENT = {
  status: 'sent', to: ['manager@example.com'], cc: ['gm@example.com'], actual_to: ['test@example.com'], actual_cc: [],
  subject: '[測試] 主管週報 10/8–10/14', sent_on: '2026-10-14', sent_at: '2026-12-18T01:00:00Z', error_code: null, error: null,
}
const REPORT = { id: 'w1', base_date: '2026-10-14', label: '10/8–10/14', content: CONTENT, text: '主管週報 10/8–10/14\n', sent: true, mail: MAIL_SENT }
const body = (over = {}) => ({
  ok: true, role: 'manager', can_manage: true, base_date: '2026-10-14',
  reports: [{ id: 'w1', base_date: '2026-10-14', label: '10/8–10/14' }, { id: 'w0', base_date: '2026-10-07', label: '10/1–10/7' }],
  report: REPORT, ...over,
})

test('①～⑨ 依 18.5 的順序各一行，數字原樣顯示後端算好的值（RPT-02、CORE-03）', () => {
  const v = buildW09({ body: body() })
  assert.deepEqual(v.lines.map((l) => l.key), ['n1', 'n2', 'n3', 'n4', 'n5', 'n6'])
  assert.equal(v.lines[0].text, '① 新進案件：2 件')
  assert.deepEqual(v.lines[0].items, ['T1-2610-001 範例食品', 'T1-2610-002 虛構科技'])
  assert.equal(v.lines[1].text, '② 各階段件數（未結案）：可行性評估 2、提案 3、範圍確認 0、議價 1、簽約 0；本週成交 1、本週未成交結案 0')
  assert.equal(v.lines[2].text, '③ 本週寄出報價：2 份，未稅合計 1,031,000 元')
  assert.deepEqual(v.lines[2].items, [
    '10/8 T1-2609-001 示範書店 第 1 版 845,000 元（違規）',
    '10/9 T1-2610-003 測試旅宿 第 1 版 186,000 元',
  ])
  assert.equal(v.lines[3].text, '④ 等待核准的報價：1 件')
  assert.deepEqual(v.lines[3].items, ['T1-2609-004 模擬建設 第 2 版 480,000 元'])
  assert.equal(v.lines[5].text, '⑥ 快到期的報價：1 件')
  assert.deepEqual(v.lines[5].items, ['T1-2610-003 測試旅宿（範例業務乙）有效期限 10/15'])
  assert.equal(v.line8.text, '⑧ 本週人工操作：2 件')
  assert.equal(v.line9.text, '⑨ 假日表涵蓋到 2026/12/31（四）')
})

test('追問分類還沒接上：⑤ 照實寫，不假裝 0 件（設計 R-6）', () => {
  const v = buildW09({ body: body() })
  assert.equal(v.lines[4].text, '⑤ 已逾期的追問：追問分類尚未接上')
  assert.deepEqual(v.lines[4].items, [])
})

test('追問分類接上後：⑤ 列出逾期的追問與休假註記（FUP-04、FUP-06）', () => {
  const content = { ...CONTENT, overdue_followups: { connected: true, count: 1, text: null, items: [{ case_no: 'T1-2609-005', customer: '範例旅行社', owner: '範例業務乙', date: '2026-10-12', note: '窗口休假到 10/16，建議改打電話' }] } }
  const v = buildW09({ body: body({ report: { ...REPORT, content } }) })
  assert.equal(v.lines[4].text, '⑤ 已逾期的追問：1 件')
  assert.deepEqual(v.lines[4].items, ['T1-2609-005 範例旅行社（範例業務乙）到期 10/12；窗口休假到 10/16，建議改打電話'])
})

test('沒有新案顯示 0 件，其他項目照常（INT-07）', () => {
  const content = { ...CONTENT, new_cases: { count: 0, items: [] } }
  const v = buildW09({ body: body({ report: { ...REPORT, content } }) })
  assert.equal(v.lines[0].text, '① 新進案件：0 件')
  assert.equal(v.lines[2].text, '③ 本週寄出報價：2 份，未稅合計 1,031,000 元')
})

test('⑦ 依負責業務分段、待指派在最後並加底色；順序照後端給的，不重排（RPT-03）', () => {
  const v = buildW09({ body: body() })
  assert.equal(v.todos.title, '業務要去做什麼')
  assert.deepEqual(v.todos.rows.map((r) => [r.owner, r.urgency, r.caseLabel, r.unassigned]), [
    ['範例業務乙', '違規', 'T1-2609-001 示範書店', false],
    ['範例業務乙', '快到期', 'T1-2610-003 測試旅宿', false],
    ['待指派', '待指派新案', 'T1-2610-001 範例食品', true],
  ])
  assert.equal(v.todos.rows[2].todo, '業務主管指派負責業務（指派前不能寄追問信）')
  assert.equal(v.todos.empty, null)
})

test('⑦ 沒有要做的事：顯示一句話（RPT-03）', () => {
  const v = buildW09({ body: body({ report: { ...REPORT, content: { ...CONTENT, todos: [] } } }) })
  assert.deepEqual(v.todos.rows, [])
  assert.equal(v.todos.empty, '這週沒有要做的事')
})

test('⑦ 有備註（例如休假）接在要做的事後面（FUP-06）', () => {
  const todos = [{ owner_id: 'p-a', owner: '範例業務乙', rows: [{ category: '追問逾期', label: '追問逾期', case_no: 'T1-2609-005', customer: '範例旅行社', date: '2026-10-12', todo: '追問已逾期：寄逾期催辦信或打電話', note: '窗口休假到 10/16，建議改打電話' }] }]
  const v = buildW09({ body: body({ report: { ...REPORT, content: { ...CONTENT, todos } } }) })
  assert.equal(v.todos.rows[0].todo, '追問已逾期：寄逾期催辦信或打電話（窗口休假到 10/16，建議改打電話）')
})

test('區間選單：列出已存的各週，預設最新一份（W09）', () => {
  const v = buildW09({ body: body() })
  assert.deepEqual(v.range.options.map((o) => [o.id, o.label, o.selected]), [
    ['w1', '2026/10/8–10/14', true],
    ['w0', '2026/10/1–10/7', false],
  ])
  assert.equal(v.subtitle, undefined) // 基準日頁首已經顯示，標題旁不重複（CORE-05）
})

test('寄送紀錄：寄給誰、副本、測試信箱模式改寄哪裡（RPT-04、DEMO-01）', () => {
  const v = buildW09({ body: body() })
  assert.equal(v.notice.kind, 'info')
  assert.equal(v.notice.title, '寄送紀錄')
  assert.match(v.notice.text, /已寄出/)
  assert.match(v.notice.text, /原收件人 manager@example\.com/)
  assert.match(v.notice.text, /原副本 gm@example\.com/)
  assert.match(v.notice.text, /測試信箱模式：實際寄到 test@example\.com/)
  assert.match(v.notice.text, /10\/14/)
})

test('寄送失敗：顯示原因與下一步，不自動重寄（FUP-08）', () => {
  const mail = { ...MAIL_SENT, status: 'failed', actual_to: [], error_code: 'gmail_auth', error: null }
  const v = buildW09({ body: body({ report: { ...REPORT, sent: false, mail } }) })
  assert.equal(v.notice.kind, 'warning')
  assert.match(v.notice.text, /寄送失敗/)
  assert.match(v.notice.text, /gmail_auth/)
  assert.match(v.notice.text, /系統管理員/)
  assert.match(v.notice.text, /重寄/)
})

test('寄送中或結果不確定：兩個按鈕都鎖住，叫人找系統管理員（FUP-08）', () => {
  const mail = { ...MAIL_SENT, status: 'sending', actual_to: [] }
  const v = buildW09({ body: body({ report: { ...REPORT, sent: false, mail } }) })
  assert.equal(v.notice.kind, 'warning')
  assert.match(v.notice.text, /不確定|正在寄/)
  assert.equal(v.buttons.generate.enabled, false)
  assert.equal(v.buttons.resend.enabled, false)
  assert.match(v.buttons.generate.reason, /系統管理員/)
})

test('還沒有寄信紀錄：說還沒寄，業務主管可以按產出（RPT-01）', () => {
  const v = buildW09({ body: body({ report: { ...REPORT, sent: false, mail: null } }) })
  assert.match(v.notice.text, /還沒有寄出紀錄/)
  assert.equal(v.buttons.generate.enabled, true)
})

test('按鈕：業務主管看得到產出、重寄、下載；總經理只能看與下載（PERM-01、AC-7）', () => {
  const m = buildW09({ body: body() })
  assert.deepEqual([m.buttons.generate.visible, m.buttons.resend.visible, m.buttons.download.visible], [true, true, true])
  assert.deepEqual([m.buttons.generate.enabled, m.buttons.resend.enabled, m.buttons.download.enabled], [true, true, true])
  const gm = buildW09({ body: body({ role: 'gm', can_manage: false }) })
  assert.deepEqual([gm.buttons.generate.visible, gm.buttons.resend.visible, gm.buttons.download.visible], [false, false, true])
})

test('處理中：產出、重寄都不能再按（避免連按寄兩封）', () => {
  const v = buildW09({ body: body(), busy: true })
  assert.equal(v.buttons.generate.enabled, false)
  assert.equal(v.buttons.resend.enabled, false)
})

test('還沒有任何週報：空狀態＋業務主管看得到「產出週報」；沒有重寄與下載（W09）', () => {
  const v = buildW09({ body: body({ reports: [], report: null }) })
  assert.equal(v.empty, '這週還沒有產出週報')
  assert.equal(v.lines.length, 0)
  assert.equal(v.buttons.generate.visible, true)
  assert.equal(v.buttons.generate.kind, 'primary')
  assert.equal(v.buttons.resend.visible, false)
  assert.equal(v.buttons.download.visible, false)
  assert.equal(v.notice, null)
  const gm = buildW09({ body: body({ role: 'gm', can_manage: false, reports: [], report: null }) })
  assert.equal(gm.buttons.generate.visible, false)
})

test('下載：檔名帶基準日，內容是後端存好的純文字（CORE-03）', () => {
  const v = buildW09({ body: body() })
  assert.equal(v.download.fileName, '主管週報_2026-10-14.txt')
  assert.equal(v.download.text, REPORT.text)
})

test('產出、重寄後的訊息：寄出、已寄過只更新、寄送失敗、結果不確定（R-7、FUP-08）', () => {
  assert.deepEqual(describePublish({ ok: true, data: { sent: true, already_sent: false, mail_error: null } }),
    { kind: 'success', text: '週報已產出並寄出（測試信箱模式：實際寄到組內測試信箱）。' })
  assert.deepEqual(describePublish({ ok: true, data: { sent: false, already_sent: true, mail_error: null } }),
    { kind: 'info', text: '這一份已經寄過，只更新了內容；要再寄請按「重寄」。' })
  const failed = describePublish({ ok: true, data: { sent: false, already_sent: false, mail_error: { code: 'gmail_auth', message: 'Gmail 授權失效，請找系統管理員', unknown: false } } })
  assert.equal(failed.kind, 'warning')
  assert.match(failed.text, /週報已產出，但寄送失敗：Gmail 授權失效/)
  const unknown = describePublish({ ok: true, data: { sent: false, already_sent: false, mail_error: { code: 'send_unknown', message: '上次結果不確定', unknown: true } } })
  assert.match(unknown.text, /先不要再寄/)
  assert.deepEqual(describePublish({ ok: false, error: '只有業務主管可以產出或重寄週報' }), { kind: 'error', text: '只有業務主管可以產出或重寄週報' })
})

test('AC-10 畫面轉換函式本身不做加減乘除（CORE-03、SYS-INV-001）', () => {
  for (const file of ['./w09-view.js', './W09View.jsx']) {
    const code = readFileSync(new URL(file, import.meta.url), 'utf8')
      .split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).map((line) => line.replace(/\/\/.*$/, '')).join('\n')
    const bare = code.replace(/'[^']*'|"[^"]*"|`[^`]*`|\/[^/\n]+\/[gimsuy]*/g, '')
    assert.ok(!/(\w|\))\s*[*/]\s*(\w|\()/.test(bare), `${file} 出現乘除`)
    assert.ok(!/\b(price_net|total_net|count|amount)\w*\s*[-+]\s*\w/.test(bare), `${file} 出現金額或件數加減`)
    assert.ok(!/\.reduce\(/.test(bare), `${file} 出現累加`)
  }
})
