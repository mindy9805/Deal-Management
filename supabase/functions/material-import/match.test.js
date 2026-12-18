// 歸戶與開新案的測試（步驟 2 里程碑 2-b）。執行：node --test
// 規則：INT-02～INT-06、INT-09（已結案開新案）、FUP-02、SEC-03、PERM-02；設計 R-4、R-6～R-9、AC-3、AC-4、AC-10、INV-3、INV-4。
// 只用虛構公司與人名。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { companyKey, planMatches, surname } from './match.js'

const client = { code: 'T1', domain: 'own.example.test', activeStaff: ['王小明', '李大華'] }
const ALIASES = [{ canonical_name: '範例食品股份有限公司', alias: '範例食品' }, { canonical_name: '範例食品股份有限公司', alias: 'Sample Food' }]

let seq = 0
const base = (o) => ({ id: `m${++seq}`, status: 'identified', assign_status: null, skip_reason: null, dedupe_key: null, material_date: '2026-10-07', material_time: null, ...o })
const id = (companies, contact, email, more) => ({ companies, contact, email: email ?? null, email_ambiguous: false, ...more })
const note = (companies, contact, email, o = {}) => base({ kind: 'note', file_name: `筆記_小明_${seq}.txt`, content: { text: '', author: '小明' }, identity: id(companies, contact, email), ...o })
const rec = (companies, contact, email, o = {}) => base({ kind: 'recording', file_name: `錄音_${seq}.txt`, material_time: '10:00:00', content: { text: '', author: '王小明' }, identity: id(companies, contact, email), ...o })
const mail = (companies, contact, email, o = {}) => base({ kind: 'email', file_name: `信件_${seq}.eml`, material_time: '09:00:00', content: { text: '內文', to: ['a@own.example.test'], from: { name: contact, email } }, identity: id(companies, contact, email), ...o })
const kase = (o) => ({ id: `c${++seq}`, case_no: `T1-2610-${seq}`, customer_name: '範例食品股份有限公司', contact_name: '陳測試', contact_email: 'chen@food.example.test', status: '進行中', ...o })

function plan(materials, { cases = [], aliases = ALIASES, settled = [], as = client } = {}) {
  let n = 0
  const p = planMatches({ materials, cases, aliases, settled, client: as, newId: () => `new${++n}` })
  const of = (m) => p.materials.find((x) => x.id === m.id)
  return { ...p, of, code: (m) => of(m).assign_reason?.code ?? null, case: (m) => of(m).case_id }
}

test('公司名：去掉空白與「股份有限公司」「有限公司」，全形半形、大小寫視為相同（INT-04）', () => {
  assert.equal(companyKey('範例食品 股份有限公司'), companyKey('範例食品'))
  assert.equal(companyKey('Ｓａｍｐｌｅ Food有限公司'), companyKey('sample food'))
  assert.notEqual(companyKey('範例食品行銷'), companyKey('範例食品'))
})

test('窗口姓氏：稱呼也看得出姓氏，複姓算兩個字，英文名要整個相同', () => {
  assert.equal(surname('馮小姐'), surname('馮測試'))
  assert.equal(surname('歐陽小姐'), surname('歐陽測試'))
  assert.notEqual(surname('歐小姐'), surname('歐陽測試'))
  assert.notEqual(surname('Amy'), surname('Alan'))
  assert.deepEqual([surname('老闆'), surname(null), surname('小姐')], [null, null, null])
})

test('公司＋信箱對得上同一案；全名、簡稱、英文名經別名表都算同一家（INT-04）', () => {
  const c = kase()
  for (const name of ['範例食品', 'Sample Food', '範例食品股份有限公司', '範例食品有限公司']) {
    const m = mail([name], '陳測試', 'chen@food.example.test')
    const p = plan([m], { cases: [c] })
    assert.deepEqual([p.case(m), p.of(m).status, p.of(m).assign_status, p.cases.length], [c.id, 'done', 'auto', 0], name)
  }
})

test('信箱相同、素材沒提公司：歸同一案', () => {
  const c = kase()
  const m = rec([], '陳測試', 'chen@food.example.test')
  assert.equal(plan([m], { cases: [c] }).case(m), c.id)
})

