# 既有案件匯入：怎麼執行

把案件追蹤表的 15 筆既有案件匯進系統（PRD STG-05）。由 Mindy 在自己電腦執行（組內決定 2026-12-17，Q1 選 C）。

- 可以重跑：已經存在的案件編號略過，不重複建立。
- 每筆寫一筆「系統匯入」異動紀錄，含來源檔名與列號；核准紀錄標「匯入，無明細」；匯入的案件不算新進案件。
- 檢查沒過、或寫入途中出錯，**整份都不寫**，資料庫不會留下一半。
- 管理金鑰只在終端機輸入，不放進 repo、不存進檔案、也不用貼給任何人（TECH-03）。

> **到期日怎麼來（e-2f）**：匯入時資料庫會自動替案件記下這家生效的產業設定，已寄出的報價補上有效期限（報價日＋設定的 quote_valid_days，QUOTE-03），由 `supabase/migrations/20261218160000_e2f_legacy_quote_validity.sql` 處理，不用另外執行。這家還沒有生效的設定時，有效期限留空，週報會列「報價沒有有效期限」，所以要先匯入產業設定再匯入既有案件。追問到期日不存，W01、週報用寄出日加工作天即時算（FUP-04）。

## 執行前

- 這個分支已合併到 `main`，而且資料庫結構（`supabase/migrations/20261217110000_e2_legacy_import.sql`）已部署到雲端。
- 電腦上有 `_private/設定檔/案件追蹤表_0915-1013.xlsx`。
- 雲端資料庫已經有三家試用客戶與人員名單（步驟 1 匯入的那份）。

以下指令在 Mac 的「終端機」執行，一行一行複製貼上。

## 第 1 步：到專案資料夾，更新到最新

```bash
cd ~/Desktop/Deal\ Management
```

```bash
git checkout main && git pull
```

資料夾不在這裡的話，把第一行換成你放 repo 的位置。

## 第 2 步：輸入專案網址與管理金鑰

到 Supabase 網頁 → 選專案 → 左下角 **Project Settings**：

- 專案網址：**Data API** 頁的 Project URL（`https://xxxx.supabase.co`）
- 管理金鑰：**API Keys** 頁的 Secret key（`sb_secret_` 開頭）。舊專案也可以用 `service_role` 那一把。不要拿 publishable／anon 公開金鑰。

輸入專案網址（把引號裡換成你的網址）：

```bash
export SUPABASE_URL="https://xxxx.supabase.co"
```

輸入管理金鑰（貼上後按 Enter；畫面上不會顯示，這是正常的）：

```bash
printf "貼上管理金鑰後按 Enter："; read -rs SUPABASE_SERVICE_ROLE_KEY; export SUPABASE_SERVICE_ROLE_KEY; echo
```

金鑰只存在這個終端機視窗，關掉就沒了。

## 第 3 步：先檢查，不寫入

```bash
node scripts/legacy-import/run.js --check
```

成功的畫面：

```
讀取 案件追蹤表_0915-1013.xlsx…
檢查通過：15 筆
--check：只檢查，沒有寫入
```

出現「檢查沒過」時，照列出的列號與欄位修正追蹤表後再跑一次。

## 第 4 步：匯入

```bash
node scripts/legacy-import/run.js
```

第一次成功的畫面最後一行：

```
新增 15、略過 0
```

## 第 5 步（展示用）：再跑一次，證明不會重複

```bash
node scripts/legacy-import/run.js
```

畫面最後一行：

```
新增 0、略過 15
```

## 第 6 步：清掉金鑰

```bash
unset SUPABASE_SERVICE_ROLE_KEY
```

或直接關掉終端機視窗。

## 匯入後怎麼確認

W04 的「階段與異動紀錄」做好之前，在 Supabase 網頁 → **SQL Editor** 貼上執行：

```sql
select
  (select count(*) from public.cases where is_imported) as 既有案件,
  (select count(*) from public.audit_logs where action = 'import') as 系統匯入紀錄,
  (select count(*) from public.approvals where is_imported) as 匯入核准紀錄;
```

應該看到：既有案件 15、系統匯入紀錄 15、匯入核准紀錄 14（全部核准 5 筆各 2 筆、業務主管已核准 4 筆各 1 筆；未送核的不補）。

## 在自己電腦的本機 Supabase 試跑（可選）

先 `npx supabase start`，再用本機的網址與金鑰：

```bash
npx supabase status
```

把上面印出的 API URL（`http://127.0.0.1:54321`）與 Secret key 照第 2 步輸入，再跑第 3～5 步。本機資料庫要先有三家試用客戶與人員名單（例如用 W10 匯入試用客戶設定），不然會出現「不在試用客戶設定裡」。

匯入函式本身的測試：

```bash
npx supabase test db
```

## 出錯時

| 畫面上的訊息 | 原因與處理 |
|---|---|
| 還沒設定 SUPABASE_URL／SUPABASE_SERVICE_ROLE_KEY | 第 2 步沒做，或換了新的終端機視窗。重做第 2 步 |
| 資料庫回覆錯誤 401（管理金鑰不對，或貼成了公開金鑰） | 重新複製 Secret key，重做第 2 步的第二行 |
| 找不到檔案 | `_private/設定檔/` 裡沒有追蹤表；或在指令後面加上檔案的完整路徑 |
| 「…」不在試用客戶設定裡／不在人員名單裡 | 資料庫裡的試用客戶或人員名單和追蹤表對不上。先確認步驟 1 的名單已匯入 |
| function public.import_legacy_cases does not exist | 資料庫結構還沒部署這個 migration |

## 檔案

| 檔案 | 內容 |
|---|---|
| `legacy-book.js` | 把追蹤表每一列轉成案件、追問、報價、核准，並檢查格式（不連資料庫） |
| `run.js` | 這支指令稿：讀檔、檢查、呼叫資料庫函式 `import_legacy_cases`、印結果 |
| `*.test.js` | `node --test 'scripts/**/*.test.js'`；用真檔的測試在沒有 `_private/` 的電腦會自動跳過 |
