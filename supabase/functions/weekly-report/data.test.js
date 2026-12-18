// 週報資料層的檢查（步驟 7-c，T-6；假連線，不連資料庫）。執行：node --test
// 規則：PERM-02、RPT-04（一份週報只含一家）、TECH-02、TECH-03、CORE-05、設計 INV-1（A-120 AC-9）。只用虛構的範例資料。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createReportData, ReportDataError, ReportSetupError } from './data.js'

const URL_BASE = 'https://example.supabase.co'
const SERVICE_KEY = 'sb_secret_example'
const ANON_KEY = 'anon-key-example'

// 假連線：記下每個網址與標頭；依資料表名稱回資料
function fake(tables = {}) {
  const calls = []
  const fetcher = async (input, init = {}) => {
    const url = new URL(String(input))
    const table = url.pathname.replace('/rest/v1/', '')
    calls.push({ url, table, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body })
    const reply = tables[table]
    const body = typeof reply === 'function' ? reply(url, init) : reply
    if (body === undefined) return new Response(JSON.stringify([]), { status: 200 })
    if (body?.__status) return new Response(JSON.stringify(body.json ?? null), { status: body.__status })
    return new Response(JSON.stringify(body), { status: 200 })
  }
  return { calls, db: createReportData({ url: URL_BASE, anonKey: ANON_KEY, serviceKey: SERVICE_KEY, fetcher }) }
}

// 每家公司各自的資料表（共用的 holidays、system_settings 沒有 client_code）
const SHARED = new Set(['holidays', 'system_settings'])
const W1 = '11111111-1111-4111-8111-111111111111' // 週報 id
const M1 = '22222222-2222-4222-8222-222222222222' // 寄信紀錄 id

test('管理金鑰讀資料時，每個查詢都帶這一家的公司條件（INV-1、PERM-02、RPT-04、AC-9）', async () => {
  const { db, calls } = fake({ holidays: [{ date: '2026-12-31' }], system_settings: [{ base_date: '2026-10-14' }] })
  await db.loadData({ cron: true }, 'T1')
  assert.ok(calls.length >= 9, '每張要用的表都要讀')
  for (const c of calls) {
    if (SHARED.has(c.table)) continue
    assert.equal(c.url.searchParams.get('client_code'), 'eq.T1', `${c.table} 的查詢沒有帶公司條件：${c.url}`)
  }
  // 沒有一個網址提到別家
  assert.ok(calls.every((c) => !String(c.url).includes('T2')))
})

test('讀齊週報規則要的每張表，欄位照 rules.js 開頭的輸入說明（A-127、A-130）', async () => {
  const { db, calls } = fake({
    people: [{ id: 'p1', client_code: 'T1', name: '範例業務' }],
    cases: [{ id: 'c1', client_code: 'T1', case_no: 'C-1' }],
    quotes: [{ id: 'q1', client_code: 'T1' }],
    approvals: [{ id: 'a1', client_code: 'T1' }],
    audit_logs: [{ id: 1, client_code: 'T1' }],
    mail_logs: [{ id: 'm1', client_code: 'T1' }],
    materials: [{ id: 'f1', client_code: 'T1' }],
    calc_results: [{ id: 'r1', client_code: 'T1' }],
    industry_configs: [{ id: 'i1', client_code: 'T1', reminders: [{ code: 'quote_remind_days', value: '3' }] }],
    holidays: [{ date: '2026-12-31' }],
  })
  const data = await db.loadData({ cron: true }, 'T1')
  assert.equal(data.client_code, 'T1')
  for (const key of ['people', 'cases', 'quotes', 'approvals', 'audit_logs', 'mail_logs', 'materials', 'calc_results', 'industry_configs']) {
    assert.equal(data[key].length, 1, key)
  }
  // 沒給基準日（W01 的報價提醒）就不讀追問
  assert.equal(data.followup_todos, null)
  assert.equal(data.holidays_last_date, '2026-12-31')
  // 提醒設定轉成規則要的 content.reminders（只讀這一段，不整份讀進來）
  assert.deepEqual(data.industry_configs[0].content, { reminders: [{ code: 'quote_remind_days', value: '3' }] })

  const sel = (table) => calls.find((c) => c.table === table).url.searchParams.get('select')
  // 人員含已停用（負責業務停用了，案件仍屬於他那一段）：沒有 active 條件
  assert.ok(!calls.find((c) => c.table === 'people').url.searchParams.has('active'))
  assert.match(sel('cases'), /is_imported/)
  assert.match(sel('cases'), /industry_config_id/)
  assert.match(sel('quotes'), /valid_until/)
  assert.match(sel('quotes'), /calc_result_id/)
  assert.match(sel('quotes'), /summary/)
  assert.match(sel('mail_logs'), /error_code/)
  // 試算結果不能只讀本週：不依日期篩（Q-120-6、A-130）
  for (const c of calls) {
    for (const key of ['at', 'created_at', 'sent_at', 'created_on']) assert.ok(!c.url.searchParams.has(key), `${c.table} 不該依日期篩`)
  }
  // 異動紀錄只讀案件的狀態與人工操作（② 本週成交、⑧ 人工操作）
  const audit = calls.find((c) => c.table === 'audit_logs').url.searchParams
  assert.equal(audit.get('entity'), 'eq.cases')
  assert.equal(audit.get('action'), 'in.(status,manual)')
})