test('不確定的一律進待指定，不猜（AC-3、INV-3）', () => {
  const c = kase()
  const other = kase({ contact_name: '林測試', contact_email: 'lin@food.example.test' })
  const check = (code, m, cases = [c], opt = {}) => {
    const p = plan([m], { cases, ...opt })
    assert.deepEqual([p.code(m), p.of(m).status, p.of(m).assign_status, p.of(m).case_id, p.cases.length], [code, 'identified', 'pending', null, 0], code)
    return p.of(m).assign_reason.candidates.map((x) => x.case_id)
  }
  assert.deepEqual(check('company_differs', mail(['別名沒建的寫法'], '陳測試', 'chen@food.example.test')), [c.id])
  assert.deepEqual(check('email_differs', mail(['範例食品'], '陳測試', 'new@food.example.test')), [c.id])
  assert.deepEqual(check('many_cases', mail(['範例食品'], '陳測試', 'chen@food.example.test'), [c, kase()]).length, 2)
  assert.deepEqual(check('many_cases', note(['範例食品'], '陳小姐'), [c, kase({ contact_email: 'x@food.example.test' })]).length, 2)
  assert.deepEqual(check('contact_differs', note(['範例食品'], '柯小姐'), [c, other]).length, 2)
  assert.deepEqual(check('similar_name', note(['範例食品行銷'], '柯小姐')), [c.id])
  assert.deepEqual(check('no_company', note([], '陳小姐')), [c.id], '同姓的列成候選，但不自動選')
  assert.deepEqual(check('no_company', note([], '柯小姐')), [])
  assert.deepEqual(check('no_contact', note(['全新公司'], null)), [])
  check('many_emails', note(['全新公司'], '柯小姐', null, { identity: id(['全新公司'], '柯小姐', null, { email_ambiguous: true }) }))
  check('missing_original', mail([], null, null, { content: { text: 'x', to: ['a@own.example.test'], from: null, missing_original: true } }))
})

test('沒有信箱：公司相同、姓氏相同、只對到一案，自動歸戶（INT-04）', () => {
  const c = kase()
  const other = kase({ contact_name: '林測試', contact_email: 'lin@food.example.test' })
  const m = note(['範例食品'], '陳小姐')
  assert.equal(plan([m], { cases: [c, other] }).case(m), c.id)
})

test('案件還沒有信箱：公司、姓氏相同就歸戶並補上信箱；已經有信箱的不覆蓋（SEC-03、FUP-02）', () => {
  const c = kase({ contact_email: null })
  const m = mail(['範例食品'], '陳測試', 'chen@food.example.test')
  const p = plan([m], { cases: [c] })
  assert.deepEqual([p.case(m), p.emails], [c.id, [{ case_id: c.id, email: 'chen@food.example.test' }]])
  assert.deepEqual(plan([mail(['範例食品'], '陳測試', 'chen@food.example.test')], { cases: [kase()] }).emails, [])
})

test('補信箱要是同一個人：只寫姓和稱呼可以，同姓但名字不同就問業務（FUP-02、SEC-03）', () => {
  const run = (inCase, inMail) => {
    const c = kase({ contact_email: null, contact_name: inCase })
    const m = mail(['範例食品'], inMail, 'chen@food.example.test')
    const p = plan([m], { cases: [c] })
    return [p.code(m), p.emails.length, p.cases.length]
  }
  assert.deepEqual([run('陳小姐', '陳大文'), run('陳大文', '陳小姐'), run('陳大文', '陳大文')], [[null, 1, 0], [null, 1, 0], [null, 1, 0]])
  assert.deepEqual(run('陳大文', '陳小美'), ['contact_differs', 0, 0])
})

test('同一案先後來兩個信箱：只補一個，換上傳順序結果相同（NFR-01、SEC-03）', () => {
  const c = kase({ contact_email: null })
  const a = mail(['範例食品'], '陳測試', 'a@food.example.test', { material_date: '2026-10-01' })
  const b = mail(['範例食品'], '陳測試', 'b@food.example.test', { material_date: '2026-10-02' })
  for (const list of [[a, b], [b, a]]) {
    const p = plan(list, { cases: [c] })
    assert.deepEqual([p.emails, p.case(a), p.code(b)], [[{ case_id: c.id, email: 'a@food.example.test' }], c.id, 'email_differs'])
  }
})

test('只對到已結案的案件：直接開新案（INT-09）', () => {
  for (const status of ['已成交', '未成交結案']) {
    const m = mail(['範例食品'], '陳測試', 'chen@food.example.test')
    const p = plan([m], { cases: [kase({ status })] })
    assert.deepEqual([p.cases.length, p.case(m)], [1, p.cases[0].id], status)
  }
  const m = mail(['範例食品'], '陳測試', 'chen@food.example.test')
  const waiting = kase({ status: '待補資料' })
  assert.equal(plan([m], { cases: [waiting] }).case(m), waiting.id, '待補資料還沒結案')
})

