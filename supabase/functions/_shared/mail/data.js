// 唯一寄信出口：讀案件與設定、寫 mail_logs（m-b，T-5）。只有這裡能寫 mail_logs（INV-1）。
// 規則：PERM-02、PERM-03、NFR-05、SEC-04、FUP-02、RPT-04、CORE-05、TECH-03
// 用 fetch 呼叫資料庫，不加套件（和 config-import 一樣）。確認權限用登入者的權杖，確認過才用管理金鑰。
import { CASE_KINDS, shortForm } from './checks.js'

const TABLE = { followup: 'followups', overdue: 'followups', quote: 'quotes', weekly_report: 'weekly_reports' }
const COLUMNS = {
  followups: 'id,client_code,case_id,kind,status,sent_on', quotes: 'id,client_code,case_id,status,quote_no,quote_date,valid_until,sent_on,files', weekly_reports: 'id,client_code',
}
const PAGE = 1000 // 資料庫一次最多回 1000 筆；要讀完，不然他案比對會漏（SEC-04）
const enc = encodeURIComponent

// jsonb 裡的所有數字
const numbersIn = (v) => typeof v === 'number' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(numbersIn) : []
const fieldValue = (v) => (v && typeof v === 'object' && 'value' in v ? v.value : v) // 需求單欄位存成 { value, raw, … }
const amount = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null)

