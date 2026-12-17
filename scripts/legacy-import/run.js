// 既有案件匯入指令稿（e-2c'；STG-05、STG-03、INT-05、PERM-02、TECH-03）
// 由 Mindy 在自己電腦執行（組內決定 Q1 選 C）。用法見同資料夾的 README.md。
//
// 做的事：
//   1. 讀案件追蹤表（預設 _private/設定檔/案件追蹤表_0915-1013.xlsx；檔案不進 repo）
//   2. 從資料庫讀試用客戶與人員名單，用 legacy-book.js 逐列檢查；有格式錯誤就列出來，什麼都不寫（Q5）
//   3. 沒錯誤就呼叫資料庫函式 import_legacy_cases，一次寫完；已存在的案件編號略過（Q3）
//   4. 印出「新增 N、略過 N」
// --check：只做 1、2，不寫入。
//
// 管理金鑰只從環境變數 SUPABASE_SERVICE_ROLE_KEY 讀（Mindy 在終端機輸入），程式不印、不存（TECH-03）。
// 不加套件：讀 xlsx 用 tests/helpers/read-xlsx.js（Node 內建 zlib），連資料庫用 Node 內建的 fetch。
import { basename, dirname, join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { readXlsx, toBook } from '../../tests/helpers/read-xlsx.js'
import { parseLegacyBook } from './legacy-book.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DEFAULT_FILE = join(ROOT, '_private', '設定檔', '案件追蹤表_0915-1013.xlsx')

export function parseArgs(argv) {
  let file = DEFAULT_FILE
  let check = false
  for (const a of argv) {
    if (a === '--check') check = true
    else if (a.startsWith('--')) throw new Error(`看不懂的參數「${a}」；只有 --check（只檢查、不寫入）`)
    else file = resolve(a)
  }
  return { file, check }
}

export function readEnv(env) {
  const url = (env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
  const key = (env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim()
  if (!url) throw new Error('還沒設定 SUPABASE_URL（Supabase 專案網址），請照 README 第 2 步輸入')
  if (!key) throw new Error('還沒設定 SUPABASE_SERVICE_ROLE_KEY（管理金鑰），請照 README 第 2 步在終端機輸入')
  return { url, key }
}

// 新式金鑰（sb_secret_…）只放 apikey；舊式（JWT，eyJ 開頭）另外放 Authorization（和 config-import 一樣）
export function authHeaders(key) {
  return key.startsWith('eyJ') ? { apikey: key, Authorization: `Bearer ${key}` } : { apikey: key }
}

export const summaryLine = ({ inserted, skipped }) => `新增 ${inserted}、略過 ${skipped}`

export const formatIssues = (list) =>
  list.map((e) => `  ${e.sheet} ${e.row ? `第 ${e.row} 列` : ''}${e.field ? `［${e.field}］` : ''}${e.reason}`)

async function rest(env, path, { method = 'GET', body } = {}) {
  const res = await fetch(`${env.url}/rest/v1/${path}`, {
    method,
    headers: { ...authHeaders(env.key), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = { message: text }
  }
  if (!res.ok) {
    const msg = data?.message ?? res.statusText
    const hint = res.status === 401 || res.status === 403 ? '（管理金鑰不對，或貼成了公開金鑰）' : ''
    throw new Error(`資料庫回覆錯誤 ${res.status}${hint}：${msg}`)
  }
  return data
}

export async function main(argv, env) {
  const { file, check } = parseArgs(argv)
  const db = readEnv(env)
  if (!existsSync(file)) throw new Error(`找不到檔案：${file}`)

  console.log(`讀取 ${basename(file)}…`)
  const book = toBook(readXlsx(file))
  // 人員只取使用中的（停用的不能當負責業務）
  const clients = await rest(db, 'clients?select=code,name')
  const people = await rest(db, 'people?select=client_code,name,system_role&active=is.true')
  const r = parseLegacyBook(book, { fileName: basename(file), clients, people })

  if (r.warnings.length) {
    console.log(`警告 ${r.warnings.length} 筆（照常匯入）：`)
    formatIssues(r.warnings).forEach((l) => console.log(l))
  }
  if (!r.ok) {
    console.log(`檢查沒過，什麼都沒寫入。錯誤 ${r.errors.length} 筆：`)
    formatIssues(r.errors).forEach((l) => console.log(l))
    return 1
  }
  console.log(`檢查通過：${r.cases.length} 筆`)
  if (check) {
    console.log('--check：只檢查，沒有寫入')
    return 0
  }

  const result = await rest(db, 'rpc/import_legacy_cases', { method: 'POST', body: { p_cases: r.cases } })
  console.log(summaryLine(result))
  return 0
}

// 直接執行時才跑（測試只 import 上面的函式）
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`匯入失敗，什麼都沒寫入：${e.message}`)
      process.exit(1)
    },
  )
}
