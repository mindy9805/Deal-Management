// W07 呼叫報價單後端 quote-doc（步驟 6-b、6-c）。規則：TECH-02、QUOTE-06、APV-01、APV-05、APV-08、FLOW-03、FUP-08、CORE-03、PERM-02
// 連線（client）由頁面傳進來，這個檔案自己不 import supabase.js，所以能用 node --test 測。
// docx 與 PDF 在瀏覽器用 Carolyn 的套版程式產生（TECH-02），內容只讀後端組好的客戶版報價資料，前端不算任何金額（CORE-03）；
// 後端只檢查、算雜湊值、存進 quotes 儲存區。
// 套版程式（docx、pdfmake 套件約 2MB）用到才載入，其他畫面不用一起下載
const files = () => import('./quote-files.js')

// 失敗時回 { ok: false, error }；寄信結果不明時多帶 unknown: true（畫面要鎖住寄出鈕，R-9、FUP-08）
// unknown：不確定信有沒有寄出；sent：信已寄出、只是記錄沒寫完（R-9、FUP-08）。兩種畫面都要照實說
const failure = (body) => ({
  ok: false, error: body?.error ?? '報價單處理失敗',
  ...(body?.unknown === true ? { unknown: true } : {}), ...(body?.sent === true ? { sent: true } : {}),
})

export async function callQuoteDoc(client, body) {
  const { data, error } = await client.functions.invoke('quote-doc', { body })
  if (!error) return data?.ok === false ? failure(data) : { ok: true, data }
  let reply = null
  try {
    reply = await error.context.json()
  } catch {
    reply = null
  }
  return reply?.error ? failure(reply) : { ok: false, error: '報價單服務暫時無法使用，請稍後再試' }
}

// 看某一版（沒給就是最新一版）的客戶版報價資料與版本清單
export const loadQuote = ({ client, caseNo, quoteId }) =>
  callQuoteDoc(client, { action: 'view', case_no: caseNo, ...(quoteId ? { quote_id: quoteId } : {}) })

// 按「寄出」的前兩步（APV-08、QUOTE-03、QUOTE-05、QUOTE-06）：
//   1. 後端帶入單號、報價日、有效期限，回傳帶入後的報價資料
//   2. 用這份資料產生 PDF 與 docx，交給後端存檔（記下路徑與雜湊值）
// fontBase64：public/fonts/NotoSansTC-Regular.ttf 的 base64（頁面讀好傳進來，用 toBase64 轉）
// 寄信接在後面（sendQuote）。
export async function prepareAndSaveFiles({ client, caseNo, quoteId, fontBase64 }) {
  const prepared = await callQuoteDoc(client, { action: 'prepare', case_no: caseNo, quote_id: quoteId })
  if (!prepared.ok) return prepared
  const data = prepared.data.document.data
  const { buildQuoteDocx, buildQuotePdf } = await files()
  const [pdf, docx] = await Promise.all([buildQuotePdf(data, fontBase64), buildQuoteDocx(data)])

  const form = new FormData()
  form.append('action', 'save_files')
  form.append('case_no', caseNo)
  form.append('quote_id', quoteId)
  form.append('pdf', pdf, `${data.quote_no}.pdf`)
  form.append('docx', docx, `${data.quote_no}.docx`)
  const saved = await callQuoteDoc(client, form)
  if (!saved.ok) return saved
  return { ok: true, data, files: saved.data.files }
}

// ArrayBuffer → base64。分段轉，避免大檔（字型約 7MB）一次展開超過呼叫堆疊的上限
export function toBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}

// APV-01、APV-05（設計 R-12）：送核。後端先做寄前掃描，通過才呼叫既有的 submit_quote
export const submitQuote = ({ client, caseNo, quoteId }) =>
  callQuoteDoc(client, { action: 'submit', case_no: caseNo, quote_id: quoteId })

// QUOTE-06、FLOW-03（設計 R-9）：寄出＝帶入單號 → 產生並存檔 → 經唯一寄信出口寄出並記錄。
// 前兩步沒成功就不寄（INV-1）；寄信結果不明時回 unknown，畫面不能讓業務再按。
// resume（補完寄出紀錄）：信已經寄出，只差紀錄，直接呼叫 send，不重新帶入單號、不重新存檔（A-104 審查 #1）
export async function sendQuote({ client, caseNo, quoteId, fontBase64, resume = false }) {
  if (!resume) {
    const saved = await prepareAndSaveFiles({ client, caseNo, quoteId, fontBase64 })
    if (!saved.ok) return saved
  }
  return callQuoteDoc(client, { action: 'send', case_no: caseNo, quote_id: quoteId })
}

// QUOTE-06、PERM-02：寄出後下載存好的檔。用自己的登入讀 quotes 儲存區，只讀得到自己公司的資料夾
export async function downloadStored({ client, path }) {
  const { data, error } = await client.storage.from('quotes').download(path)
  if (error || !data) return { ok: false, error: '報價單檔案下載不到，請稍後再試或找系統管理員' }
  return { ok: true, blob: data }
}

// TECH-02：寄出前的預覽檔，用畫面上的報價資料當場產生，不存檔（單號還沒帶入，檔案上印「寄出時產生」）
export async function previewFile({ data, kind, fontBase64 }) {
  const { buildQuoteDocx, buildQuotePdf } = await files()
  return kind === 'pdf' ? buildQuotePdf(data, fontBase64) : buildQuoteDocx(data)
}