export function createStore({ fetch, url, anonKey, serviceKey }) {
  const headersFor = (token) => token ? { apikey: anonKey, Authorization: `Bearer ${token}` }
    : { apikey: serviceKey, ...(serviceKey.startsWith('eyJ') ? { Authorization: `Bearer ${serviceKey}` } : {}) } // 新式金鑰只放 apikey
  async function rest(path, { token, method = 'GET', body, prefer } = {}) {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      method, headers: { ...headersFor(token), 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await res.json().catch(() => null)
    if (res.ok) return data
    throw Object.assign(new Error(`database ${res.status} ${data?.code ?? ''}`), { status: res.status, duplicate: data?.code === '23505' })
  }
  // 權杖過期或不對（401、403）＝沒有身分；其他錯誤照樣丟出去
  const asUser = (path, options) => rest(path, options).catch((e) => { if (e.status === 401 || e.status === 403) return null; throw e })
  async function all(table, columns, filter = '') {
    const rows = []
    for (let offset = 0; ; offset += PAGE) {
      const page = await rest(`${table}?select=${columns}${filter}&order=${table === 'clients' ? 'code' : 'id'}&limit=${PAGE}&offset=${offset}`)
      rows.push(...page)
      if (page.length < PAGE) return rows
    }
  }
  const findLog = async (refId) => {
    if (!refId) return null
    const rows = await rest(`mail_logs?select=id,status,sent_on&ref_id=eq.${enc(refId)}&status=in.(sending,sent)&order=created_at.desc`)
    return rows.find((r) => r.status === 'sending') ?? rows[0] ?? null
  }

  async function loadIndex(isCase, caseId, clientCode) {
    const [clients, aliases, cases, quotes, calcs, reqs] = await Promise.all([
      all('clients', 'code,name,short_name'), all('company_aliases', 'client_code,canonical_name,alias'), all('cases', 'id,client_code,case_no,customer_name'),
      all('quotes', 'case_id,price_net,tax,gross'), all('calc_results', 'case_id,cost,mgmt_fee,suggested_price,floor_price,gross,items'), all('requirement_versions', 'case_id,field_values'),
    ])
    // 案件類的信：只有這個案件是自己的。週報：整家公司都是自己的（SEC-04、RPT-04）
    const mineCase = (c) => (isCase ? c.id === caseId : c.client_code === clientCode)
    const own = cases.filter(mineCase)
    const others = cases.filter((c) => !mineCase(c))
    const ownIds = new Set(own.map((c) => c.id))
    const ownNames = new Set(own.map((c) => c.customer_name))
    const mineAlias = (a) => a.client_code === clientCode && (!isCase || ownNames.has(a.canonical_name))
    const otherAlias = aliases.filter((a) => !mineAlias(a))
    const companies = clients.filter((c) => c.code !== clientCode)
    const me = clients.filter((c) => c.code === clientCode)

    const split = (rows, pick) => {
      const out = { own: [], other: [] }
      for (const r of rows) out[ownIds.has(r.case_id) ? 'own' : 'other'].push(...pick(r).map(amount).filter((n) => n !== null))
      return out
    }
    const quoted = split(quotes, (q) => [q.price_net, q.tax, q.gross])
    const inner = split(calcs, (c) => [c.cost, c.mgmt_fee, c.floor_price, ...numbersIn(c.items).filter((n) => n >= 10000)])
    const suggested = split(calcs, (c) => [c.suggested_price, c.gross])
    const asked = split(reqs, (r) => Object.values(r.field_values ?? {}).map(fieldValue).flatMap((v) => (typeof v === 'string' ? (/^[1-9]\d{4,}$/.test(v) ? [v] : []) : numbersIn(v))))
    return {
      ownNames: [...ownNames, ...own.map((c) => shortForm(c.customer_name)), ...aliases.filter(mineAlias).flatMap((a) => [a.alias, a.canonical_name]), ...me.flatMap((c) => [c.name, c.short_name])],
      otherNames: [...others.map((c) => c.customer_name), ...otherAlias.map((a) => a.canonical_name), ...companies.map((c) => c.name)],
      otherAliases: [...others.map((c) => shortForm(c.customer_name)), ...otherAlias.flatMap((a) => [a.alias, shortForm(a.canonical_name)]), ...companies.flatMap((c) => [c.short_name, shortForm(c.name)])],
      ownCaseNos: own.map((c) => c.case_no), otherCaseNos: others.map((c) => c.case_no),
      ownAmounts: [...quoted.own, ...inner.own, ...suggested.own, ...asked.own], otherAmounts: [...quoted.other, ...inner.other, ...suggested.other, ...asked.other],
      internalAmounts: inner.own, allowedAmounts: [...quoted.own, ...asked.own],
    }
  }

  async function loadPdf(files) {
    const pdf = files?.pdf
    if (typeof pdf?.path !== 'string' || /[\\%]|\.\./.test(pdf.path)) return pdf ? { path: String(pdf.path), sha256: pdf.sha256, bytes: null } : null
    const res = await fetch(`${url}/storage/v1/object/quotes/${pdf.path.split('/').map(enc).join('/')}`, { headers: headersFor() })
    if (!res.ok) return { ...pdf, bytes: null }
    const bytes = new Uint8Array(await res.arrayBuffer())
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)) // 用實際讀到的檔案重算（APV-08）
    return { path: pdf.path, sha256: pdf.sha256, bytes, actualSha256: [...hash].map((b) => b.toString(16).padStart(2, '0')).join('') }
  }

  return {
    async whoami(token) {
      const who = await asUser('rpc/whoami', { token, method: 'POST', body: {} })
      return who?.person && who.client ? { personId: who.person.id, clientCode: who.client.code, role: who.role } : null
    },
    async refForUser(token, kind, refId) {
      const table = TABLE[kind]
      return (await asUser(`${table}?select=${COLUMNS[table]}&id=eq.${enc(refId)}`, { token }))?.[0] ?? null
    },
    async refForSystem(refId) {
      return (await rest(`weekly_reports?select=${COLUMNS.weekly_reports}&id=eq.${enc(refId)}`))[0] ?? null
    },
    async isOwner(token, caseId) {
      return await asUser('rpc/is_case_owner', { token, method: 'POST', body: { p_case_id: caseId } }) === true
    },
    findLog,
    async load(kind, { ref, clientCode }, preview) {
      const isCase = CASE_KINDS.includes(kind)
      const caseId = isCase ? enc(ref.case_id) : null
      const [settings, log, people, cases, confirmed, index, attachment] = await Promise.all([
        rest('system_settings?select=base_date,test_mode,test_mailbox&id=eq.1'),
        findLog(ref?.id),
        rest(`people?select=id,name,email,active,system_role&client_code=eq.${enc(clientCode)}&active=is.true&order=email`),
        isCase ? rest(`cases?select=case_no,customer_name,contact_name,contact_email,owner_person_id&id=eq.${caseId}`) : [],
        isCase ? rest(`requirement_versions?select=field_values&case_id=eq.${caseId}&status=eq.confirmed&order=version_no.desc&limit=1`) : [],
        loadIndex(isCase, ref?.case_id, clientCode),
        kind === 'quote' && !preview ? loadPdf(ref.files) : null,
      ])
      const caseRow = cases[0] ?? null
      return {
        settings: settings[0] ?? null, log, caseRow, attachment, ...index,
        owner: people.find((p) => p.id === caseRow?.owner_person_id) ?? null,
        confirmedContact: confirmed.length ? fieldValue(confirmed[0].field_values?.contact_email) ?? null : undefined,
        managers: people.filter((p) => p.system_role === 'manager'), gms: people.filter((p) => p.system_role === 'gm'),
      }
    },
    async insertLog(row) {
      return (await rest('mail_logs', { method: 'POST', body: row, prefer: 'return=representation' }))[0]
    },
    async updateLog(id, patch) {
      const rows = await rest(`mail_logs?id=eq.${enc(id)}`, { method: 'PATCH', body: patch, prefer: 'return=representation' })
      if (rows.length !== 1) throw new Error('mail_logs not updated')
    },
  }
}
