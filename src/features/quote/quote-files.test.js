// 報價單套版程式（Carolyn 照 c-3 提示詞產出的 quote-files.js）的檢查。執行：node --test
// 規則：QUOTE-01（只列允許的金額、沒有內部用詞）、QUOTE-02（包含／不包含）、APV-03（月費制）、
//       APV-08（寄出前單號與日期顯示「寄出時產生」）、QUOTE-06、TECH-02（docx＋PDF 在瀏覽器產生）、NFR-01
// 設計：A-098 AC-1（docx 的文字）、AC-2（月費制的列）、AC-10（同一份資料產生同一份 PDF）、INV-2、INV-3
// docx 解開 XML 比對文字；PDF 的字型是子集編碼，文字只能人工打開看（設計「怎麼驗證」）。
// 資料只用自製的數字與中性名稱（tracker：提交進 repo 的測試不放素材）。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { docxText, numbersIn } from '../../../tests/helpers/docx-text.js'
import { buildQuoteDocx, buildQuotePdf } from './quote-files.js'

const FONT = readFileSync(new URL('../../../public/fonts/NotoSansTC-Regular.ttf', import.meta.url)).toString('base64')
const MAX_PDF = 3 * 1024 * 1024 // 寄信出口收的 PDF 上限（_shared/mail/checks.js）

// 一般案件（已寄出：單號、日期都有）
const SENT = Object.freeze({
  company: { name: '範例公司', address: null, phone: null },
  quote_no: 'Q-ABC-261014-01',
  quote_date: '2026-10-14',
  valid_until: '2026-11-13',
  valid_days: 30,
  customer: { name: '範例客戶股份有限公司', contact_name: '範例窗口', contact_email: 'contact@example.com' },
  owner: { name: '範例業務', email: 'sales@example.com' },
  items: [{ name: '場地布置', detail: null }, { name: '活動執行人員', detail: null }],
  monthly: null,
  price_net: 123400,
  tax_label: '營業稅 5%',
  tax: 6170,
  gross: 129570,
  scope_included: ['場地布置', '活動當天執行'],
  scope_excluded: [],
  note: null,
  locked_at: '2026-10-14T10:00:00+08:00',
})

// 套版程式只能讀白名單欄位：多塞內部資料進去，也不能印出來（QUOTE-01、INV-2）
const WITH_INTERNAL = {
  ...SENT,
  items: [{ name: '場地布置', detail: null, amount: 45678, category: '成本' }],
  cost: 70001,
  floor_price: 99887,
  margin: '0.31',
  negotiation: { label: '可議價空間', amount: 5432 },
  approval_level: '業務主管＋總經理',
  internal_note: '成本 70001、底價 99887、毛利率 31%',
}

async function docxOf(data) {
  const blob = await buildQuoteDocx(data)
  return docxText(new Uint8Array(await blob.arrayBuffer()))
}

test('docx：金額只有未稅、稅額、含稅，沒有單項金額與內部數字（QUOTE-01、AC-1、INV-2）', async () => {
  const { text } = await docxOf(WITH_INTERNAL)
  for (const shown of ['123,400', '6,170', '129,570', '營業稅 5%', '未稅合計', '含稅總價']) {
    assert.ok(text.includes(shown), `要印出「${shown}」`)
  }
  // 出現的數字只能是：單號、日期、有效天數、稅率、三個允許的金額
  const allowed = new Set(['261014', '01', '2026', '10', '14', '11', '13', '30', '5', '123,400', '6,170', '129,570'])
  const extra = numbersIn(text).filter((n) => !allowed.has(n))
  assert.deepEqual(extra, [], '不能出現允許以外的數字（單項金額、成本、底價、議價空間）')
  for (const word of ['成本', '管理費', '毛利', '底價', '議價', '核准']) {
    assert.ok(!text.includes(word), `不能出現內部用詞「${word}」`)
  }
})

test('docx：照範本的順序列出基本資料、項目、金額、範圍與備註（QUOTE-02、QUOTE-06）', async () => {
  const { text } = await docxOf(SENT)
  const order = ['報　價　單', '範例公司', '報價單號', 'Q-ABC-261014-01', '報價日', '2026-10-14', '有效期限', '2026-11-13',
    '範例客戶股份有限公司', '範例窗口／contact@example.com', '範例業務／sales@example.com',
    '項目明細', '場地布置', '活動執行人員', '金額（元）', '範圍包含', '・活動當天執行', '範圍不包含', '無',
    '備註', '本報價單自報價日起 30 日內有效。']
  let at = -1
  for (const piece of order) {
    const next = text.indexOf(piece, at + 1)
    assert.ok(next > at, `「${piece}」要出現在前一項之後`)
    at = next
  }
  // 公司地址、電話沒有時，抬頭只印公司名稱，不留多餘的「｜」（tracker T-4 補的一句）
  assert.ok(!text.includes('｜'), '抬頭不能有多餘的分隔線')
})

test('docx：還沒寄出時，單號、報價日、有效期限都顯示「寄出時產生」（APV-08、QUOTE-03、QUOTE-05）', async () => {
  const { text } = await docxOf({ ...SENT, quote_no: null, quote_date: null, valid_until: null })
  assert.equal(text.split('寄出時產生').length - 1, 3)
  assert.ok(!text.includes('Q-ABC'))
})

test('docx：月費制列每月費用、合約月數、前置費，再列整約未稅、稅額、含稅（APV-03、AC-2）', async () => {
  const { text } = await docxOf({
    ...SENT,
    monthly: { monthly_fee: 50000, months: 12, setup_fee: 30000 },
    price_net: 630000, tax: 31500, gross: 661500,
  })
  const order = ['每月費用', '50,000', '合約月數', '12 個月', '前置費', '30,000', '整約未稅', '630,000', '營業稅 5%', '31,500', '含稅總價', '661,500']
  let at = -1
  for (const piece of order) {
    const next = text.indexOf(piece, at + 1)
    assert.ok(next > at, `「${piece}」要出現在前一項之後`)
    at = next
  }
})

test('docx：同一份資料產生的內容一樣（NFR-01、AC-10）', async () => {
  const [a, b] = await Promise.all([docxOf(SENT), docxOf(SENT)])
  assert.equal(a.xml, b.xml)
})

test('PDF：是 PDF 檔、大小在寄信出口的上限內，同一份資料產生同一個檔（QUOTE-06、AC-10、INV-3）', async () => {
  const build = async () => new Uint8Array(await (await buildQuotePdf(SENT, FONT)).arrayBuffer())
  const first = await build()
  const second = await build()
  assert.equal(Buffer.from(first.subarray(0, 5)).toString('latin1'), '%PDF-')
  assert.ok(first.length < MAX_PDF, `PDF 是 ${first.length} bytes，超過寄信出口的上限`)
  const sha = (b) => createHash('sha256').update(b).digest('hex')
  assert.equal(sha(first), sha(second), '同一份資料、同一個鎖定時間，PDF 要一模一樣')
})
