// 寄前檢查的測試（m-a，T-1；設計 AC-2、AC-3、AC-5）。執行：node --test
// 全部用虛構公司與 example.test 信箱；真資料的誤擋測試在最後，只在有 _private/ 的電腦跑。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { checkInput, checkMail, findOtherCaseData, oneMailbox, shortForm } from './checks.js'
import { mailData, followup, quote, weekly } from './fixtures.js'

const ID = '11111111-1111-4111-8111-111111111111'
const input = (extra = {}) => ({ kind: 'followup', refId: ID, token: 'jwt', subject: 'T1-001 想再確認', text: '您好', ...extra })
const codes = (mail, data) => checkMail(mail, data).map((p) => p.code)
const other = (text, data = {}) => codes({ ...followup, text }, mailData(data))

// ── AC-5：輸入只收規定的欄位（INV-3）──

test('正確的輸入通過；token 和 cronSecret 擇一（AC-5）', () => {
  assert.equal(checkInput(input()).ok, true)
  assert.equal(checkInput({ kind: 'weekly_report', refId: ID, cronSecret: 's', subject: 'a', text: 'b' }).ok, true)
  assert.equal(checkInput({ kind: 'test', token: 'jwt', subject: 'a', text: 'b' }).ok, true)
})

test('多傳任何欄位都退回，大小寫不同也一樣（AC-5、INV-3）', () => {
  for (const key of ['to', 'cc', 'bcc', 'BCC', 'Cc', 'replyTo', 'headers', 'attachment', 'caseId', 'clientCode', 'system', 'Subject', '__proto__x']) {
    assert.equal(checkInput(input({ [key]: 'x@example.test' })).ok, false, key)
  }
})

test('少傳、傳錯、主旨夾帶換行都退回（AC-5）', () => {
  for (const [why, bad] of Object.entries({
    沒有種類: input({ kind: undefined }), 種類不對: input({ kind: 'reminder' }), 沒有refId: input({ refId: undefined }), refId不是代碼: input({ refId: "1' or 1=1" }),
    測試信不能帶refId: input({ kind: 'test' }), 沒有身分: input({ token: undefined }), 兩種身分都傳: input({ cronSecret: 's' }),
    主旨空白: input({ subject: '  ' }), 內文空白: input({ text: '' }), 主旨換行: input({ subject: 'a\r\nBcc: x@example.test' }), 主旨只有LF: input({ subject: 'a\nb' }),
    主旨不是文字: input({ subject: ['a'] }), 內文不是文字: input({ text: { a: 1 } }), 不是物件: null, 是陣列: [input()],
  })) assert.equal(checkInput(bad).ok, false, why)
})

// ── AC-2：收件人與案件 ──

test('資料齊全的追問信、催辦信、報價信、週報、測試信都通過', () => {
  assert.deepEqual(codes(followup, mailData()), [])
  assert.deepEqual(codes({ ...followup, kind: 'overdue' }, mailData({ ref: { kind: 'overdue', status: 'draft' } })), [])
  assert.deepEqual(codes(quote, mailData({ kind: 'quote' })), [])
  assert.deepEqual(codes(weekly, mailData({ kind: 'weekly_report' })), [])
  assert.deepEqual(codes({ kind: 'test', subject: '測試', text: '測試' }, mailData({ kind: 'test' })), [])
})

test('沒有負責業務或已停用 → no_owner；週報沒有在職主管 → no_manager（FUP-02、RPT-04）', () => {
  assert.deepEqual(codes(followup, mailData({ owner: null })), ['no_owner'])
  assert.deepEqual(codes(followup, mailData({ owner: { name: '業務一號', email: 't1-sales@example.test', active: false } })), ['no_owner'])
  assert.deepEqual(codes(weekly, mailData({ kind: 'weekly_report', managers: [] })), ['no_manager'])
  assert.deepEqual(codes(weekly, mailData({ kind: 'weekly_report', gms: [] })), [], '沒有總經理照常寄')
})