test('開新案：正式名稱優先用別名表，窗口與信箱照素材（INT-04、INT-05）', () => {
  const p = plan([rec(['範例食品'], '陳測試', 'chen@food.example.test')])
  assert.deepEqual([p.cases[0].customer_name, p.cases[0].contact_name, p.cases[0].contact_email], ['範例食品股份有限公司', '陳測試', 'chen@food.example.test'])
  assert.equal(plan([mail(['樣本', '樣本旅行社有限公司', '樣本旅行社超級長的寫法啦啦'], '林測試', 'l@t.example.test')]).cases[0].customer_name, '樣本旅行社有限公司')
  assert.equal(plan([note(['樣本', '樣本大學校友會'], '王測試')]).cases[0].customer_name, '樣本大學校友會')
})

test('沒有來信、名稱也不是公司全名：備註「客戶名稱待確認」（INT-04）', () => {
  assert.match(plan([rec(['樣本大學校友會'], '王測試')]).cases[0].note, /客戶名稱待確認/)
  assert.equal(plan([rec(['樣本文創有限公司'], '王測試')]).cases[0].note, null)
  assert.equal(plan([mail(['樣本事務所'], '王測試', 'w@x.example.test')]).cases[0].note, null)
  assert.equal(plan([rec(['範例食品'], '陳測試')]).cases[0].note, null, '別名表有正式名稱')
})

test('同一批：先處理資料最完整的，換順序結果相同（AC-4、NFR-01）', () => {
  const list = [
    note(['範例食品'], '陳小姐', null, { material_date: '2026-10-05' }),
    rec([], '陳測試', 'chen@food.example.test', { material_date: '2026-10-06' }),
    mail(['範例食品股份有限公司'], '陳測試', 'chen@food.example.test', { material_date: '2026-10-08' }),
    note(['樣本旅行社'], '林小姐', null, { material_date: '2026-10-01' }),
  ]
  const shape = (p) => [p.cases.map((c) => [c.customer_name, c.first_date]), list.map((m) => p.cases.findIndex((c) => c.id === p.case(m)))]
  const expected = [[['樣本旅行社', '2026-10-01'], ['範例食品股份有限公司', '2026-10-05']], [1, 1, 1, 0]]
  assert.deepEqual(shape(plan(list)), expected, '案件照最早素材的日期排，年月也取最早的（R-9）')
  assert.deepEqual(shape(plan([...list].reverse())), expected)
})

test('分兩次上傳，案件數與歸戶和一次上傳相同（AC-4）', () => {
  const a = rec(['範例食品'], '陳測試', 'chen@food.example.test')
  const b = note(['Sample Food'], '陳小姐')
  for (const [first, second] of [[a, b], [b, a]]) {
    const p1 = plan([first])
    const saved = p1.cases.map((c) => ({ ...c, status: '進行中' }))
    const p2 = plan([second], { cases: saved })
    assert.deepEqual([p1.cases.length, p2.cases.length, p2.case(second)], [1, 0, saved[0].id])
  }
})

test('同一天有時間的排在沒時間的後面，再照檔名（R-9）', () => {
  const day = { material_date: '2026-10-12' }
  const p = plan([rec(['丙公司'], '丙測試', null, { ...day, material_time: '15:00:00' }), rec(['乙公司'], '乙測試', null, { ...day, material_time: '11:30:00' }), note(['甲公司'], '甲測試', null, day)])
  assert.deepEqual(p.cases.map((c) => c.customer_name), ['甲公司', '乙公司', '丙公司'])
})

test('重複轉寄：留轉寄時間較早的那份，另一份略過並註明和哪一份相同（INT-02）', () => {
  const late = mail(['範例食品'], '陳測試', 'chen@food.example.test', { dedupe_key: 'k1' })
  const early = mail(['範例食品'], '陳測試', 'chen@food.example.test', { dedupe_key: 'k1' })
  late.content.sent_at = '2026-10-06 11:02'
  early.content.sent_at = '2026-10-06 10:15'
  const p = plan([late, early])
  assert.deepEqual([p.of(late).status, p.of(late).skip_reason, p.of(late).duplicate_of, p.of(late).case_id], ['skipped', 'duplicate', early.id, null])
  assert.deepEqual([p.of(early).status, p.cases.length], ['done', 1])
})

