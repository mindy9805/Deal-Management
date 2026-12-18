# weekly-report：主管週報

給 Eric（排程）、Mindy（W01、部署）的呼叫方式。規則 RPT-01～RPT-07、FLOW-03、QUOTE-04、STG-04；設計 A-120。

函式用 POST 呼叫，內容是 JSON，用 `action` 指定動作。回傳的 `ok: false` 時 `error` 是白話說明，可以直接顯示。

## 動作

| `action` | 誰能呼叫 | 做什麼 |
|---|---|---|
| `view` | 業務主管、總經理 | W09 讀已存的週報。可以帶 `report_id` 指定哪一份，沒帶就是最新一份 |
| `generate` | 業務主管 | 「產出週報」：用基準日產出、存好、經寄信出口寄出。這一份已經寄過就只更新內容、不再寄 |
| `resend` | 業務主管 | 「重寄」：帶 `report_id`，用最新資料重算、存回、再寄一封 |
| `quote_todos` | 業務、業務主管、總經理 | 給 W01 的報價三類（違規、已過期報價、快到期），只含呼叫者自己公司 |
| `daily` | 排程（pg_cron） | 每天呼叫一次，見下 |

登入者呼叫時，標頭帶 `Authorization: Bearer <登入權杖>`。公司一律是登入者自己的公司；`client_code` 這類欄位不理。

## 排程怎麼呼叫（Eric，e-4）

每天呼叫一次，三家一起處理：

```sql
select net.http_post(
  url     := '<專案網址>/functions/v1/weekly-report',
  headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
  ),
  body    := '{"action":"daily"}'::jsonb
);
```

- 函式預設會檢查登入權杖（`verify_jwt`）：要嘛排程多帶 `Authorization: Bearer <公開金鑰>`，要嘛 Mindy 部署這個函式時關掉 `verify_jwt`。程式兩種都能接，由 Mindy 決定。
- `CRON_SECRET` 由 Mindy 放進函式密鑰與 Vault（`docs/寄信出口.md`）。密鑰沒設定或不相同，一律回 403。
- 逐家做兩件事：
  1. **每天檢查**：照基準日算快到期、已過期、違規，在函式的執行紀錄（Supabase 後台 Edge Functions → Logs）寫一行。結果不存表。
  2. **基準日的星期等於這一家設定的產出日**才產出週報並寄出。同一家、同一個基準日已經有週報就整份不動，所以排程重跑不會重複寄；寄失敗也不會自動重寄（FUP-08）。
- 一家失敗不影響其他家：回傳的 `results` 每家一列，失敗的有 `error`，執行紀錄也會寫「失敗」。

回傳例：

```json
{ "ok": true, "results": [
  { "client_code": "…", "base_date": "2026-10-14", "counts": { "expiring": 3, "expired": 1, "violation": 1 }, "generated": true, "sent": true, "mail_error": null }
] }
```

## 給 W01 的報價三類（Mindy）

```json
{ "action": "quote_todos" }
```

回傳 `rows`，每列 `{ owner_id, owner, category, case_no, customer, date, todo }`。`category` 是「違規」「已過期報價」「快到期」之一；`owner_id` 是負責業務的人員 id，W01 篩「只看我的」用它。和同一個基準日週報 ⑦ 的報價三類完全相同（同一支 `classify`）。

## 資料與規則的位置

- `rules.js`：純函式，件數、金額、到期、違規都在這裡算（CORE-03）。
- `data.js`：讀資料。登入者用權杖讀，排程用管理金鑰讀，**每個查詢都帶 `client_code=eq.<這一家>`**（`data.test.js` 檢查）。
- `handlers.js`：六個動作；寄信只經過 `_shared/mail/index.js` 的 `sendMail()`（NFR-04）。

## 追問那一半還沒接上

週報的追問類（逾期、今天到期、已回覆待更新、電話補件）要等 Mindy 步驟 4-b 的追問分類。接上之前，`data.js` 的 `followup_todos` 是 `null`，週報 ⑤ 顯示「追問分類尚未接上」（設計 R-6）。

## 測試

```
node --test supabase/functions/weekly-report/
```
