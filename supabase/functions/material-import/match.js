// 歸戶與開新案（INT-02～INT-06、INT-09；設計 R-4、R-6～R-9）。純程式：不連網路、不讀寫資料庫、不用 AI
// （INT-09「可能是另一案」的 AI 判斷由 matchAll 先問好，用 otherCase 傳進來）。
// 只做完全相同的比對，不用相似度；不確定的一律進「待指定歸戶」，由業務決定（INT-04、INV-3）。
// 給同樣的素材、案件、別名，結果一定相同，和上傳順序無關（NFR-01）。
import { isOwn } from './email.js'
import { otherCaseMessage } from './other-case.js'

const CLOSED = ['已成交', '未成交結案'] // 狀態是系統固定的選項（STG-02）

// ── 名稱 ──

// 公司名 → 比對用的寫法：去空白、去「股份有限公司」「有限公司」（INT-04）
export const companyKey = (name) => (name ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase().replace(/股份有限公司|有限公司/g, '')

const DOUBLE = ['歐陽', '司馬', '司徒', '上官', '諸葛', '夏侯', '皇甫', '尉遲', '公孫', '慕容', '令狐', '長孫', '宇文', '端木', '范姜', '張簡']
const TITLE = /(先生|小姐|女士|太太|老師|經理|主任|老闆|店長|總監|助理)$/

// 「馮小姐」「馮某某」→ 馮。英文名沒辦法只看姓，整個名字都要相同。只有稱呼、沒有姓的回 null
export function surname(name) {
  const full = (name ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase()
  const bare = full.replace(TITLE, '')
  if (!bare) return null
  if (!/^\p{Script=Han}/u.test(bare)) return bare
  return DOUBLE.find((d) => bare.startsWith(d)) ?? bare[0]
}

// 是不是同一個人：姓名相同，或其中一邊只寫了姓和稱呼（「陳小姐」）。補信箱之前用，補錯會寄錯人（FUP-02）
function samePersonName(a, b) {
  const [x, y] = [a, b].map((n) => (n ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase().replace(TITLE, ''))
  return surname(a) !== null && surname(a) === surname(b) && (x === y || x === surname(a) || y === surname(b))
}

// 別名表 → 查正式名稱。同一個寫法指到兩家時當作沒有，不自動配錯
function aliasTable(aliases) {
  const table = new Map()
  const add = (from, to) => {
    const key = companyKey(from)
    if (!key) return
    const old = table.get(key)
    table.set(key, old === undefined || (old && companyKey(old) === companyKey(to)) ? (old ?? to) : null)
  }
  for (const a of aliases) {
    add(a.alias, a.canonical_name)
    add(a.canonical_name, a.canonical_name)
  }
  const official = (name) => table.get(companyKey(name)) ?? null
  return { official, key: (name) => companyKey(official(name) ?? name) }
}

// ── 屬於哪家（INT-06）：信件看收件網域，錄音看錄音者全名，筆記看檔名裡的名字 ──

function belongs(m, client) {
  if (m.kind === 'email') return (m.content.to ?? []).some((e) => isOwn(e, client.domain))
  const author = m.content.author
  if (!author) return false
  return client.activeStaff.some((name) => name === author || (m.kind === 'note' && author.length >= 2 && name.endsWith(author)))
}

// 訊息只說不是貴公司的，不說是哪一家（PERM-02）
const NOT_OURS = {
  email: '收件人不是貴公司的信箱',
  recording: '錄音者不在貴公司的人員名單裡',
  note: '記筆記的人不在貴公司的人員名單裡（系統看檔名，例：筆記_姓名_1007）',
}
const WHY = {
  missing_original: '同事寄來的信，找不到客戶原文',
  many_emails: '內文有兩個以上的信箱，看不出哪一個是窗口',
  no_company: '沒有提到公司名，也沒有對得上的窗口信箱',
  no_contact: '沒有提到窗口是誰',
  many_cases: '對到兩個以上的案件',
  company_differs: '窗口信箱相同，但公司名不同；可能是別名還沒建',
  email_differs: '公司相同，但窗口信箱不同；可能換了窗口，請先向客戶查證',
  contact_differs: '公司相同，但窗口不同',
  similar_name: '公司名和現有案件很像，可能是同一家的簡稱；建好別名再重新比對就會自動歸戶',
}

// ── 主程式 ──

// 排序：日期、時間（沒有時間的在當天最前面）、檔名（R-9）
const when = (m) => [m.material_date ?? '', m.material_time ?? '', m.file_name, m.id]
const compare = (a, b) => {
  for (const [i, x] of a.entries()) if (x !== b[i]) return x < b[i] ? -1 : 1
  return 0
}
const byWhen = (a, b) => compare(when(a), when(b))

// materials：還沒定案的素材（已認人、業務還沒處理過的）與還沒記到備註的自動回覆
// settled：已經定案、指紋和上面相同的信（後來才上傳的算重複）
// 回傳要寫進資料庫的內容；cases 已經排好，編號由資料庫照順序給
// otherCase：AI 判定「可能是另一案」的結果，鍵是「素材 id|案件 id」（INT-09；由 intake.js 的 matchAll 先問好）
export function planMatches({ materials, settled, cases, aliases, client, newId, blockedEmails = [], otherCase = new Map() }) {
  const table = aliasTable(aliases)
  const result = []
  // SEC-03（步驟 8 R-9）：換窗口信提到、還沒查證成立的信箱，不能拿來補案件
  const blocked = new Set([...blockedEmails, ...materials.flatMap((x) => x.contact_change?.emails ?? [])])
  const isAuto = (m) => m.skip_reason === 'auto_reply'

  // 1. 重複轉寄只算一次（INT-02）：已經處理過的優先，再來是寄出時間較早的
  const kept = new Map(settled.map((s) => [s.dedupe_key, s.id]))
  const rank = (m) => [m.assign_status ? 0 : 1, m.content.sent_at ?? '', m.file_name, m.id]
  const unique = [...materials].sort((a, b) => compare(rank(a), rank(b))).filter((m) => {
    if (!m.dedupe_key) return true
    const first = kept.get(m.dedupe_key)
    if (first) result.push({ id: m.id, status: 'skipped', skip_reason: 'duplicate', duplicate_of: first, assign_status: null, assign_reason: null, case_id: null })
    else kept.set(m.dedupe_key, m.id)
    return !first
  })

  // 2. 進行中的案件；只對到已結案的會開新案（INT-09）。比對中開的新案也放進來，後面的素材才對得到
  const open = cases.filter((c) => !CLOSED.includes(c.status)).map((c) => ({ ...c, contact_email: c.contact_email?.toLowerCase() ?? null, key: table.key(c.customer_name) }))
  const created = new Map()
  const emails = []
  const done = (m, c) => {
    result.push({ id: m.id, status: 'done', assign_status: 'auto', case_id: c.id, assign_reason: null, skip_reason: null, duplicate_of: null })
    created.get(c.id)?.push(m)
  }
  // INT-09：對到原本就有的進行中案件，但 AI 判定新素材明確在講另一個活動、案場或服務 → 不自動歸戶，原案件列為候選
  const other = (m, c) => (created.has(c.id) ? null : otherCase.get(`${m.id}|${c.id}`) ?? null)
  const assign = (m, c) => {
    const f = other(m, c)
    return f ? wait(m, 'maybe_other_case', [[c, '公司與窗口相同']], otherCaseMessage(f)) : done(m, c)
  }
  const wait = (m, code, list = [], message = WHY[code]) =>
    result.push({
      id: m.id, status: 'identified', assign_status: 'pending', case_id: null, skip_reason: null, duplicate_of: null,
      assign_reason: { code, message, candidates: list.map(([c, why]) => ({ case_id: c.id, why })) },
    })

  function match(m) {
    const { companies, email, email_ambiguous: manyEmails } = m.identity
    const contact = m.identity.contact ?? m.content.from?.name ?? null
    const keys = new Set(companies.map(table.key).filter(Boolean))
    const last = surname(contact)
    const sameCompany = open.filter((c) => keys.has(c.key))
    const samePerson = sameCompany.filter((c) => last && surname(c.contact_name) === last)
    const because = (list, why) => list.map((c) => [c, why])

    if (m.content.missing_original) return wait(m, 'missing_original')
    if (manyEmails) return wait(m, 'many_emails', because(sameCompany, '公司相同'))

    if (email) {
      const sameEmail = open.filter((c) => c.contact_email === email)
      const hit = keys.size ? sameEmail.filter((c) => keys.has(c.key)) : sameEmail
      if (hit.length === 1) return assign(m, hit[0])
      if (hit.length > 1) return wait(m, 'many_cases', because(hit, '窗口信箱相同'))
      if (sameEmail.length) return wait(m, 'company_differs', because(sameEmail, '窗口信箱相同'))
      // 案件還沒有信箱：公司相同、是同一個人就補上；已經有信箱的不覆蓋（SEC-03）。只補空白，所以一案最多補一次
      if (samePerson.length === 1 && !samePerson[0].contact_email) {
        if (!samePersonName(contact, samePerson[0].contact_name)) return wait(m, 'contact_differs', because(samePerson, '公司與窗口姓氏相同'))
        if (other(m, samePerson[0])) return assign(m, samePerson[0]) // 可能是另一案：先不補信箱
        // 可疑信、換窗口信照樣歸戶，但信箱留空（SEC-01、SEC-03；R-9）
        if (!m.suspicious && !m.contact_change && !blocked.has(email)) {
          samePerson[0].contact_email = email
          emails.push({ case_id: samePerson[0].id, email })
        }
        return done(m, samePerson[0])
      }
      if (sameCompany.length) return wait(m, 'email_differs', because(sameCompany, '公司相同'))
    }
    // 沒有公司名就不猜；同姓的只列出來給業務參考
    if (!keys.size) return wait(m, 'no_company', because(open.filter((c) => last && surname(c.contact_name) === last), '窗口同姓'))
    if (!email) {
      if (samePerson.length === 1) return assign(m, samePerson[0])
      if (samePerson.length > 1) return wait(m, 'many_cases', because(samePerson, '公司與窗口姓氏相同'))
      if (sameCompany.length) return wait(m, 'contact_differs', because(sameCompany, '公司相同'))
    }
    if (!last) return wait(m, 'no_contact')
    if (!email) {
      // 踩煞車：很像簡稱時不開新案，但也不自動歸戶（R-7）
      const similar = open.filter((c) => [...keys].some((k) => k.includes(c.key) || c.key.includes(k)))
      if (similar.length) return wait(m, 'similar_name', because(similar, '公司名相似'))
    }

    // 開新案（INT-05）。名稱：別名表的正式名稱 → 帶「公司」的全名 → 最長的寫法（R-8）
    const longest = (list) => [...list].sort((a, b) => b.length - a.length || (a < b ? -1 : 1))[0]
    const official = companies.map(table.official).find(Boolean)
    const formal = longest(companies.filter((n) => n.endsWith('公司')))
    const name = official ?? formal ?? longest(companies)
    const c = { id: newId(), customer_name: name, contact_name: contact, contact_email: m.contact_change || blocked.has(email) ? null : email, key: table.key(name), sure: Boolean(official ?? formal) }
    open.push(c)
    created.set(c.id, [])
    done(m, c)
  }

  // 3. 資料最完整的先比對：公司＋信箱（來信最前面，簽名的公司名最正式）→ 只有信箱 → 沒有信箱（R-7）
  const order = (m) => (m.identity.email ? (m.identity.companies.length ? (m.kind === 'email' ? 0 : 1) : 2) : 3)
  for (const m of unique.filter((x) => !isAuto(x)).sort((a, b) => order(a) - order(b) || byWhen(a, b))) {
    if (belongs(m, client)) match(m)
    else wait(m, 'not_this_client', [], NOT_OURS[m.kind])
  }

  // 4. 新案照最早的素材排序；沒有來信、名稱也不是全名的，提醒業務確認名稱（INT-04）
  const opened = [...created].map(([id, list]) => {
    const { customer_name, contact_name, contact_email, sure } = open.find((c) => c.id === id)
    const first = list.sort(byWhen)[0]
    const note = sure || list.some((m) => m.kind === 'email') ? null : '客戶名稱待確認：沒有客戶來信可以對照'
    return { row: { id, customer_name, contact_name, contact_email, first_date: first.material_date, note }, first }
  }).sort((a, b) => byWhen(a.first, b.first)).map((x) => x.row)

  // 5. 自動回覆記到對應案件的備註，其他都不動，追問逾期照算（INT-03）。對不到的留著，下次比對再試
  const notes = unique.filter((m) => isAuto(m) && belongs(m, client)).sort(byWhen).flatMap((m) => {
    const hit = open.filter((c) => c.contact_email && c.contact_email === m.content.from?.email)
    const [, month, day] = (m.material_date ?? '').split('-').map(Number)
    return hit.length === 1 ? [{ material_id: m.id, case_id: hit[0].id, text: `【自動回覆 ${month}/${day}】${m.file_name}\n${m.content.text}` }] : []
  })

  return { cases: opened, materials: result, emails, notes }
}
