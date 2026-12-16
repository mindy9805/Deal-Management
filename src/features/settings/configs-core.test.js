// W10 產業設定檔頁籤與人員匯入的顯示規則測試（CORE-01、CALC-04、PERM-04；設計 R-10、R-11、AC-10、AC-11、AC-13）。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  STATUS_INFO, versionLabel, stepResult, importSummary, errorRows, paramRows, configNameNote, rosterSummary, pendingFor, versionNote, validateRejectNote, configFileLabel,
} from './configs-core.js'

test('五種狀態都有中文與顏色', () => {
  assert.deepEqual(Object.keys(STATUS_INFO).sort(), ['active', 'failed', 'pending_review', 'rejected', 'superseded'])
  assert.deepEqual(STATUS_INFO.pending_review, { label: '待總經理覆核', kind: 'warning' })
  assert.deepEqual(STATUS_INFO.active, { label: '生效中', kind: 'success' })
  assert.equal(versionLabel(3), '第 3 版')
})

test('檢查步驟的結果：通過、沒過、步驟 5 接上、參數變動依版本狀態', () => {
  assert.deepEqual(stepResult({ key: 'structure', ok: true }, 'active'), { label: '通過', kind: 'success' })
  assert.deepEqual(stepResult({ key: 'formula', ok: false }, 'failed'), { label: '沒過', kind: 'danger' })
  assert.deepEqual(stepResult({ key: 'cases', ok: null }, 'active'), { label: '步驟 5 接上', kind: 'neutral' })
  assert.deepEqual(stepResult({ key: 'params', ok: null }, 'pending_review'), { label: '要總經理覆核', kind: 'warning' })
  assert.deepEqual(stepResult({ key: 'params', ok: null }, 'active'), { label: '不用覆核', kind: 'success' })
  assert.deepEqual(stepResult({ key: 'params', ok: null }, 'failed'), { label: '沒有比對', kind: 'neutral' })
})

test('匯入後的一句話：生效、等覆核、沒過時生效版不變（INV-10）', () => {
  assert.deepEqual(importSummary({ status: 'active', version_no: 2 }, null), { kind: 'success', label: '已生效', text: '第 2 版已生效。' })
  assert.deepEqual(importSummary({ status: 'pending_review', version_no: 3 }, 2), {
    kind: 'warning', label: '待總經理覆核', text: '第 3 版的試算參數有變動，要總經理覆核通過才生效；現在生效的還是第 2 版。',
  })
  assert.deepEqual(importSummary({ status: 'failed', version_no: 4 }, 2), {
    kind: 'danger', label: '設定檔錯誤', text: '第 4 版檢查沒過，沒有生效；生效的還是第 2 版。請照下表修正後重新匯入。',
  })
  assert.equal(importSummary({ status: 'failed', version_no: 1 }, null).text, '第 1 版檢查沒過，沒有生效；目前還沒有生效版。請照下表修正後重新匯入。')
})

test('錯誤表：分頁、列號、欄位、原因、建議；沒有列號的顯示「整個分頁」', () => {
  assert.deepEqual(errorRows([
    { sheet: '計價項目', row: 3, field: '金額公式', reason: '不支援的函數「max」', suggestion: '改成 §4' },
    { sheet: '提醒設定', row: null, field: '分頁', reason: '缺少分頁', suggestion: '補上' },
  ]), [
    ['計價項目', '3', '金額公式', '不支援的函數「max」', '改成 §4'],
    ['提醒設定', '整個分頁', '分頁', '缺少分頁', '補上'],
  ])
})

test('參數變動表：新增、刪除寫清楚', () => {
  assert.deepEqual(paramRows([
    { code: 'rate_a', old: '0.1', new: '0.12' },
    { code: 'added', old: null, new: '3' },
    { code: 'gone', old: '5', new: null },
  ]), [['rate_a', '0.1', '0.12'], ['added', '（新增）', '3'], ['gone', '5', '（刪除）']])
})

test('檔名和這家使用的設定檔不同 → 提醒（CORE-01：用哪份設定由客戶設定決定）', () => {
  assert.equal(configNameNote('示範設定一', '示範設定一'), null)
  assert.match(configNameNote('別的設定', '示範設定一'), /示範設定一\.xlsx/)
  assert.equal(configNameNote('x', null), null)
})

test('每份設定檔找出還在等覆核的版本（只取最新的）', () => {
  const list = [
    { id: 'a', config_name: 'c1', version_no: 3, status: 'pending_review' },
    { id: 'b', config_name: 'c1', version_no: 2, status: 'active' },
    { id: 'c', config_name: 'c2', version_no: 1, status: 'active' },
  ]
  assert.deepEqual(pendingFor(list).map((v) => v.id), ['a'])
  assert.deepEqual(pendingFor([]), [])
})

