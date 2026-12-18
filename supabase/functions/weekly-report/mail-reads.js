// 週報讀「寄信紀錄」的兩個查詢（步驟 7-c，T-6）。只讀，不寫：寄信紀錄只有唯一寄信出口能寫（NFR-04、docs/寄信出口.md）。
// 獨立成一個檔案，是因為 tests/mail-outlet.test.js 用「同一個檔案裡同時出現寄信紀錄與寫入動作」判斷有沒有人自己寫寄信紀錄；
// 讀寫分開，檢查才不會誤判，也一眼看得出這裡只有讀。
// 規則：FUP-08（寄送失敗）、RPT-04（寄給誰）、PERM-02（每個查詢都帶公司條件）

// 寄送失敗（FUP-08）：追問、催辦、報價信的結果；週報信不屬於任何案件，另外在 W09 的寄送紀錄看
export const mailFailureLogs = (all, src, mine) => all(src, 'mail_logs', {
  select: 'id,client_code,case_id,kind,status,error_code,sent_at', case_id: 'not.is.null', kind: 'in.(followup,overdue,quote)', ...mine,
})

// W09 的寄送紀錄：這份週報最新一次寄信的結果（寄失敗也看得到原因）。clientParam 是 'eq.<公司代碼>'，reportParam 是 'eq.<週報 id>'
export const lastReportMail = (one, src, clientParam, reportParam) => one(src, 'mail_logs', {
  select: 'id,status,original_to,original_cc,actual_to,actual_cc,subject,error_code,error,sent_at,sent_on',
  client_code: clientParam, kind: 'eq.weekly_report', ref_id: reportParam, order: 'sent_at.desc,id.desc',
})
