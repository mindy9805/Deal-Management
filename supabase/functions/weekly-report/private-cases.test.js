// 用案件追蹤表的 15 筆既有案件跑週報（步驟 7-a、7-b；設計 A-120 AC-1、AC-2、AC-3、AC-5、AC-12；
// PRD AC-04 報價部分、AC-05、RPT-06、STG-04、STG-05、QUOTE-03、QUOTE-04）。執行：node --test
// 讀 _private/設定檔/ 的追蹤表、試用客戶設定與三份產業設定，用 scripts/legacy-import/legacy-book.js 轉成資料（和 e-2 匯入同一支）。
// _private/ 只在組員電腦，沒有就跳過；CI 也跳過（同 calc/private-cases.test.js）。
// 測試裡不寫追蹤表的公司名、人名、案件編號（TECH-03）；只比對 PRD AC-05 本身寫的數字。
// 預期數字照驗收對照表 AC-05，不得修改；對不上就停下來列出中間值（CLAUDE.md）。
// AC-04 的報價部分（快到期、已過期、違規列進 ⑦）在 7-b 測；追問部分等 Mindy 4-b（設計 R-6、T-5）。
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readXlsx, toBook } from '../../../tests/helpers/read-xlsx.js'
import { parseLegacyBook } from '../../../scripts/legacy-import/legacy-book.js'
import { parseConfigBook } from '../config-import/config-book.js'
import { followupTodos } from '../followup-manage/classify.js'
import { buildReport, classify, reportText } from './rules.js'

const dir = fileURLToPath(new URL('../../../_private/設定檔/', import.meta.url))
const TRACKER = '案件追蹤表_0915-1013.xlsx'
const ROSTER = '試用客戶設定.xlsx'
const CONFIG_FILES = ['產業設定_客服委外.xlsx', '產業設定_活動製作.xlsx', '產業設定_裝潢.xlsx']
const skip = process.env.CI === 'true'
  ? 'CI 不執行素材案件'
  : [TRACKER, ROSTER, ...CONFIG_FILES].some((f) => !existsSync(join(dir, f))) && '沒有 _private/設定檔/（只在組員電腦）'

const BASE = '2026-10-14' // 教學情境的基準日（CORE-05）
const ROLE = { 業務: 'sales', 業務主管: 'manager', 總經理: 'gm' }

// 追蹤表解析出來的案件（含追問寄出日、回覆日）
function trackerCases() {
  const book = toBook(readXlsx(join(dir, ROSTER)))
  const clients = book['客戶'].filter((r) => r.row > 2 && r.values[0]).map((r) => ({ code: r.values[0], name: r.values[1] }))
  const roster = book['人員'].filter((r) => r.row > 2 && r.values[0])
    .map((r) => ({ client_code: r.values[0], name: r.values[1], system_role: ROLE[r.values[2]] }))
  return parseLegacyBook(toBook(readXlsx(join(dir, TRACKER))), { fileName: TRACKER, clients, people: roster }).cases
}

// 追蹤表 → 週報規則的資料（等同 e-2 匯入後再由 data.js 讀出來；id 用案件編號、人名組成）
function loadData() {
  const book = toBook(readXlsx(join(dir, ROSTER)))
  const clients = book['客戶'].filter((r) => r.row > 2 && r.values[0]).map((r) => ({ code: r.values[0], name: r.values[1] }))
  const roster = book['人員'].filter((r) => r.row > 2 && r.values[0])
    .map((r) => ({ client_code: r.values[0], name: r.values[1], system_role: ROLE[r.values[2]] }))
  const parsed = parseLegacyBook(toBook(readXlsx(join(dir, TRACKER))), { fileName: TRACKER, clients, people: roster })
  assert.equal(parsed.ok, true, '追蹤表沒通過匯入檢查')
  const people = roster.map((p) => ({ ...p, id: `${p.client_code}:${p.name}` }))
  const cases = parsed.cases.map((c) => ({
    id: c.case_no, client_code: c.client_code, case_no: c.case_no, customer_name: c.customer_name,
    owner_person_id: `${c.client_code}:${c.owner_name}`, stage: c.stage, status: c.status,
    created_on: c.created_on, last_updated_on: c.last_updated_on, is_imported: true,
  }))
  const withQuote = parsed.cases.filter((c) => c.quote)
  const quotes = withQuote.map((c) => ({
    id: `q:${c.case_no}`, client_code: c.client_code, case_id: c.case_no, version_no: 1, status: 'sent',
    price_net: c.quote.price_net, sent_on: c.quote.sent_on, valid_until: null, quote_no: c.quote.quote_no,
    is_imported: true, imported_approval_text: c.quote.imported_approval_text,
  }))
  const approvals = withQuote.flatMap((c) => c.approvals.map((a) => ({
    client_code: c.client_code, quote_id: `q:${c.case_no}`, step: a.step, decision: 'approved', is_imported: true,
  })))
  return {
    clients,
    book,
    data: { people, cases, quotes, approvals, audit_logs: [], mail_logs: [], materials: [], calc_results: [], industry_configs: [], followup_todos: null, holidays_last_date: null },
  }
}

