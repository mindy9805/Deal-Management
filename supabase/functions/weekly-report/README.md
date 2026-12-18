# weekly-report：主管週報

給 Eric（排程）、Mindy（W01、部署）的呼叫方式。規則 RPT-01～RPT-07、FLOW-03、QUOTE-04、STG-04；設計 A-120。

函式用 POST 呼叫，內容是 JSON，用 `action` 指定動作。回傳的 `ok: false` 時 `error` 是白話說明，可以直接顯示。

## 動作

| `action` | 誰能呼叫 | 做什麼 |
|---|---|---|
| `view` | 業務主管、總經理 | W09 讀已存的週報。可以帶 `report_id` 指定哪一份，沒帶就是最新一份 |
| `generate` | 業務主管 | 「產出週報」：用基準日產出、存好、經寄信出口寄出。這一份已經寄過就只更新內容、不再寄 |
| `resend` | 業務主管 | 「重寄」：帶 `report_id`，用最新資料重算、存回、再寄一封 |
| `quote_todos` | 業務、業務主管、總經理 | 給 W01 的報價三類（違規、已過期報價、快到期）與寄送失敗（FUP-08，`label` 是「寄送失敗」），只含呼叫者自己公司 |
| `daily` | 排程（pg_cron） | 每天呼叫一次，見下 |

登入者呼叫時，標頭帶 `Authorization: Bearer <登入權杖>`。公司一律是登入者自己的公司；`client_code` 這類欄位不理。

## 排程怎麼呼叫（e-4，Hsuan 接手；設計 A-135）

每天呼叫一次，三家一起處理：

```sql
select net.http_post(
  url     := '<專案網址>/functions/v1/weekly-report',
  headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'anon_key'),
    'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
  ),
  body    := '{"action":"daily"}'::jsonb
);
```

- 函式預設會檢查登入權杖（`verify_jwt`），`supabase/config.jsonc` 沒有關掉，所以排程要多帶 `Authorization: Bearer <公開金鑰>`（Vault 的 `anon_key`，和假日表排程同一個），只帶 `x-cron-secret` 會被 Edge 閘道擋下。
- `CRON_SECRET` 由 Mindy 放進函式密鑰與 Vault（`docs/寄信出口.md`）。密鑰沒設定或不相同，一律回 403。
- 逐家做兩件事：
  1. **每天檢查**：照基準日算報價快到期、已過期、違規（QUOTE-03、QUOTE-04、STG-04），以及追問逾期、今天到期（FUP-04，和 W01、週報用同一套追問分類），在函式的執行紀錄（Supabase 後台 Edge Functions → Logs）寫一行。結果不存表。追問讀取出錯時，那一家當天整行寫「失敗」。
  2. **基準日的星期等於這一家設定的產出日**才產出週報並寄出。同一家、同一個基準日已經有週報就整份不動，所以排程重跑不會重複寄；寄失敗也不會自動重寄（FUP-08）。
- 一家失敗不影響其他家：回傳的 `results` 每家一列，失敗的有 `error`，執行紀錄也會寫「失敗」。

回傳例：

```json
{ "ok": true, "results": [
  { "client_code": "…", "base_date": "2026-10-14", "counts": { "expiring": 3, "expired": 1, "violation": 1, "followup_overdue": 3, "followup_due_today": 1 }, "generated": true, "sent": true, "mail_error": null }
] }
```

### 換基準日會觸發週報（展示前要知道）

排程每天台灣 07:00（UTC 23:00）呼叫一次 `daily`，函式照**設定裡的基準日**判斷，不是照真實日期。所以改了基準日，下一次排程就用新的基準日跑（RPT-01、FLOW-03、CORE-05）：

- 新基準日的星期**等於**某一家設定的產出日（`client_settings.weekly_report_weekday`）：那一家會產出新週報，並經寄信出口寄出（只寄測試信箱，DEMO-01、NFR-04）。
- 新基準日**不是**產出日：只在執行紀錄寫一行，不產出、不寄信。
- 那個基準日已經有週報：整份不動、不重寄（`already_exists`），同一個基準日排程重跑不會重複寄。
- 三家各自判斷，產出日不同就可能只有其中幾家寄信。

展示要換基準日時，先查每一家的產出日，再決定換到哪一天。教學情境的基準日 2026-10-14 是星期三。

### 改 `daily` 之前先在群組說

資料庫測試 `supabase/tests/database/e4_schedule.test.sql` 會檢查排程送出的請求：網址、`x-cron-secret` 與 `Authorization` 標頭、內容必須剛好是 `{"action":"daily"}`。要改動作名稱或請求內容，先在群組說，不然測試會失敗。函式回傳的格式不在這份測試裡，由 `handlers.test.js` 檢查。

## 給 W01 的報價三類（Mindy）

```json
{ "action": "quote_todos" }
```

回傳 `rows`，每列 `{ owner_id, owner, category, case_no, customer, date, todo }`。`category` 是「違規」「已過期報價」「快到期」之一；`owner_id` 是負責業務的人員 id，W01 篩「只看我的」用它。和同一個基準日週報 ⑦ 的報價三類完全相同（同一支 `classify`）。

## 資料與規則的位置

- `rules.js`：純函式，件數、金額、到期、違規都在這裡算（CORE-03）。
- `data.js`：讀資料。登入者用權杖讀，排程用管理金鑰讀，**每個查詢都帶 `client_code=eq.<這一家>`**（`data.test.js` 檢查）。
- `handlers.js`：六個動作；寄信只經過 `_shared/mail/index.js` 的 `sendMail()`（NFR-04）。

## 追問類

週報的追問類（逾期、今天到期、已回覆待更新、電話補件）由 `followup-manage/report-todos.js` 提供，和 W01 今日待辦共用 `followup-manage/classify.js`，兩邊不會各算各的（設計 R-6）。

- 產出、排程照當天的基準日算；重寄照那份週報自己的基準日。
- `quote_todos` 只要報價，不讀追問；排程每天的檢查（含非產出日）會讀追問，算逾期與今天到期的件數寫進執行紀錄（FUP-04）。
- 到期日超出假日表涵蓋範圍時只跳過週末照樣算，逾期與今天到期都列，註記寫「假日表未涵蓋 某日～某日，只排除週末」（FUP-09）。假日表完全沒資料時不估，不列。
- 已經存好的週報內容不會自動變，要按「產出週報」或「重寄」才會帶入追問。

## 測試

```
node --test supabase/functions/weekly-report/
```
