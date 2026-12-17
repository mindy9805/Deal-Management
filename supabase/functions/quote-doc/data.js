// quote-doc 的資料層。規則：PERM-02、TECH-02、TECH-03、APV-08
// 讀取一律用呼叫者的權杖，靠資料庫的列級權限只讀得到自己公司的資料（PERM-02）；
// 管理金鑰只用在三件事：把檔案存進 quotes 儲存區（登入者沒有寫入權限）、呼叫 record_quote_files 與 finish_quote_send（只給後端）。
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export class QuoteDataError extends Error {
  constructor(status, data) {
    super(data?.message ?? '資料庫連線失敗')
    this.status = status
    this.code = data?.code
  }
}

export function createQuoteData({ url, anonKey, serviceKey, fetcher = fetch }) {
  // 新式金鑰（sb_secret_…）只放 apikey；舊式 JWT 金鑰同時放 Authorization（同 _shared/mail/data.js）
  const serviceHeaders = () => ({ apikey: serviceKey, ...(serviceKey.startsWith('eyJ') ? { Authorization: 'Bearer ' + serviceKey } : {}) })

  async function rest(path, { token, body, params, service = false } = {}) {
    const endpoint = new URL('/rest/v1/' + path, url)
    if (params) endpoint.search = new URLSearchParams(params).toString()
    const headers = { ...(service ? serviceHeaders() : { apikey: anonKey, Authorization: 'Bearer ' + token }), 'Content-Type': 'application/json' }
    const response = await fetcher(endpoint, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok || data === null) throw new QuoteDataError(response.status, data)
    return data
  }
  const one = async (table, token, params) => (await rest(table, { token, params: { ...params, limit: '1' } }))[0] ?? null

  return {
    whoami: (token) => rest('rpc/whoami', { token, body: {} }),

    readCase: (token, caseNo, clientCode) => one('cases', token, {
      select: 'id,client_code,case_no,customer_name,contact_name,contact_email,owner_person_id,industry_config_id,is_imported,stage',
      client_code: 'eq.' + clientCode,
      case_no: 'eq.' + caseNo,
    }),

    // 這個案件的每一版報價，新的在前（summary 只在後端用來找產業設定版本，不回給畫面）
    readQuotes: (token, caseRow) => rest('quotes', {
      token,
      params: {
        select: 'id,version_no,status,approval_level,price_net,tax,gross,quote_no,quote_date,valid_until,sent_on,calc_result_id,summary,files,is_imported',
        client_code: 'eq.' + caseRow.client_code,
        case_id: 'eq.' + caseRow.id,
        order: 'version_no.desc',
      },
    }),

    // 負責業務（只讀名字與信箱）。匯入的舊報價不組預覽時，W07 還是要顯示負責業務（設計 R-13；用呼叫者的權杖，PERM-02）
    readOwner: (token, caseRow) => (caseRow.owner_person_id
      ? one('people', token, { select: 'name,email', id: 'eq.' + caseRow.owner_person_id })
      : null),

    // 一版報價的四筆來源資料（設計 R-5），加上公司名稱、負責業務、核准完成時間與基準日
    async readSources(token, caseRow, quote) {
      const scope = { client_code: 'eq.' + caseRow.client_code, case_id: 'eq.' + caseRow.id }
      const calc = quote.calc_result_id
        ? await one('calc_results', token, { ...scope, select: 'id,status,industry_config_id,inputs,items', id: 'eq.' + quote.calc_result_id })
        : null
      // APV-08、QUOTE-03：這一版用的產業設定＝試算記下的版本 → 改價時記在摘要的版本 → 案件的版本（和 6-a 的 app.quote_valid_days 同一個順序）
      const summaryConfig = UUID.test(String(quote.summary?.industry_config_id ?? '')) ? quote.summary.industry_config_id : null
      const configId = calc?.industry_config_id ?? summaryConfig ?? caseRow.industry_config_id
      const [config, requirement, client, owner, approvals, settings] = await Promise.all([
        configId ? one('industry_configs', token, { select: 'id,content', client_code: 'eq.' + caseRow.client_code, id: 'eq.' + configId }) : null,
        calc ? null : one('requirement_versions', token, { ...scope, select: 'id,status,field_values', status: 'eq.confirmed', order: 'version_no.desc' }),
        one('clients', token, { select: 'name', code: 'eq.' + caseRow.client_code }),
        caseRow.owner_person_id ? one('people', token, { select: 'name,email', id: 'eq.' + caseRow.owner_person_id }) : null,
        rest('approvals', { token, params: { select: 'decided_at', quote_id: 'eq.' + quote.id, decision: 'eq.approved', order: 'decided_at.desc' } }),
        one('system_settings', token, { select: 'base_date', id: 'eq.1' }),
      ])
      return {
        calc, config, requirement, client, owner,
        // INV-3：PDF 的建立時間用核准完成的時間，同一版每次產生的檔案一樣
        lockedAt: approvals.find((a) => a.decided_at)?.decided_at ?? null,
        baseDate: settings?.base_date ?? null,
      }
    },

    // QUOTE-03、QUOTE-05：按寄出的第一步，用呼叫者權杖呼叫，資料庫自己確認是負責業務、已核准（6-a）
    prepare: (token, quoteId) => rest('rpc/prepare_quote_send', { token, body: { p_quote_id: quoteId } }),

    // TECH-02：檔案存進 quotes 儲存區（私有）；還沒寄出時同一天可以覆蓋，已寄出的由資料庫擋下不再記錄
    async upload(path, bytes, contentType) {
      const encoded = path.split('/').map(encodeURIComponent).join('/')
      const response = await fetcher(new URL('/storage/v1/object/quotes/' + encoded, url), {
        method: 'POST',
        headers: { ...serviceHeaders(), 'Content-Type': contentType, 'x-upsert': 'true' },
        body: bytes,
      })
      if (!response.ok) throw new QuoteDataError(response.status, await response.json().catch(() => null))
    },

    recordFiles: (body) => rest('rpc/record_quote_files', { service: true, body }),

    // APV-01、APV-05：送核用呼叫者的權杖呼叫既有的 submit_quote，由資料庫確認是負責業務、草稿或退回（6-c，R-12）
    submit: (token, quoteId) => rest('rpc/submit_quote', { token, body: { p_quote_id: quoteId } }),

    // QUOTE-06、APV-01：寄出後記下已寄出、寄出日與寄信紀錄（只給後端，管理金鑰；6-c）
    finish: (body) => rest('rpc/finish_quote_send', { service: true, body }),
  }
}
