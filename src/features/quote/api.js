// W07 呼叫報價單後端 quote-doc（步驟 6-b）。規則：TECH-02、QUOTE-06、APV-08、CORE-03
// 連線（client）由頁面傳進來，這個檔案自己不 import supabase.js，所以能用 node --test 測。
// docx 與 PDF 在瀏覽器用 Carolyn 的套版程式產生（TECH-02），內容只讀後端組好的客戶版報價資料，前端不算任何金額（CORE-03）；
// 後端只檢查、算雜湊值、存進 quotes 儲存區。
import { buildQuoteDocx, buildQuotePdf } from './quote-files.js'

export async function callQuoteDoc(client, body) {
  const { data, error } = await client.functions.invoke('quote-doc', { body })
  if (!error) return data?.ok === false ? { ok: false, error: data.error ?? '報價單處理失敗' } : { ok: true, data }
  let reason = null
  try {
    reason = (await error.context.json())?.error ?? null
  } catch {
    reason = null
  }
  return { ok: false, error: reason ?? '報價單服務暫時無法使用，請稍後再試' }
}

// 看某一版（沒給就是最新一版）的客戶版報價資料與版本清單
export const loadQuote = ({ client, caseNo, quoteId }) =>
  callQuoteDoc(client, { action: 'view', case_no: caseNo, ...(quoteId ? { quote_id: quoteId } : {}) })

// 按「寄出」的前兩步（APV-08、QUOTE-03、QUOTE-05、QUOTE-06）：
//   1. 後端帶入單號、報價日、有效期限，回傳帶入後的報價資料
//   2. 用這份資料產生 PDF 與 docx，交給後端存檔（記下路徑與雜湊值）
// fontBase64：public/fonts/NotoSansTC-Regular.ttf 的 base64（頁面讀好傳進來，用 toBase64 轉）
// 寄信在 6-c 接在後面。
export async function prepareAndSaveFiles({ client, caseNo, quoteId, fontBase64 }) {
  const prepared = await callQuoteDoc(client, { action: 'prepare', case_no: caseNo, quote_id: quoteId })
  if (!prepared.ok) return prepared
  const data = prepared.data.document.data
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
