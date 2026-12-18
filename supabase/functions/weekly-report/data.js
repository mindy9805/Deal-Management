// weekly-report 的資料層（步驟 7-c，T-6；設計 A-120「技術」、INV-1）。
// 規則：PERM-02、RPT-04（一份週報只含一家）、TECH-02、TECH-03、CORE-05、NFR-01
//
// 兩種讀法：
//   { token }  有人在畫面按：用他的登入權杖讀，靠資料庫的列級權限只讀得到自己公司（PERM-02）；
//   { cron: true }  排程沒有登入者：用管理金鑰讀。管理金鑰不受列級權限限制，所以每個查詢都自己帶 client_code=eq.<這一家>，
//                   測試會檢查每個網址都有這個條件（設計 INV-1、AC-9）。
// 兩種讀法都帶公司條件（權杖讀也是雙重保險）。只有 holidays（三家共用）與 system_settings（單列）沒有 client_code。
// 寫入（存週報、記下寄信紀錄）只有管理金鑰，登入者沒有寫入權限（weekly_reports 只有 select 的列級權限）。
import { readFollowupTodos } from '../followup-manage/report-todos.js'
import { lastReportMail, mailFailureLogs } from './mail-reads.js'
import { isConfigError } from '../calc/config-failure.js'

const PAGE = 1000 // PostgREST 一次最多回 1000 列，超過要接著讀（NFR-01：不能少讀）
const CLIENT_CODE = /^[A-Za-z0-9_-]{1,40}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

export class ReportDataError extends Error {
  constructor(status, data) {
    super(data?.message ?? '資料庫連線失敗')
    this.status = status
    this.code = data?.code
  }
}

// 設定缺漏、找不到週報這類「說明給業務主管看就好」的錯誤（和資料庫連線失敗不同；後端函式會把說明直接給畫面）
export class ReportSetupError extends Error {}

// 公司代碼會放進網址的查詢條件：只收系統裡的代碼格式，不能夾帶別的條件（PERM-02）
function checkCode(code) {
  if (typeof code !== 'string' || !CLIENT_CODE.test(code)) throw new Error('公司代碼不正確，週報一份只含一家（RPT-04）')
  return code
}

// 週報 id、寄信紀錄 id 也會放進網址：一定要是 uuid
function checkUuid(id, label = '週報') {
  if (!UUID.test(String(id))) throw new Error(`${label} id 不正確`)
  return id
}