// 7-b：代替 Eric 的 e-2f 補上匯入報價的有效期限（設計「怎麼驗證」：測試裡直接寫好有效期限）。
// 每家用試用客戶設定指定的產業設定檔；案件記下該版設定；有效期限＝報價寄出日＋quote_valid_days（日曆天，QUOTE-03）
const addDays = (s, n) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
function withValidUntil() {
  const { clients, book, data } = loadData()
  const fileOf = new Map(book['客戶'].filter((r) => r.row > 2 && r.values[0]).map((r) => [r.values[0], r.values[3]]))
  const configs = clients.map(({ code }) => {
    const r = parseConfigBook(toBook(readXlsx(join(dir, fileOf.get(code)))))
    assert.deepEqual(r.errors, [], `${code} 的產業設定沒通過匯入檢查`)
    return { id: `cfg:${code}`, client_code: code, content: r.content }
  })
  const validDays = (code) => Number(configs.find((c) => c.client_code === code).content.reminders.find((x) => x.code === 'quote_valid_days').value)
  return {
    clients,
    data: {
      ...data,
      industry_configs: configs,
      // 代替 e-2f 記下案件的設定版本：匯入程式現在沒寫這一欄（設計「觀察到的事實」）。
      // e-2f 只補有效期限、不記設定版本的話，週報讀不到提醒天數會整份失敗（rules.test.js 的 R-4 測試鎖住這個行為）
      cases: data.cases.map((c) => ({ ...c, industry_config_id: `cfg:${c.client_code}` })),
      quotes: data.quotes.map((q) => ({ ...q, valid_until: q.sent_on ? addDays(q.sent_on, validDays(q.client_code)) : null })),
    },
  }
}
const QUOTE_LABELS = ['違規', '已過期報價', '快到期', '報價沒有有效期限']

test('AC-1 區間：基準日 10/14 → 10/8–10/14（RPT-01、CORE-05）', { skip }, () => {
  const { clients, data } = loadData()
  for (const { code } of clients) {
    const r = buildReport({ ...data, client_code: code }, BASE)
    assert.deepEqual(r.range, { start: '2026-10-08', end: '2026-10-14', label: '10/8–10/14' })
    assert.match(reportText(r), /^主管週報 10\/8–10\/14/)
  }
})

test('AC-2（PRD AC-05）本週寄出報價：三家各一份，合計 2 份、1,031,000 元；845,000 元那份標違規（RPT-06、STG-04、RPT-04）', { skip }, () => {
  const { clients, data } = loadData()
  assert.equal(clients.length, 3)
  const reports = clients.map(({ code }) => buildReport({ ...data, client_code: code }, BASE))
  const sent = reports.map((r) => r.sent_quotes)

  // 每家一份：每份只有那一家的案件（RPT-04、PERM-02）
  reports.forEach((r, i) => {
    const mine = new Set(data.cases.filter((c) => c.client_code === clients[i].code).map((c) => c.case_no))
    for (const it of r.sent_quotes.items) assert.ok(mine.has(it.case_no), '週報出現別家的案件')
  })

  // 每家：一家 0 份、一家 1 份 186,000、一家 1 份 845,000（設計 AC-2）
  assert.deepEqual(sent.map((s) => [s.count, s.total_net]).sort((a, b) => a[1] - b[1]), [[0, 0], [1, 186000], [1, 845000]])
  // 三家合計（PRD AC-05：2 份、1,031,000 元）
  assert.equal(sent.reduce((n, s) => n + s.count, 0), 2)
  assert.equal(sent.reduce((n, s) => n + s.total_net, 0), 1031000)
  // 未核准就寄出的照算並標違規；另一份不是違規（RPT-06、STG-04）
  const items = sent.flatMap((s) => s.items)
  assert.deepEqual(items.map((i) => [i.price_net, i.violation]).sort((a, b) => a[0] - b[0]), [[186000, false], [845000, true]])
  for (const i of items) assert.ok(i.sent_on >= '2026-10-08' && i.sent_on <= '2026-10-14')
  // 信件文字上的金額（三家各自的那一行）
  const texts = reports.map(reportText)
  assert.ok(texts.some((t) => /③ 本週寄出報價：1 份，未稅合計 845,000 元/.test(t)))
  assert.ok(texts.some((t) => /③ 本週寄出報價：1 份，未稅合計 186,000 元/.test(t)))
  assert.ok(texts.some((t) => /③ 本週寄出報價：0 份，未稅合計 0 元/.test(t)))
})