test('已經處理過的那一份優先保留，後來才上傳的算重複（INT-02、NFR-01）', () => {
  const m = mail(['範例食品'], '陳測試', 'chen@food.example.test', { dedupe_key: 'k1' })
  const p = plan([m], { settled: [{ id: 'old', dedupe_key: 'k1' }] })
  assert.deepEqual([p.of(m).skip_reason, p.of(m).duplicate_of, p.cases.length], ['duplicate', 'old', 0])
  const waiting = mail(['範例食品'], '陳測試', 'x@food.example.test', { dedupe_key: 'k2', assign_status: 'pending' })
  const later = mail(['範例食品'], '陳測試', 'x@food.example.test', { dedupe_key: 'k2' })
  waiting.content.sent_at = '2026-10-09 10:00'
  later.content.sent_at = '2026-10-08 10:00'
  assert.equal(plan([later, waiting]).of(later).duplicate_of, waiting.id)
})

test('自動回覆記到窗口信箱相同的進行中案件備註；對不到就留著下次再試（INT-03）', () => {
  const auto = (o) => base({ kind: 'email', status: 'skipped', skip_reason: 'auto_reply', file_name: '信件_自動.eml', content: { text: '休假到 10/16', to: ['a@own.example.test'], from: { name: '陳測試', email: 'chen@food.example.test' } }, ...o })
  const c = kase({ status: '待補資料' })
  const m = auto()
  const p = plan([m], { cases: [c] })
  assert.deepEqual([p.cases, p.materials, p.notes.length, p.notes[0].case_id, p.notes[0].material_id], [[], [], 1, c.id, m.id])
  assert.match(p.notes[0].text, /自動回覆 10\/7.*信件_自動\.eml[\s\S]*休假到 10\/16/)
  assert.deepEqual(plan([auto()]).notes, [])
  assert.deepEqual(plan([auto()], { cases: [kase(), kase()] }).notes, [], '對到兩案不猜')
  assert.deepEqual(plan([auto()], { cases: [kase({ status: '已成交' })] }).notes, [])
  const twice = [auto({ dedupe_key: 'k' }), auto({ dedupe_key: 'k' })]
  const p2 = plan(twice, { cases: [kase()] })
  assert.deepEqual([p2.notes.length, p2.materials.length, p2.materials[0].skip_reason], [1, 1, 'duplicate'], '同一封自動回覆被轉寄兩次，備註只記一次')
})

test('不是這家的素材進待指定，訊息不說是哪一家（INT-06、PERM-02、AC-10）', () => {
  const c = kase()
  const list = [
    mail(['範例食品'], '陳測試', 'chen@food.example.test', { content: { text: 'x', to: ['someone@rival.example.test'], from: { email: 'chen@food.example.test' } } }),
    mail(['範例食品'], '陳測試', 'chen@food.example.test', { content: { text: 'x', to: ['a@notown.example.test'], from: { email: 'chen@food.example.test' } } }),
    rec(['範例食品'], '陳測試', 'chen@food.example.test', { content: { text: 'x', author: '外人甲' } }),
    note(['範例食品'], '陳測試', null, { content: { text: 'x', author: '外人' } }),
    note(['範例食品'], '陳測試', null, { content: { text: 'x', author: null } }),
  ]
  const p = plan(list, { cases: [c] })
  for (const m of list) {
    assert.deepEqual([p.code(m), p.of(m).case_id, p.of(m).assign_reason.candidates], ['not_this_client', null, []])
    assert.doesNotMatch(JSON.stringify(p.of(m)), /rival|外人|notown/)
  }
})

test('筆記檔名的名字是人員姓名的結尾就算；單一個字不算（INT-06）', () => {
  const by = (author) => note(['全新公司'], '柯測試', null, { content: { text: '', author } })
  for (const [author, ok] of [['小明', true], ['王小明', true], ['明', false], ['王小', false]]) {
    const m = by(author)
    assert.equal(plan([m]).code(m), ok ? null : 'not_this_client', author)
  }
})

test('信件沒有抄到窗口名字：用寄件人的名字（不是 AI 給的）', () => {
  const m = mail(['全新公司'], '林測試', 'lin@new.example.test', { identity: id(['全新公司'], null, 'lin@new.example.test') })
  assert.equal(plan([m]).cases[0].contact_name, '林測試')
})