test('人員匯入結果的說明：新增、更新、略過、別家列數（R-11、AC-13）', () => {
  assert.deepEqual(rosterSummary({ ok: true, inserted: 1, updated: 2, skipped: [{ row: 6, reason: '總經理列由總經理維護，匯入時略過' }], other_company_rows: 10, errors: [] }), {
    kind: 'success', label: '已匯入',
    lines: ['新增 1 人、更新 2 人，馬上生效。', '第 6 列：總經理列由總經理維護，匯入時略過', '其他公司的 10 列沒有匯入（只匯入本公司的人）。', '檔案裡沒有的人不會被停用；要停用請在下面的名單編輯。'],
  })
  const bad = rosterSummary({ ok: false, inserted: 0, updated: 0, skipped: [], other_company_rows: 0, errors: [{ row: 3 }] })
  assert.equal(bad.kind, 'danger')
  assert.deepEqual(bad.lines, ['檔案有錯誤，整份都沒有匯入。請照下表修正後重新匯入。'])
  assert.deepEqual(rosterSummary({ ok: true, inserted: 0, updated: 0, skipped: [], other_company_rows: 3, errors: [] }).lines[0], '檔案裡沒有本公司的人，沒有匯入任何人。')
})

test('版本表的說明欄：錯誤數、參數變動數、退回原因、覆核紀錄', () => {
  const errs = { errors: [{}, {}] }
  assert.equal(versionNote({ status: 'failed', check_result: errs }), '2 個錯誤，沒有生效')
  assert.equal(versionNote({ status: 'pending_review', param_changes: [{}, {}, {}] }), '3 個試算參數有變動，等總經理覆核')
  assert.equal(versionNote({ status: 'rejected', review_note: '折扣太低' }), '總經理退回：折扣太低')
  assert.equal(versionNote({ status: 'active', reviewed_at: '2026-12-16T00:00:00Z', review_note: null }), '總經理覆核通過')
  assert.equal(versionNote({ status: 'active', reviewed_at: '2026-12-16T00:00:00Z', review_note: '可以' }), '總經理覆核通過：可以')
  assert.equal(versionNote({ status: 'active', reviewed_at: null, param_changes: [] }), '通過檢查，直接生效')
  assert.equal(versionNote({ status: 'superseded' }), '已被較新的版本取代')
  // 資料不完整也不會壞
  assert.equal(versionNote({ status: 'failed', check_result: null }), '0 個錯誤，沒有生效')
})

test('退回一定要寫原因（PERM-04 覆核紀錄）', () => {
  assert.equal(validateRejectNote(''), '請寫退回原因，業務主管才知道要改哪裡')
  assert.equal(validateRejectNote('   '), '請寫退回原因，業務主管才知道要改哪裡')
  assert.equal(validateRejectNote('參數 A 太高'), null)
})

test('人員匯入：本公司的列都被略過時，不說「檔案裡沒有本公司的人」', () => {
  const r = rosterSummary({ ok: true, inserted: 0, updated: 0, skipped: [{ row: 3, reason: '總經理列由總經理維護，匯入時略過' }], other_company_rows: 0, errors: [] })
  assert.equal(r.lines[0], '沒有新增或更新任何人：本公司的列都略過了，原因如下。')
  assert.equal(r.lines[1], '第 3 列：總經理列由總經理維護，匯入時略過')
})

test('人員匯入：對到已停用的人要列出來，說明仍是停用（Q-044-2 選 A）', () => {
  const r = rosterSummary({ ok: true, inserted: 0, updated: 2, skipped: [], other_company_rows: 0, still_inactive: [{ row: 4, name: '乙' }], errors: [] })
  assert.ok(r.lines.includes('第 4 列：乙目前是停用，匯入只更新資料，仍是停用；要恢復請在下面的名單編輯。'))
  // 舊格式（沒有 still_inactive）也不會壞
  assert.equal(rosterSummary({ ok: true, inserted: 1, updated: 0, skipped: [], other_company_rows: 0, errors: [] }).kind, 'success')
})

test('客戶設定的「產業設定檔」帶或不帶 .xlsx 都對得上，畫面不會出現 .xlsx.xlsx（CORE-01）', () => {
  assert.equal(configNameNote('設定甲', '設定甲.xlsx'), null)
  assert.equal(configNameNote('設定甲', ' 設定甲.XLSX '), null)
  const note = configNameNote('設定乙', '設定甲.xlsx')
  assert.match(note, /（設定甲\.xlsx）/)
  assert.doesNotMatch(note, /\.xlsx\.xlsx/)
  assert.equal(configFileLabel('設定甲'), '設定甲.xlsx')
  assert.equal(configFileLabel('設定甲.xlsx'), '設定甲.xlsx')
  assert.equal(configFileLabel(null), null)
})