test('給了基準日才讀追問分類：每個查詢只限這一家，用同一把金鑰（FUP-04、PERM-02、設計 R-6）', async () => {
  const tables = {
    cases: [{ id: 'c1', client_code: 'T1', case_no: 'C-1', owner_person_id: 'p1', contact_email: 'a@example.test', status: '進行中', industry_config_id: 'i1' }],
    followups: [{ id: 'f1', case_id: 'c1', seq: 1, sent_on: '2026-10-08', due_date: null, replied_on: null }],
    industry_configs: [{ id: 'i1', client_code: 'T1', config_name: '範例設定', status: 'active', reminders: [{ code: 'followup_workdays', value: '3' }] }],
    clients: [{ config_file: '範例設定.xlsx' }],
    holidays: Array.from({ length: 10 }, (_, i) => ({ date: `2026-10-${String(i + 8).padStart(2, '0')}`, is_holiday: [1, 2, 3, 9, 10].includes(i) ? 2 : 0 })),
    system_settings: [{ base_date: '2026-10-14' }],
  }
  const { db, calls } = fake(tables)
  const data = await db.loadData({ cron: true }, 'T1', '2026-10-14')
  assert.deepEqual(data.followup_todos, [{ case_id: 'c1', category: '今天到期', date: '2026-10-14', note: null }])
  for (const table of ['followups', 'requirement_versions', 'client_holidays', 'clients']) {
    assert.ok(calls.some((c) => c.table === table), `要讀 ${table}`)
  }
  for (const c of calls) {
    if (SHARED.has(c.table)) continue
    // clients 這張表的公司欄位叫 code
    assert.equal(c.url.searchParams.get(c.table === 'clients' ? 'code' : 'client_code'), 'eq.T1', `${c.table} 的查詢沒有帶公司條件：${c.url}`)
    assert.equal(c.headers.apikey, SERVICE_KEY)
  }

  const signedIn = fake(tables)
  await signedIn.db.loadData({ token: 'user-token' }, 'T1', '2026-10-14')
  for (const c of signedIn.calls) {
    assert.equal(c.headers.Authorization, 'Bearer user-token', `${c.table} 要用登入者的權杖讀`)
    assert.ok(!JSON.stringify(c.headers).includes(SERVICE_KEY))
  }

  const quoteOnly = fake(tables)
  assert.equal((await quoteOnly.db.loadData({ token: 'user-token' }, 'T1')).followup_todos, null)
  assert.ok(!quoteOnly.calls.some((c) => c.table === 'followups'))
})

test('超過一頁（1000 筆）的資料會接著讀，不會漏（NFR-01）', async () => {
  const rows = (from, n) => Array.from({ length: n }, (_, i) => ({ id: `c${from + i}`, client_code: 'T1', case_no: `C-${from + i}` }))
  const { db, calls } = fake({
    cases: (url) => (url.searchParams.get('offset') === '0' ? rows(0, 1000) : rows(1000, 5)),
  })
  const data = await db.loadData({ cron: true }, 'T1')
  assert.equal(data.cases.length, 1005)
  const pages = calls.filter((c) => c.table === 'cases')
  assert.equal(pages.length, 2)
  // 分頁一定要有固定排序，否則兩頁之間可能重複或漏列
  assert.ok(pages.every((p) => p.url.searchParams.get('order') === 'id'))
})

test('有登入權杖時用權杖讀，不用管理金鑰（PERM-02）', async () => {
  const { db, calls } = fake()
  await db.loadData({ token: 'user-token' }, 'T1')
  for (const c of calls) {
    assert.equal(c.headers.Authorization, 'Bearer user-token')
    assert.equal(c.headers.apikey, ANON_KEY)
    assert.ok(!JSON.stringify(c.headers).includes(SERVICE_KEY))
  }
  // 權杖讀也帶公司條件（雙重保險，不只靠列級權限）
  assert.ok(calls.filter((c) => !SHARED.has(c.table)).every((c) => c.url.searchParams.get('client_code') === 'eq.T1'))
})