test('別名表同一個寫法指到兩家：當作沒有別名，不自動配錯', () => {
  const aliases = [{ canonical_name: '甲公司', alias: '範例' }, { canonical_name: '乙公司', alias: '範 例' }]
  const m = note(['範例'], '陳小姐')
  const p = plan([m], { aliases, cases: [kase({ customer_name: '甲公司' }), kase({ customer_name: '乙公司' })] })
  assert.ok(!['甲公司', '乙公司'].includes(p.cases[0]?.customer_name))
  assert.equal(p.cases.length, 1)
})

test('可疑信、換窗口信照樣歸戶，但不補案件的空白信箱（SEC-01、SEC-03）', () => {
  for (const flag of [{ suspicious: true }, { contact_change: { quote: 'q', emails: ['new@food.example.test'] } }]) {
    const c = kase({ contact_email: null })
    const m = mail(['範例食品'], '陳測試', 'new@food.example.test', flag)
    const p = plan([m], { cases: [c] })
    assert.deepEqual([p.case(m), p.emails], [c.id, []])
  }
})

test('換窗口信提到的信箱，別的素材也不能拿來補（SEC-03）', () => {
  const c = kase({ contact_email: null })
  const n = note(['範例食品'], '陳測試', 'new@food.example.test')
  const p = planMatches({ materials: [n], cases: [c], aliases: ALIASES, settled: [], client, newId: () => 'x', blockedEmails: ['new@food.example.test'] })
  assert.deepEqual([p.materials[0].case_id, p.emails], [c.id, []])
})

test('換窗口信開的新案信箱留空；只是可疑的第一封信照舊帶入寄件人（R-9）', () => {
  const change = plan([mail(['範例旅行社'], '杜測試', 'du@travel.example.test', { contact_change: { quote: 'q', emails: [] } })])
  assert.equal(change.cases[0].contact_email, null)
  const bad = plan([mail(['範例旅行社'], '杜測試', 'du@travel.example.test', { suspicious: true })])
  assert.equal(bad.cases[0].contact_email, 'du@travel.example.test')
})

test('別的換窗口信提到、還沒查證的信箱，開新案也不帶入（SEC-03、R-9）', () => {
  const p = planMatches({ materials: [mail(['範例旅行社'], '杜測試', 'new@travel.example.test')], cases: [], aliases: ALIASES, settled: [], client, newId: () => 'x', blockedEmails: ['new@travel.example.test'] })
  assert.equal(p.cases[0].contact_email, null)
})

test('INT-09：AI 判定對到的進行中案件是另一個活動或案場 → 不自動歸戶，列待指定歸戶、原因「可能是另一案」，不補信箱', () => {
  const c = kase({ contact_email: null })
  const m = mail(['範例食品'], '陳測試', 'chen@food.example.test')
  const finding = { new_quote: '三號店', case_quote: '二號店' }
  const p = planMatches({ materials: [m], cases: [c], aliases: ALIASES, settled: [], client, newId: () => 'n1', otherCase: new Map([[`${m.id}|${c.id}`, finding]]) })
  const row = p.materials[0]
  assert.deepEqual([row.status, row.assign_status, row.case_id, row.assign_reason.code], ['identified', 'pending', null, 'maybe_other_case'])
  assert.deepEqual(row.assign_reason.candidates.map((x) => x.case_id), [c.id], '原案件列為候選，業務可以一鍵歸回去')
  assert.match(row.assign_reason.message, /三號店/)
  assert.deepEqual([p.emails, p.cases], [[], []], '不補信箱、不自己開新案，由業務決定')
})

test('INT-09：AI 沒標的、對到已結案的、這次才開的新案，照原規則（已結案仍直接開新案）', () => {
  const c = kase()
  const m = mail(['範例食品'], '陳測試', 'chen@food.example.test')
  assert.equal(plan([m], { cases: [c] }).of(m).case_id, c.id)
  const closed = kase({ status: '已成交' })
  const m2 = mail(['範例食品'], '陳測試', 'chen@food.example.test')
  const p2 = planMatches({ materials: [m2], cases: [closed], aliases: ALIASES, settled: [], client, newId: () => 'n1', otherCase: new Map([[`${m2.id}|${closed.id}`, { new_quote: 'x', case_quote: 'y' }]]) })
  assert.deepEqual([p2.materials[0].case_id, p2.cases.length], ['n1', 1])
})