test('窗口信箱只和「已確認」的需求單比（FUP-02、SEC-03；審查必補 11）', () => {
  assert.deepEqual(codes(followup, mailData({ confirmedContact: 'new@client.example.test' })), ['recipient_mismatch'])
  assert.deepEqual(codes(followup, mailData({ confirmedContact: null })), ['recipient_mismatch'])
  assert.deepEqual(codes(followup, mailData({ confirmedContact: ' Window@Client.example.test ' })), [], '只差大小寫與空白')
  assert.deepEqual(codes(followup, mailData({ confirmedContact: undefined })), [], '沒有已確認版本，或匯入的案件')
  assert.deepEqual(codes(followup, mailData({ contactEmail: 'a@client.example.test, b@client.example.test', confirmedContact: undefined })), ['recipient_mismatch'])
})

test('沒有窗口信箱：追問信照寄，報價信不寄（FUP-03、R-5）', () => {
  assert.deepEqual(codes(followup, mailData({ contactEmail: null, confirmedContact: null })), [])
  assert.deepEqual(codes(quote, mailData({ kind: 'quote', contactEmail: '', confirmedContact: undefined })), ['no_contact'])
})

test('主旨要有案件編號；信件種類要和那一筆相符（INT-10、FUP-04）', () => {
  assert.deepEqual(codes({ ...followup, subject: '想再確認' }, mailData()), ['subject_missing_case_no'])
  assert.deepEqual(codes({ ...followup, kind: 'overdue' }, mailData()), ['bad_input'])
})

// ── 重複寄（R-7）──

test('已寄出 → already_sent；寄送中或結果不明 → send_unknown，而且不再列其他問題（審查必補 6）', () => {
  assert.deepEqual(codes(followup, mailData({ log: { status: 'sent' }, owner: null })), ['already_sent'])
  assert.deepEqual(codes(followup, mailData({ log: { status: 'sending' }, owner: null })), ['send_unknown'])
  assert.deepEqual(codes(followup, mailData({ ref: { kind: 'followup', status: 'replied' } })), ['already_sent'], '匯入的舊資料沒有寄信紀錄')
  assert.deepEqual(codes(quote, mailData({ kind: 'quote', ref: { status: 'sent' } })), ['already_sent'])
  assert.deepEqual(codes(followup, mailData({ ref: { kind: 'followup', status: 'failed' } })), [], '寄失敗的可以再寄')
})

test('週報：排程不重複寄，主管可以重寄；結果不明時都不行（R-7、FLOW-03）', () => {
  const sent = { kind: 'weekly_report', log: { status: 'sent' } }
  assert.deepEqual(codes(weekly, mailData({ ...sent, system: true })), ['already_sent'])
  assert.deepEqual(codes(weekly, mailData({ ...sent, system: false })), [])
  assert.deepEqual(codes(weekly, mailData({ kind: 'weekly_report', log: { status: 'sending' }, system: false })), ['send_unknown'])
})

// ── AC-3：他案資料（SEC-04、INV-4）──

test('別的案件的全名、去尾名稱、別名、英文別名、別家公司、案件編號 → 擋下，訊息不說是誰', () => {
  for (const text of ['參考丙丁貿易有限公司的做法', '丙丁貿易上次也這樣', '和小丙丁一樣', '像 BING Ding studio 那樣', '虛構二號公司也在用', '同 T2-009 的做法', '丙 丁 貿 易', 'ＢＩＮＧ　ＤＩＮＧ　ＳＴＵＤＩＯ']) {
    const problems = checkMail({ ...followup, text: `您好：\n${text}` }, mailData())
    assert.deepEqual(problems.map((p) => p.code), ['other_case_data'], text)
    assert.match(problems[0].message, /內文第 2 行/)
    assert.doesNotMatch(problems[0].message, /丙|丁|bing|虛構|T2/i, text)
  }
  assert.deepEqual(codes({ ...followup, subject: 'T1-001 丙丁貿易' }, mailData()), ['other_case_data'])
})