test('既有案件的週報：新進 0 件（匯入的不算新進，STG-05）；同一份資料跑兩次結果一樣（NFR-01）', { skip }, () => {
  const { clients, data } = loadData()
  for (const { code } of clients) {
    const r = buildReport({ ...data, client_code: code }, BASE)
    assert.equal(r.new_cases.count, 0)
    assert.equal(r.overdue_followups.text, '追問分類尚未接上')
    assert.deepEqual(buildReport({ ...data, client_code: code }, BASE), r)
  }
})

test('AC-3（PRD AC-04 報價部分）快到期 10/15、10/16、10/16；已過期 10/12；違規 1 件；不在提案或已結案的不列（QUOTE-03、QUOTE-04、STG-04）', { skip }, () => {
  const { clients, data } = withValidUntil()
  const rows = clients.flatMap(({ code }) => classify({ ...data, client_code: code }, BASE)).filter((x) => QUOTE_LABELS.includes(x.label))
  const pick = (label) => rows.filter((x) => x.label === label).map((x) => x.date).sort()
  assert.deepEqual(pick('快到期'), ['2026-10-15', '2026-10-16', '2026-10-16'])
  assert.deepEqual(pick('已過期報價'), ['2026-10-12'])
  assert.equal(pick('報價沒有有效期限').length, 0)
  // 違規：未核准就寄出的那一份（AC-05 的 845,000 元）
  const violations = rows.filter((x) => x.label === '違規')
  assert.equal(violations.length, 1)
  const vCase = data.cases.find((c) => c.case_no === violations[0].case_no)
  assert.equal(data.quotes.find((q) => q.case_id === vCase.id).price_net, 845000)
  // 快到期、已過期都在提案階段、進行中（QUOTE-04）；有報價但不在提案或已結案的（驗收對照表列了 5 件）一件都不列
  const caseOf = (no) => data.cases.find((c) => c.case_no === no)
  for (const x of rows.filter((y) => y.label !== '違規')) {
    assert.equal(caseOf(x.case_no).stage, '提案')
    assert.equal(caseOf(x.case_no).status, '進行中')
  }
  const quoted = new Set(data.quotes.map((q) => q.case_id))
  const notListed = data.cases.filter((c) => quoted.has(c.id) && !(c.stage === '提案' && c.status === '進行中'))
  assert.equal(notListed.length, 5)
  for (const c of notListed) assert.ok(!rows.some((x) => x.case_no === c.case_no && x.label !== '違規'))
  // ⑥ 三家合計 3 件
  assert.equal(clients.reduce((n, { code }) => n + buildReport({ ...data, client_code: code }, BASE).expiring_quotes.count, 0), 3)
})

test('AC-5 報價部分：違規那一家的 ⑦，違規與快到期分在兩位負責業務各自的段（RPT-03；段內排序由 rules.test.js 測）', { skip }, () => {
  const { clients, data } = withValidUntil()
  const reports = clients.map(({ code }) => buildReport({ ...data, client_code: code }, BASE))
  const r = reports.find((x) => x.sent_quotes.items.some((i) => i.violation))
  // 追問類等 Mindy 4-b；匯入的案件都有負責業務，沒有待指派
  assert.deepEqual(r.todos.map((g) => g.rows.map((x) => x.label)).sort(), [['快到期'], ['違規']])
  assert.ok(r.todos.every((g) => g.owner_id !== null))
})