export function createReportData({ url, anonKey, serviceKey, fetcher = fetch }) {
  // 新式金鑰（sb_secret_…）只放 apikey；舊式 JWT 金鑰同時放 Authorization（同 _shared/mail/data.js）
  const serviceHeaders = () => ({ apikey: serviceKey, ...(serviceKey.startsWith('eyJ') ? { Authorization: 'Bearer ' + serviceKey } : {}) })
  const headersOf = (src) => (src?.cron === true ? serviceHeaders() : { apikey: anonKey, Authorization: 'Bearer ' + src.token })

  async function call(path, { src, service = false, method = 'GET', params, body, prefer } = {}) {
    const endpoint = new URL('/rest/v1/' + path, url)
    if (params) endpoint.search = new URLSearchParams(params).toString()
    const response = await fetcher(endpoint, {
      method,
      headers: { ...(service ? serviceHeaders() : headersOf(src)), 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await response.json().catch(() => null)
    // 讀取一定要有內容；寫入用 return=minimal 時資料庫回空內容，不是錯誤
    if (!response.ok || (data === null && method === 'GET')) throw new ReportDataError(response.status, data)
    return data
  }

  // 一張表全部讀齊：固定用 id 排序分頁，兩頁之間才不會重複或漏列
  async function all(src, table, params) {
    const rows = []
    for (let offset = 0; ; offset += PAGE) {
      const page = await call(table, { src, params: { ...params, order: 'id', limit: String(PAGE), offset: String(offset) } })
      rows.push(...page)
      if (page.length < PAGE) return rows
    }
  }
  const one = async (src, table, params) => (await call(table, { src, params: { ...params, limit: '1' } }))[0] ?? null

  return {
    whoami: (token) => call('rpc/whoami', { src: { token }, method: 'POST', body: {} }),

    // 排程要處理的公司（只列代碼）
    async listClients() {
      const rows = await call('clients', { service: true, params: { select: 'code', order: 'code' } })
      return rows.map((r) => r.code)
    },

    // CORE-05：基準日由資料庫讀，不看電腦時間
    async readBaseDate(src) {
      const system = await one(src, 'system_settings', { select: 'base_date', id: 'eq.1' })
      if (!system?.base_date) throw new ReportSetupError('讀不到基準日，請到 Supabase 確認系統設定')
      return system.base_date
    },

    // CORE-05、RPT-01：基準日與這一家的週報產出日（1＝週一…7＝週日）
    async readClock(src, code) {
      checkCode(code)
      const [baseDate, client] = await Promise.all([
        this.readBaseDate(src),
        one(src, 'client_settings', { select: 'weekly_report_weekday', client_code: 'eq.' + code }),
      ])
      if (!Number.isInteger(client?.weekly_report_weekday)) throw new ReportSetupError('讀不到這家公司的週報產出日，請業務主管到 W10 確認設定')
      return { base_date: baseDate, report_weekday: client.weekly_report_weekday }
    },

    // 週報規則要的資料（欄位照 rules.js 開頭的輸入說明）；不先依日期篩（Q-120-6、A-130）
    // baseDate：追問的逾期、今天到期照這一天算；只要報價的呼叫（W01 的 quote_todos）不給，就不讀追問
    async loadData(src, code, baseDate) {
      checkCode(code)
      const mine = { client_code: 'eq.' + code }
      const [people, cases, quotes, approvals, audit, mail, materials, calc, configs, holiday] = await Promise.all([
        // 人員含已停用：負責業務停用了，案件仍屬於他那一段
        all(src, 'people', { select: 'id,client_code,name', ...mine }),
        all(src, 'cases', { select: 'id,client_code,case_no,customer_name,owner_person_id,stage,status,created_on,last_updated_on,is_imported,industry_config_id', ...mine }),
        all(src, 'quotes', { select: 'id,client_code,case_id,version_no,status,price_net,quote_no,sent_on,valid_until,calc_result_id,summary', ...mine }),
        all(src, 'approvals', { select: 'id,client_code,quote_id,decision', ...mine }),
        // ② 本週成交／未成交結案、⑧ 人工操作：只要案件的狀態與補登紀錄
        all(src, 'audit_logs', { select: 'id,client_code,case_id,entity,action,to_value,detail,at', entity: 'eq.cases', action: 'in.(status,manual)', ...mine }),
        // 寄送失敗（FUP-08）：追問、催辦、報價信的最新結果；週報信不屬於任何案件
        mailFailureLogs(all, src, mine),
        // INT-08 讀取失敗，加上 SEC-01 還沒標「已處理」的可疑信（有案件的）
        all(src, 'materials', { select: 'id,client_code,case_id,file_name,status,error,uploaded_at,material_date,suspicious,suspicious_handled_at', or: '(status.eq.failed,and(suspicious.is.true,suspicious_handled_at.is.null,case_id.not.is.null))', ...mine }),
        // 報價記了試算，就一定要找得到那一筆：讀這一家的全部，不能只讀本週（A-130）
        all(src, 'calc_results', { select: 'id,client_code,case_id,industry_config_id,status,error,created_at', ...mine }),
        // 提醒設定只讀 content.reminders（QUOTE-04、CORE-01），不把整份設定檔讀進來
        // CALC-09：試算失敗要寫設定檔名、版本與匯入的業務主管
        all(src, 'industry_configs', { select: 'id,client_code,config_name,version_no,imported_by_person_id,reminders:content->reminders', ...mine }),
        // FUP-09：假日表涵蓋到哪一天（三家共用，沒有 client_code）
        one(src, 'holidays', { select: 'date', order: 'date.desc' }),
      ])
      return {
        client_code: code,
        people, cases, quotes, approvals,
        audit_logs: audit, mail_logs: mail, materials,
        // CALC-09：設定檔錯還是需求單缺資料，用和 W01 主管待辦同一支判斷（NFR-01）
        calc_results: calc.map((r) => ({ ...r, config_error: r.status === 'failed' && isConfigError(r.error) })),
        industry_configs: configs.map(({ reminders, ...rest }) => ({ ...rest, content: { reminders: Array.isArray(reminders) ? reminders : [] } })),
        // 追問分類和 W01 今日待辦共用同一套判斷（FUP-03～FUP-07、設計 R-6）
        followup_todos: baseDate === undefined ? null
          : await readFollowupTodos((table, params) => call(table, { src, params }), code, baseDate),
        holidays_last_date: holiday?.date ?? null,
      }
    },

    // W09 的區間選單：已存的各週週報，新的在前（不帶內容）
    listReports: async (src, code) => call('weekly_reports', {
      src, params: { select: 'id,base_date,range_start,range_end,mail_log_id', client_code: 'eq.' + checkCode(code), order: 'base_date.desc' },
    }),

    // 單份週報，依 id 或基準日；一定帶公司條件
    async readReport(src, code, { id, base_date: baseDate } = {}) {
      const where = id !== undefined ? { id: UUID.test(String(id)) ? 'eq.' + id : null }
        : baseDate !== undefined ? { base_date: DATE.test(String(baseDate)) ? 'eq.' + baseDate : null }
          : { id: null }
      const [key, value] = Object.entries(where)[0]
      if (!value) throw new ReportSetupError('找不到這份週報')
      return one(src, 'weekly_reports', { select: 'id,client_code,base_date,range_start,range_end,content,mail_log_id', client_code: 'eq.' + checkCode(code), [key]: value })
    },

    // W09 的寄送紀錄：這份週報最新一次寄信的結果（失敗也看得到原因，FUP-08）
    lastMail: async (src, code, reportId) => lastReportMail(one, src, 'eq.' + checkCode(code), 'eq.' + checkUuid(reportId)),

    // 存週報（只有管理金鑰）。同一家同一個基準日一筆；不帶 mail_log_id，重存時不會洗掉已記下的寄信紀錄
    async saveReport(code, row) {
      const [saved] = await call('weekly_reports', {
        service: true, method: 'POST', params: { on_conflict: 'client_code,base_date' }, prefer: 'resolution=merge-duplicates,return=representation',
        body: { client_code: checkCode(code), base_date: row.base_date, range_start: row.range_start, range_end: row.range_end, content: row.content },
      })
      return saved
    },

    // 寄出後記下寄信紀錄（只有管理金鑰）
    setMailLog: async (code, reportId, mailLogId) => call('weekly_reports', {
      service: true, method: 'PATCH', params: { id: 'eq.' + checkUuid(reportId), client_code: 'eq.' + checkCode(code) }, body: { mail_log_id: checkUuid(mailLogId, '寄信紀錄') }, prefer: 'return=minimal',
    }),
  }
}