test('SEC-04：報價信、逾期催辦信也一樣，內文或主旨有別家客戶名、案件編號就擋下（步驟 8 AC-5）', () => {
  const quoteData = mailData({ kind: 'quote' })
  for (const text of ['您好：\n附上報價單，另參考丙丁貿易有限公司的規格。', '您好：\n和虛構二號公司同一個方案。', '您好：\n同 T2-009 的價格。']) {
    const problems = checkMail({ ...quote, text }, quoteData)
    assert.deepEqual(problems.map((p) => p.code), ['other_case_data'], text)
    assert.doesNotMatch(problems[0].message, /丙丁|虛構|T2/, '訊息不說是哪一家')
  }
  assert.deepEqual(codes({ ...quote, subject: '報價單 Q-T1-261014-01 小丙丁' }, quoteData), ['other_case_data'])
  const overdue = mailData({ ref: { kind: 'overdue', status: 'draft' } })
  assert.deepEqual(codes({ ...followup, kind: 'overdue', text: '您好：\n像 Bing Ding Studio 那樣。' }, overdue), ['other_case_data'])
  assert.deepEqual(codes(quote, quoteData), [], '自己的報價照常可寄')
})

test('名稱互相包含：從長的比（審查必補 4）', () => {
  const own = { customerName: '甲乙', otherNames: ['甲乙國際'] }
  assert.deepEqual(other('甲乙國際的報價', own), ['other_case_data'], '自己的短名不能把別家的長名遮掉')
  assert.deepEqual(other('甲乙您好', own), [])
  const longer = { customerName: '甲乙國際股份有限公司', otherNames: ['甲乙'] }
  assert.deepEqual(other('甲乙國際您好', longer), [], '別家的短名包在自己的長名裡，不算')
  assert.deepEqual(other('甲乙您好', longer), ['other_case_data'])
  assert.deepEqual(other('戊己工坊您好', { customerName: '戊己工坊', otherNames: ['戊己工坊有限公司'] }), [], '同一個客戶有兩個案件')
})

test('兩個字以下的別名只比主旨（Q-059-2）；英文別名要是完整的字', () => {
  const data = { otherNames: ['Art'], otherAliases: ['早安'] }
  assert.deepEqual(other('早安，想再跟您確認', data), [])
  assert.deepEqual(codes({ ...followup, subject: 'T1-001 早安' }, mailData(data)), ['other_case_data'])
  assert.deepEqual(other('早安，您好', { otherNames: ['早安有限公司'] }), [], '去掉「有限公司」後剩兩個字，也當成簡稱')
  assert.deepEqual(other('早安有限公司您好', { otherNames: ['早安有限公司'] }), ['other_case_data'])
  assert.deepEqual(other('Article about party start', data), [])
  assert.deepEqual(other('和 Art 合作', data), ['other_case_data'])
})

test('別的案件的金額，三種寫法都抓得到（AC-3）', () => {
  const data = { otherAmounts: [84924, 19420632], ownAmounts: [] }
  for (const text of ['報價 84,924 元', '報價84924元', '大約 8.5 萬', 'NT$84,924', 'NTD84924', '８４，９２４', '30,000-84,924', '84,924.00', '1942.1萬', '1,942.06 萬']) assert.deepEqual(other(text, data), ['other_case_data'], text)
  for (const text of ['84,925 元', '約 8 萬', '184,924', '849,240', '電話 0912-84924-1', '手機 0984924123', '單號 Q-T1-84924-01', '編號 AB84924', 'a84924@client.example.test']) assert.deepEqual(other(text, data), [], text)
})

test('自己的案件也有的金額不算；5 位數以下、日期、電話不誤擋（AC-3）', () => {
  assert.deepEqual(other('預算 50 萬，也就是 500,000 元', { otherAmounts: [500000], ownAmounts: [500000] }), [])
  assert.deepEqual(other('2026-10-14 下午 1430，共 9,999 份，電話 02-2345-6789', { otherAmounts: [9999, 20261014, 2026, 1430] }), [])
})

