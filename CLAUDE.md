# 千早數位｜業務案件管理系統：給 AI 的專案規則

這份檔案每次開對話都會自動讀取。Mindy、Hsuan、Eric 共用，修改前先在群組說。（v4 五人版，2026-12-15：前端改用 React＋Vite）

## 你在幫誰

- 進 repo 的開發者是 Mindy、Hsuan（主線）與 Eric（協助），都沒有工程背景。一律用繁體中文、白話說明。
- Carolyn 不進 repo：她在 Claude 對話裡照負責人的提示詞產出檔案（React 的 .jsx 檔），交給負責人放進負責人自己的分支；Iris 負責測試與展示，不寫程式。
- 每一步告訴我們要到哪裡、點什麼、看到什麼畫面算成功。
- 需要我們決定的事，用選項問，並標出建議選項。
- 金鑰、密碼、授權碼由我們自己輸入；不要請我們把金鑰貼進對話。需要輸入金鑰的指令，給我們指令，讓我們自己在終端機執行。

## 文件依據

- 規格：`_private/PRD.md`（PRD v6.0，2026-12-15 定版）。開發順序、分工與驗收：`_private/開發順序_五人分工版.md`（v2，依 PRD v6.0 寫成，和 PRD 一致）。`_private/開發順序.md` 是舊的兩人版（依 PRD v4.0、前端還是純 HTML），不要照它做。
- PRD 與題目、試算說明、訪談逐字稿衝突時，以後三者為準，並指出衝突的規則編號。
- 設定檔與範本：`_private/設定檔/`。題目、逐字稿與訪談素材：`_private/素材/`（信件 .eml 內文可能是 base64，先解碼再讀）。
- `_private/` 只在我們的電腦上，不進 git。找不到需要的檔案時，停下來告訴我們缺哪一個，不要自己編內容。
- 找不到文件依據時直接說，不要自己補規則。

## 前端：React＋Vite（PRD v6.0 TECH-02～TECH-04）

- 前端用 React（JavaScript，不用 TypeScript），Vite 開發與打包，打包後由 GitHub Actions 發布到 GitHub Pages。本機用 `npm run dev` 預覽，`npm run build` 確認能打包。
- GitHub Pages 的三個設定（TECH-03），不能改掉：
  1. 前端路由用 hash 網址（例如 `…/#/cases`），否則直接開子頁或重新整理會 404。
  2. `vite.config.js` 的 `base` 是 `'/Deal-Management/'`。
  3. 只有 `VITE_SUPABASE_URL`、`VITE_SUPABASE_ANON_KEY` 可以用 `VITE_` 開頭（`VITE_` 變數會打包進前端，任何人都看得到）。其他金鑰一律不加這個前綴、不放前端。本機的值放 `.env.local`（不進 repo），部署用的值放 GitHub Actions 變數。
- 前端只顯示後端算好的結果，不自己算金額（CORE-03）。
- 畫面照 `_private/mockup/`（依 wireframe v6 做的 mockup，純 HTML、CSS、原生 JavaScript）做成 React 元件；mockup 是範本，不直接複製進 repo。視覺照 `_private/design-system/`，畫面規格在 `_private/wireframe-v6/`。
- 頁首、表格、按鈕、標籤、頁籤、對話框一律用 `src/components/` 的共用元件（用法見 `docs/共用元件.md`），不另做一套。每個畫面一個頁面檔（`src/pages/`），各人只改自己的頁面檔。
- 資料欄位名照 `_private/mockup/docs/data-fields.md`；和 PRD 不同時以 PRD 為準。
- `_private/mockup/data/mock.js` 和 `_private/mockup/docs/` 有素材裡的公司名、人名、信箱，不能複製進 repo。

## 五條不能違反的原則

1. 數字只由程式算：金額、毛利率、工作天、到期日、週報件數都不交給 AI 估或改（CORE-03）。外部 AI 只回文字與結構。
2. 換產業只換設定檔：程式裡不能用產業名稱做判斷，欄位與公式一律讀設定檔（CORE-01）。
3. 測試信箱模式永遠開著：所有信只經過唯一的寄信出口，收件人改成設定資料表裡的測試信箱（DEMO-01、NFR-04）。
4. 三家資料分開：任何畫面、信件、報價單、週報只含該家、該案的資料；資料隔離靠資料庫的列級權限（PERM-02、NFR-05）。
5. 同一份資料、同一個基準日，每次結果完全一樣；基準日可設定，教學情境固定 2026-10-14（NFR-01、CORE-05）。

## 寫程式的規矩

- 程式註解寫 PRD 規則編號（例如 `// APV-02`）。規則編號不改名、不重新編號（TECH-04）。
- PRD 寫明要做成設定值的東西（核准門檻、週報產出日、追問信寄出方式、測試信箱等），放設定資料表，不寫死（PRD 0.2）。
- 先寫測試再寫程式。算例 A、B 與第 22 章驗收案例要做成測試；測試沒過不算完成。
- 不能為了讓測試通過去改預期數字、刪測試、或關掉權限檢查。數字對不上就停下來，列出每個中間值，找出從哪一步開始不同。
- 金鑰不寫進程式碼：外部 AI 金鑰、Gmail 授權、Supabase 管理金鑰只放 Supabase 密鑰設定與 GitHub Actions 密鑰；前端只放 Supabase 網址與公開金鑰（TECH-03）。
- repo 是公開的：`_private/`、`.env`、`.env.local`、`.agentflow/`、`dist/`、素材與客戶資料不能進 git（TECH-03）。repo 根目錄的 `.gitignore` 至少要有 `_private/`、`.env`、`.env.*`、`.agentflow/`、`node_modules/`、`dist/`、`.DS_Store`。commit 前看一下要提交的檔案清單，有這些就停下來告訴我們。
- 不要自己新增套件。需要的話先告訴我們套件名稱與用途，由我們在 `shared/` 分支安裝。

## 多人協作與部署（組內決定，2026-12-15）

- repo 在 Mindy 的帳號（mindy9805/Deal-Management）。部署負責人是 Mindy：只有她合併 Pull Request、部署共用的後端函式、資料庫結構與 GitHub Pages。
- GitHub Actions：Mindy 在步驟 0 建「Vite 打包＋發布到 GitHub Pages」；Eric 在 `eric/ci` 分支於發布前加自動測試、加 Supabase 部署（TECH-04）。部署用的密鑰與變數由 Mindy 在 GitHub 網頁輸入。
- 不在 `main` 上直接改。每個工作開分支：`mindy/`、`hsuan/`、`eric/` 開頭加步驟與主題（例 `mindy/step2-intake`、`eric/ui-components`）；共用的用 `shared/主題`。
- 共用檔案要改時先停下來提醒我們：`package.json`、`package-lock.json`、`vite.config.js`、路由表、`src/components/`、`src/lib/`、登入與頁首、W10、寄信出口、資料庫結構（migration）、`CLAUDE.md`、`docs/分工.md`、`docs/共用元件.md`。
- 只改自己負責的資料夾（見 `docs/分工.md`）。
- 放進 Carolyn 交回的檔案時，先檢查有沒有寫死的數字、素材裡的公司名、人名、信箱、有沒有只用共用元件、有沒有偷加套件，再接上真的資料並跑 `npm run build`；PR 說明列出哪些檔案來自 Carolyn。
- 資料庫結構只用新的 migration 檔變更，不改已經合併的 migration。
- 除非我們明確說「推到 main」「合併」或「部署」，否則不要推到 `main`、不要合併 Pull Request、不要部署共用的後端函式或資料庫結構。
- commit 訊息用中文寫做了什麼，附規則編號。