test('管理金鑰：新式金鑰只放 apikey，舊式 JWT 金鑰同時放 Authorization（同寄信出口）', async () => {
  const modern = fake()
  await modern.db.loadData({ cron: true }, 'T1')
  assert.equal(modern.calls[0].headers.apikey, SERVICE_KEY)
  assert.equal(modern.calls[0].headers.Authorization, undefined)

  const calls = []
  const legacy = createReportData({
    url: URL_BASE, anonKey: ANON_KEY, serviceKey: 'eyJ.example.key',
    fetcher: async (input, init) => { calls.push(init.headers); return new Response('[]', { status: 200 }) },
  })
  await legacy.loadData({ cron: true }, 'T1')
  assert.equal(calls[0].Authorization, 'Bearer eyJ.example.key')
})

test('公司代碼要是這個系統裡的代碼格式，不能夾帶查詢字串（PERM-02）', async () => {
  const { db, calls } = fake()
  for (const bad of ['', 'T1&client_code=eq.T2', 'T1,T2', null, undefined]) {
    await assert.rejects(() => db.loadData({ cron: true }, bad), /公司代碼/)
  }
  assert.equal(calls.length, 0)
})

test('時鐘：基準日與這家的週報產出日都由資料庫讀，不看電腦時間（CORE-05、RPT-01）', async () => {
  const { db, calls } = fake({
    system_settings: [{ base_date: '2026-10-14' }],
    client_settings: [{ weekly_report_weekday: 3 }],
  })
  const clock = await db.readClock({ cron: true }, 'T1')
  assert.deepEqual(clock, { base_date: '2026-10-14', report_weekday: 3 })
  assert.equal(calls.find((c) => c.table === 'client_settings').url.searchParams.get('client_code'), 'eq.T1')
})

test('讀不到基準日或產出日就停下來，不猜（CORE-05、RPT-01）', async () => {
  const none = fake({ system_settings: [], client_settings: [{ weekly_report_weekday: 3 }] })
  await assert.rejects(() => none.db.readClock({ cron: true }, 'T1'), (e) => e instanceof ReportSetupError && /基準日/.test(e.message))
  const noDay = fake({ system_settings: [{ base_date: '2026-10-14' }], client_settings: [] })
  await assert.rejects(() => noDay.db.readClock({ cron: true }, 'T1'), (e) => e instanceof ReportSetupError && /產出日/.test(e.message))
  // 業務沒有產出日的需求：只讀基準日（W01 的報價三類用）
  assert.equal(await fake({ system_settings: [{ base_date: '2026-10-14' }] }).db.readBaseDate({ token: 't' }), '2026-10-14')
})

test('排程要處理的公司：只列出代碼，不碰其他欄位（RPT-04）', async () => {
  const { db, calls } = fake({ clients: [{ code: 'T1' }, { code: 'T2' }] })
  assert.deepEqual(await db.listClients(), ['T1', 'T2'])
  assert.equal(calls[0].url.searchParams.get('select'), 'code')
  assert.equal(calls[0].url.searchParams.get('order'), 'code')
  assert.equal(calls[0].headers.apikey, SERVICE_KEY)
})

test('讀已存的週報：列表不帶內容；單份依 id 或基準日，一定帶公司條件（PERM-02）', async () => {
  const { db, calls } = fake({ weekly_reports: [{ id: W1, client_code: 'T1', base_date: '2026-10-14' }] })
  await db.listReports({ token: 't' }, 'T1')
  const list = calls.at(-1).url.searchParams
  assert.ok(!/content/.test(list.get('select')), '列表不讀內容')
  assert.equal(list.get('client_code'), 'eq.T1')
  assert.equal(list.get('order'), 'base_date.desc')

  await db.readReport({ token: 't' }, 'T1', { id: W1 })
  assert.equal(calls.at(-1).url.searchParams.get('id'), 'eq.' + W1)
  assert.equal(calls.at(-1).url.searchParams.get('client_code'), 'eq.T1')
  assert.match(calls.at(-1).url.searchParams.get('select'), /content/)

  await db.readReport({ token: 't' }, 'T1', { base_date: '2026-10-14' })
  assert.equal(calls.at(-1).url.searchParams.get('base_date'), 'eq.2026-10-14')

  await assert.rejects(() => db.readReport({ token: 't' }, 'T1', { id: W1 + '&x=1' }), /週報/)
  await assert.rejects(() => db.readReport({ token: 't' }, 'T1', {}), /週報/)
})

