// 呼叫後端函式 config-import 上傳 xlsx（1-d，T-9；設計 R-10、R-11）。
// kind：config（產業設定檔）或 roster（試用客戶設定）。登入權杖由 supabase-js 自動帶上，後端再確認身分（PERM-04）。
import { supabase } from '../../lib/supabase.js'

export async function uploadImport(kind, file) {
  const { data, error } = await supabase.functions.invoke('config-import', {
    body: file,
    headers: { 'x-import-kind': kind, 'x-file-name': encodeURIComponent(file.name), 'Content-Type': 'application/octet-stream' },
  })
  if (!error) return { data }
  // 後端函式回的錯誤訊息是白話，照原文顯示
  let message = '匯入失敗，請稍後再試；一直失敗請告訴組內'
  try {
    const body = await error.context?.json?.()
    if (body?.error) message = body.error
  } catch {
    // 讀不到內容就用預設訊息
  }
  return { error: message }
}