test('AC-12 還沒補有效期限（e-2f 前）：提案中的報價都列「報價沒有有效期限」，不列快到期、已過期，也不會整份失敗', { skip }, () => {
  const { clients, data } = loadData()
  const rows = clients.flatMap(({ code }) => classify({ ...data, client_code: code }, BASE))
  assert.equal(rows.filter((x) => x.label === '快到期' || x.label === '已過期報價').length, 0)
  // 提案階段、進行中、有已寄出報價的每一案都列一次（AC-04 的 4 件到期＋違規那一件也在提案）
  const proposing = data.cases.filter((c) => c.stage === '提案' && c.status === '進行中' && data.quotes.some((q) => q.case_id === c.id && q.sent_on))
  assert.ok(proposing.length >= 4)
  assert.deepEqual(rows.filter((x) => x.label === '報價沒有有效期限').map((x) => x.case_no).sort(), proposing.map((c) => c.case_no).sort())
  assert.equal(rows.filter((x) => x.label === '違規').length, 1)
})

// 三家各自的週報，接上追問分類（followup-manage/classify.js）；基準日可換（INT-07）
function followupReports(base = BASE) {
  const { clients, data } = withValidUntil()
  const parsed = trackerCases()
  // FUP-05 驗證案例列的四個放假日，加週末
  const official = new Map()
  for (let day = '2026-08-01'; day < '2027-12-31'; day = addDays(day, 1)) {
    const off = [0, 6].includes(new Date(day).getUTCDay()) || ['2026-09-25', '2026-09-28', '2026-10-09', '2026-10-26'].includes(day)
    official.set(day, off ? 2 : 0)
  }
  return clients.map(({ code }) => {
    const mine = parsed.filter((c) => c.client_code === code)
    const config = data.industry_configs.find((c) => c.client_code === code)
    const followup_todos = followupTodos({
      cases: data.cases.filter((c) => c.client_code === code),
      followups: mine.filter((c) => c.followup).map((c) => ({ ...c.followup, case_id: c.case_no, seq: 1, is_imported: true })),
      requirements: [],
      configs: [{ id: config.id, config_name: code, status: 'active', reminders: config.content.reminders }],
      activeName: code, official, custom: new Set(),
    }, base)
    return buildReport({ ...data, client_code: code, followup_todos }, base)
  })
}

test('AC-04 追問部分：逾期 10/12、10/13、10/13；今天到期 1 件；已回覆待更新 1 件（FUP-04、FUP-07、設計 R-6）', { skip }, () => {
  const reports = followupReports()
  const rows = reports.flatMap((r) => r.todos.flatMap((g) => g.rows))
  const pick = (label) => rows.filter((x) => x.label === label).map((x) => x.date).sort()
  assert.deepEqual(pick('追問逾期'), ['2026-10-12', '2026-10-13', '2026-10-13'])
  assert.deepEqual(pick('今天到期'), ['2026-10-14'])
  assert.deepEqual(pick('已回覆待更新'), ['2026-10-07'])
  assert.equal(reports.reduce((n, r) => n + r.overdue_followups.count, 0), 3)
  assert.ok(reports.every((r) => r.overdue_followups.connected))
})

// 驗收對照表：素材清空、基準日 10/14 → 新進 0 件，三家（PRD FUP-04 驗證案例的三個逾期案）仍列逾期（INT-07）
test('INT-07 沒有新素材（loadData 的 materials 是空的）：同一份週報新進 0 件，三家各列 1 件追問逾期；換到 10/15 照基準日重算', { skip }, () => {
  const reports = followupReports()
  assert.deepEqual(reports.map((r) => r.new_cases.count), [0, 0, 0])
  assert.deepEqual(reports.map((r) => r.overdue_followups.count), [1, 1, 1])
  // 沒有新資料，基準日往後一天：10/14 今天到期的那件變逾期（到期看日期，不看有沒有新素材）
  const next = followupReports('2026-10-15')
  assert.deepEqual(next.map((r) => r.new_cases.count), [0, 0, 0])
  assert.equal(next.reduce((n, r) => n + r.overdue_followups.count, 0), 4)
})