test('最新一筆這份週報的寄信紀錄（W09 的寄送紀錄；寄失敗也看得到原因）', async () => {
  const { db, calls } = fake({ mail_logs: [{ id: 'm1', status: 'failed', error_code: 'gmail_auth' }] })
  const log = await db.lastMail({ token: 't' }, 'T1', W1)
  assert.equal(log.error_code, 'gmail_auth')
  const p = calls.at(-1).url.searchParams
  assert.equal(p.get('ref_id'), 'eq.' + W1)
  assert.equal(p.get('kind'), 'eq.weekly_report')
  assert.equal(p.get('client_code'), 'eq.T1')
  assert.equal(p.get('order'), 'sent_at.desc,id.desc')
  assert.equal(p.get('limit'), '1')
})

test('存週報：用管理金鑰、只更新內容與區間，不碰寄信紀錄欄位（RPT-01、FLOW-03）', async () => {
  const { db, calls } = fake({ weekly_reports: [{ id: W1, client_code: 'T1', base_date: '2026-10-14' }] })
  const row = await db.saveReport('T1', { base_date: '2026-10-14', range_start: '2026-10-08', range_end: '2026-10-14', content: { a: 1 } })
  assert.equal(row.id, W1)
  const c = calls.at(-1)
  assert.equal(c.method, 'POST')
  assert.equal(c.url.searchParams.get('on_conflict'), 'client_code,base_date')
  assert.match(c.headers.Prefer, /resolution=merge-duplicates/)
  assert.match(c.headers.Prefer, /return=representation/)
  assert.equal(c.headers.apikey, SERVICE_KEY)
  const body = JSON.parse(c.body)
  assert.equal(body.client_code, 'T1')
  // 沒有 mail_log_id：同一份重存時不會把已記下的寄信紀錄洗掉
  assert.ok(!('mail_log_id' in body))
})

test('記下寄出的寄信紀錄：條件同時有週報 id 和公司（PERM-02）', async () => {
  const { db, calls } = fake({ weekly_reports: [{ id: W1 }] })
  await db.setMailLog('T1', W1, M1)
  const c = calls.at(-1)
  assert.equal(c.method, 'PATCH')
  assert.equal(c.url.searchParams.get('id'), 'eq.' + W1)
  assert.equal(c.url.searchParams.get('client_code'), 'eq.T1')
  assert.deepEqual(JSON.parse(c.body), { mail_log_id: M1 })
  // id 不是 uuid 就不送出，避免夾帶查詢條件
  await assert.rejects(() => db.setMailLog('T1', W1 + '&x=1', M1), /週報/)
  await assert.rejects(() => db.lastMail({ token: 't' }, 'T1', 'w1'), /週報/)
})

test('資料庫回錯誤時丟 ReportDataError，帶狀態碼，不把內容洩漏給畫面（TECH-03）', async () => {
  const { db } = fake({ cases: { __status: 401, json: { message: 'JWT expired', code: 'PGRST301' } } })
  await assert.rejects(() => db.loadData({ token: 'old' }, 'T1'), (e) => e instanceof ReportDataError && e.status === 401)
})

test('CALC-09：試算失敗先用 calc/config-failure.js 標好是不是設定檔的錯，和 W01 主管待辦同一支判斷（NFR-01）', async () => {
  const { db, calls } = fake({
    calc_results: [
      { id: 'r1', client_code: 'T1', status: 'failed', error: { reason: 'x', sheet: '計價項目', row: 4, problems: [{ sheet: '計價項目' }] } },
      { id: 'r2', client_code: 'T1', status: 'failed', error: { reason: 'y', sheet: '需求欄位', missing_fields: ['qty'], problems: [{ sheet: '需求欄位' }] } },
      { id: 'r3', client_code: 'T1', status: 'ok', error: null },
    ],
    holidays: [{ date: '2026-12-31' }],
  })
  const data = await db.loadData({ cron: true }, 'T1')
  assert.deepEqual(data.calc_results.map((r) => r.config_error), [true, false, false])
  // 匯入的主管與設定檔名、版本也要讀
  const select = calls.find((c) => c.table === 'industry_configs').url.searchParams.get('select')
  for (const col of ['config_name', 'version_no', 'imported_by_person_id']) assert.match(select, new RegExp(col))
})