test('週報可以列出自己公司的多個案件，出現別家的就擋（RPT-04、AC-3）', () => {
  const data = mailData({ kind: 'weekly_report', ownNames: ['庚辛設計', '壬癸餐飲'], ownCaseNos: ['T1-001', 'T1-002'] })
  assert.deepEqual(codes({ ...weekly, text: 'T1-001 庚辛設計、T1-002 壬癸餐飲：成本 12,345、毛利 30%' }, data), [])
  assert.deepEqual(codes({ ...weekly, text: 'T2-009 丙丁貿易' }, data), ['other_case_data', 'other_case_data'])
})

// ── R-10：內部數字（QUOTE-01）──

test('給客戶的信有內部用詞或內部金額 → internal_data；報價金額與客戶預算不算（AC-3）', () => {
  for (const text of ['我們的毛利是 30%', '成本較高', '含管理費', '低於底價', '還可以議價', '核准層級', '成　本', '共 50,550 元', '6,066 元', '約 6.9 萬']) assert.deepEqual(other(text), ['internal_data'], text)
  assert.deepEqual(codes({ ...quote, text: '未稅 80,880、稅 4,044、含稅 84,924' }, mailData({ kind: 'quote' })), [])
  assert.deepEqual(other('您提到預算 69,044 元', { allowedAmounts: [69044] }), [], '剛好等於客戶自己的預算')
  const [p] = checkMail({ ...followup, text: '您好\n底價 69,044' }, mailData())
  assert.match(p.message, /內文第 2 行.*底價/)
})

// ── AC-6、AC-4：報價單與測試信箱 ──

test('報價未核准、資料沒備好、報價日不是基準日 → 不寄（APV-01、QUOTE-03、AC-6）', () => {
  const q = (ref, extra = {}) => codes(quote, mailData({ kind: 'quote', ref, ...extra }))
  for (const status of ['draft', 'submitted', 'rejected']) assert.deepEqual(q({ status }), ['quote_not_approved'], status)
  for (const ref of [{ quote_no: null }, { quote_date: '2026-10-13' }, { quote_date: null }, { valid_until: null }, { files: null }, { files: { pdf: { path: 'x' } } }]) assert.deepEqual(q(ref), ['quote_not_ready'], JSON.stringify(ref))
  assert.deepEqual(q({ quote_no: null, files: null, quote_date: null }, { preview: true }), [], '預覽時 PDF 還沒產生')
})

test('附件：路徑、內容、雜湊值、大小都要對（AC-6、APV-08）', () => {
  const at = (attachment) => codes(quote, mailData({ kind: 'quote', attachment }))
  const good = mailData({ kind: 'quote' }).attachment
  assert.deepEqual(at(good), [])
  for (const [why, bad] of Object.entries({
    別的案件: { ...good, path: 'T1/T1-002/v1/a.pdf' }, 別家: { ...good, path: 'T2/T1-001/a.pdf' }, 往上跳: { ...good, path: 'T1/T1-001/../../T2/T2-009/a.pdf' }, 編碼的往上跳: { ...good, path: 'T1/T1-001/%2e%2e/a.pdf' },
    反斜線: { ...good, path: 'T1/T1-001/..\\a.pdf' }, 被換掉: { ...good, actualSha256: 'b'.repeat(64) }, 讀不到: { ...good, bytes: null },
    不是PDF: { ...good, bytes: new TextEncoder().encode('<html>') }, 太大: { ...good, bytes: Object.assign(new Uint8Array(3 * 1024 * 1024 + 1), { 0: 37, 1: 80, 2: 68, 3: 70, 4: 45 }) },
  })) assert.deepEqual(at(bad), ['attachment_invalid'], why)
})

test('測試信箱要剛好一個合法信箱；測試模式要開著（DEMO-01、AC-4）', () => {
  const s = (settings) => codes(followup, mailData({ settings }))
  for (const v of [null, '', '  ', 'a@x.example.test,b@y.example.test', 'a@x.example.test;b@y.example.test', 'a@x.example.test b@y.example.test', 'a@x.example.test\r\nBcc: b@y.example.test', 'a@x.example.test\n', '<a@x.example.test>', 'a@@x.example.test', 'abc', 'a@localhost']) {
    assert.deepEqual(s({ test_mailbox: v }), ['test_mailbox_invalid'], JSON.stringify(v))
  }
  for (const v of [false, null, 'true', undefined]) assert.deepEqual(s({ test_mode: v }), ['test_mode_off'], String(v))
  assert.deepEqual(codes(followup, { ...mailData(), settings: null }), ['test_mailbox_invalid', 'test_mode_off'], '設定讀不到')
  assert.equal(oneMailbox('box@example.test'), 'box@example.test')
})

