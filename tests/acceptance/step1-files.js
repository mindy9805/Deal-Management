// 步驟 1 驗收用的兩份改過的設定檔（設計 AC-10、AC-11；CALC-04、PERM-04）。
// 從 _private/設定檔/ 的原檔改一格做出來，原檔不動；檔名和原檔一樣，匯入時才會算同一份設定（CORE-01）。
// 直接執行 node tests/acceptance/step1-files.js：把正式網站驗收要用的檔案寫到 _private/驗收_步驟1/（不進 git，TECH-03）。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLIENT_TABLES, sweep } from './rls-sweep.js'
import { editCell } from '../helpers/edit-xlsx.js'
import { readXlsx, toBook } from '../helpers/read-xlsx.js'

export const CONFIG_DIR = fileURLToPath(new URL('../../_private/設定檔/', import.meta.url))
export const TARGET = '產業設定_活動製作.xlsx'
const book = () => toBook(readXlsx(join(CONFIG_DIR, TARGET)))

// 欄名 → 那一列的格子編號（例如 C16）和現在的值；欄位照標題列找，不寫死
function cell(rows, row, name) {
  const i = rows.find((r) => r.values.includes(name)).values.indexOf(name)
  return { ref: `${String.fromCharCode(65 + i)}${row.row}`, value: String(row.values[i]) }
}

// 第 1 條：第一個計價項目的公式改用 §4 沒有的 max(
export function badFormulaFile() {
  const rows = book().計價項目
  const row = rows.find((r) => r.row > 1)
  const { ref, value } = cell(rows, row, '金額公式（四捨五入到元）')
  return { row: row.row, bytes: editCell(join(CONFIG_DIR, TARGET), '計價項目', ref, `max(${value}, 0)`) }
}

// 第 2 條：outdoor_uplift 0.1 → 0.12（設計 AC-11 的例子）
export function changedParamFile() {
  const rows = book().試算參數
  const { ref, value } = cell(rows, rows.find((r) => r.values[0] === 'outdoor_uplift'), '數值')
  return { code: 'outdoor_uplift', from: value, to: '0.12', bytes: editCell(join(CONFIG_DIR, TARGET), '試算參數', ref, '0.12') }
}

// 貼到瀏覽器主控台的列級權限檢查（AC-3、AC-4）：用目前分頁的登入狀態，金鑰從網頁本身的公開設定讀，不寫在檔案裡。
// 只印筆數，不印姓名、信箱、登入權杖。
export function consoleScript() {
  return `(async () => {
  const sweep = ${sweep.toString()}
  const tables = ${JSON.stringify(CLIENT_TABLES)}
  const saved = Object.keys(localStorage).find((k) => /^sb-.*-auth-token$/.test(k))
  if (!saved) return console.log('【沒有檢查】這個分頁沒有登入，請先用展示帳號登入')
  const token = JSON.parse(localStorage.getItem(saved)).access_token
  const js = await (await fetch(document.querySelector('script[type=module][src]').src)).text()
  const url = js.match(/https:\\/\\/[a-z0-9]+\\.supabase\\.co|http:\\/\\/127\\.0\\.0\\.1:\\d+/)[0]
  const key = js.match(/sb_publishable_[A-Za-z0-9_-]+/)[0]
  console.log('檢查中，大約 1 分鐘，請不要關掉分頁…')
  const r = await sweep({ url, key, token, tables })
  const filled = Object.entries(r.ownRows).filter(([, rows]) => Object.values(rows).every((n) => n > 0) && Object.keys(rows).length === r.companies)
  console.log([
    r.problems.length ? '【有問題】' + r.problems.length + ' 項' : '【通過】沒有看到任何別家的資料',
    '身分 ' + r.identities + ' 個、公司 ' + r.companies + ' 家、資料表 ' + r.tables + ' 張、查詢 ' + r.queries + ' 次',
    '三家都有資料的表 ' + filled.length + ' 張：' + filled.map(([t]) => t).join('、'),
    ...r.problems,
  ].join('\\n'))
})().catch((e) => console.log('【檢查中斷】' + e.message))
`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = fileURLToPath(new URL('../../_private/驗收_步驟1/', import.meta.url))
  for (const [folder, name, content] of [
    ['1_公式寫錯', TARGET, badFormulaFile().bytes],
    ['2_改一個試算參數', TARGET, changedParamFile().bytes],
    ['.', '3_列級權限自動檢查.txt', consoleScript()],
  ]) {
    mkdirSync(join(out, folder), { recursive: true })
    writeFileSync(join(out, folder, name), content)
    console.log(`已寫入 _private/驗收_步驟1/${folder === '.' ? '' : `${folder}/`}${name}`)
  }
}
