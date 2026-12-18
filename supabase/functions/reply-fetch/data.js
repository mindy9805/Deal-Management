// 收回信用到的資料庫讀寫（步驟 9；PERM-02、TECH-03）。
// 身分用呼叫者的權杖確認過，之後用管理金鑰讀寫；管理金鑰不受列級權限限制，所以每一個讀寫都帶公司代碼。
const enc = encodeURIComponent
const list = (values) => `in.(${values.map((v) => `"${String(v).replace(/["\\]/g, '')}"`).join(',')})`

export function createReplyData({ url, anonKey, serviceKey, fetcher = fetch }) {
  const service = { apikey: serviceKey, ...(serviceKey.startsWith('eyJ') ? { Authorization: `Bearer ${serviceKey}` } : {}) }

  async function rest(path, { query, method = 'GET', body, prefer, headers = service } = {}) {
    const endpoint = new URL(`/rest/v1/${path}`, url)
    if (query) endpoint.search = new URLSearchParams(query).toString()
    const res = await fetcher(endpoint, {
      method, headers: { ...headers, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    // 只留狀態、表名、代碼：資料庫的說明可能夾帶信件內容，不能進紀錄
    if (!res.ok) throw new Error(`資料庫 ${res.status} ${path} ${text.match(/"code":\s*"(\w+)"/)?.[1] ?? ''}`)
    return text ? JSON.parse(text) : null
  }
  const mine = (code) => ({ client_code: `eq.${code}` })

  return {
    whoami: (token) => rest('rpc/whoami', { method: 'POST', body: {}, headers: { apikey: anonKey, Authorization: `Bearer ${token}` } }).catch(() => null),
    listClients: () => rest('clients', { query: { select: 'code,domain,reply_fetched_at', order: 'code.asc' } }),
    settings: async () => (await rest('system_settings', { query: { select: 'base_date,test_mailbox,reply_fetch_interval_minutes', id: 'eq.1' } }))[0],
    cases: (code, ids) => rest('cases', { query: { ...mine(code), id: list(ids), select: 'id,client_code,case_no,status,contact_email,industry_config_id' } }),
    followups: (code, ids) => rest('followups', { query: { ...mine(code), case_id: list(ids), sent_on: 'not.is.null', select: 'id,case_id,seq,sent_on,subject,body' } }),
    // 收信紀錄的信件編號全系統唯一，不分公司查（NFR-01）
    async known(ids) {
      const rows = []
      for (let i = 0; i < ids.length; i += 100) rows.push(...(await rest('inbound_mails', { query: { select: 'gmail_message_id,status,attempts', gmail_message_id: list(ids.slice(i, i + 100)) } })))
      return rows
    },
    saveReply: (body) => rest('rpc/save_reply', { method: 'POST', body }),
    pendingBuilds: (code) => rest('inbound_mails', { query: { ...mine(code), status: 'eq.saved', material_id: 'not.is.null', select: 'id,case_id', order: 'received_at.asc' } }),
    markBuilt: (code, ids) => rest(`inbound_mails?client_code=eq.${enc(code)}&id=in.(${ids.map(enc).join(',')})`, { method: 'PATCH', body: { status: 'applied', reason: null }, prefer: 'return=minimal' }),
    // 只改還沒整理的：同時間別的執行可能已經整理好了
    noteFailure: (code, ids, reason) => rest(`inbound_mails?client_code=eq.${enc(code)}&status=eq.saved&id=in.(${ids.map(enc).join(',')})`, { method: 'PATCH', body: { reason }, prefer: 'return=minimal' }),
    markClosed: (code, ids) => rest(`inbound_mails?client_code=eq.${enc(code)}&status=eq.saved&id=in.(${ids.map(enc).join(',')})`, { method: 'PATCH', body: { status: 'ignored', reason: '案件已結案' }, prefer: 'return=minimal' }),
    touch: (code, at) => rest(`clients?code=eq.${enc(code)}`, { method: 'PATCH', body: { reply_fetched_at: at }, prefer: 'return=minimal' }),
  }
}