test('好幾個問題一次列出來', () => {
  assert.deepEqual(codes({ ...followup, subject: '想再確認', text: '丙丁貿易的底價' }, mailData({ owner: null, settings: { test_mailbox: null } })),
    ['no_owner', 'subject_missing_case_no', 'other_case_data', 'internal_data', 'test_mailbox_invalid'])
})

// ── 真資料的誤擋測試（審查必補 4）：只在有 _private/ 的電腦跑，失敗訊息不印出名稱 ──

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const dir = join(root, '_private')
const skip = existsSync(join(dir, '設定檔')) && existsSync(join(dir, '素材')) ? false : '沒有 _private/（只在組員電腦）'

test('真資料：既有案件的名稱，不會把其他案件的素材誤擋（AC-3）', { skip }, async () => {
  const { readXlsx, toBook } = await import('../../../../tests/helpers/read-xlsx.js')
  const book = (f) => toBook(readXlsx(join(dir, '設定檔', f)))
  const cases = book('案件追蹤表_0915-1013.xlsx').案件追蹤.slice(2).map((r) => ({ no: String(r.values[0]), name: String(r.values[2]), price: Number(r.values[14]) || null }))
  assert.equal(cases.length, 15)

  const walk = (d) => readdirSync(d).flatMap((f) => statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)])
  const decode = (f) => {
    const raw = readFileSync(f, 'utf8')
    if (!/Content-Transfer-Encoding: *base64/i.test(raw)) return raw
    return Buffer.from(raw.split(/\r?\n\r?\n/).slice(1).join('').replace(/\s/g, ''), 'base64').toString('utf8')
  }
  const materials = walk(join(dir, '素材', '訪談素材_0915-1013')).map((f) => ({ f: f.split('/').pop(), text: decode(f) }))
  assert.equal(materials.length, 26)

  const index = { ownNames: [], otherNames: cases.map((c) => c.name), otherAliases: cases.map((c) => shortForm(c.name)), ownCaseNos: [], otherCaseNos: cases.map((c) => c.no), ownAmounts: [], otherAmounts: cases.map((c) => c.price).filter(Boolean) }
  // 只有一份素材真的在講既有案件（INT-05 的例子），其他 25 份都不該命中
  const hit = materials.filter((m) => findOtherCaseData('', m.text, index).length)
  assert.equal(hit.length, 1, `命中的素材：${hit.map((m) => m.f).join('、')}`)
  const own = cases.find((c) => hit[0].text.includes(shortForm(c.name)))
  assert.deepEqual(findOtherCaseData('', hit[0].text, { ...index, ownNames: [own.name, shortForm(own.name)] }), [], '它寄給自己的案件時不該被擋')
})

test('真資料：設定檔的欄位名稱與範圍項目沒有內部用詞，放進追問信和報價信不會被擋（QUOTE-01）', { skip }, async () => {
  const { readXlsx, toBook } = await import('../../../../tests/helpers/read-xlsx.js')
  const files = readdirSync(join(dir, '設定檔')).filter((f) => /^產業設定.*\.xlsx$/.test(f))
  assert.ok(files.length >= 3)
  for (const f of files) {
    const b = toBook(readXlsx(join(dir, '設定檔', f)))
    const words = [...b.需求欄位.map((r) => r.values[1]), ...b.範圍項目.flatMap((r) => r.values)].filter((v) => typeof v === 'string')
    assert.ok(words.length > 20)
    assert.deepEqual(codes({ ...followup, text: words.join('\n') }, mailData()), [], f)
  }
})
