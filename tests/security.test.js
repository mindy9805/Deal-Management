// 步驟 1 安全檢查（里程碑 1-v；AC-12、INV-6、INV-7）。執行：node --test
// 每次跑測試都重新檢查整個 repo：金鑰、VITE_ 變數、不能進 git 的檔案、素材名稱、產業名稱判斷、打包後的網頁。
// 規則：TECH-03、CORE-01、PERM-02。訊息只寫檔名和種類，不印出找到的內容。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLIENT_TABLES } from './acceptance/rls-sweep.js'
import { readXlsx, toBook } from './helpers/read-xlsx.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const ROSTER = join(root, '_private', '設定檔', '試用客戶設定.xlsx')

// 會進 repo 的檔案：已經在 git 的，加上新的、沒被 .gitignore 排除的
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root })
  .toString('utf8').split('\0').filter((f) => f && existsSync(join(root, f)))
const read = (f) => readFileSync(join(root, f), 'utf8')
const isProgram = (f) => /^(src|supabase\/functions)\/.*\.(jsx?|ts)$/.test(f) && !f.endsWith('.test.js')

// 各種金鑰的樣子（TECH-03）。Supabase 公開金鑰 sb_publishable_ 可以放前端，但也不寫進 repo
const KEY_SHAPES = {
  'Supabase 管理金鑰': /sb_secret_[A-Za-z0-9_-]{10,}/,
  'Supabase 公開金鑰': /sb_publishable_[A-Za-z0-9_-]{10,}/,
  '登入憑證（JWT）': /eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/,
  'Supabase 個人權杖': /sbp_[a-f0-9]{30,}/,
  'Google API 金鑰': /AIza[0-9A-Za-z_-]{30,}/,
  'Google 用戶端密鑰': /GOCSPX-[0-9A-Za-z_-]{10,}/,
  'Google 更新權杖': /\b1\/\/0[0-9A-Za-z_-]{20,}/,
  'AI 服務金鑰': /\bsk-[A-Za-z0-9_-]{20,}/,
  'GitHub 權杖': /\b(ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/,
  '私鑰檔': /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
}
const keysIn = (text) => Object.entries(KEY_SHAPES).filter(([, re]) => re.test(text)).map(([name]) => name)

test('不能進 git 的檔案都沒有進去，.gitignore 也擋著（TECH-03；CLAUDE.md）', () => {
  const bad = files.filter((f) =>
    /^(_private|\.agentflow|dist|node_modules)\//.test(f) || /(^|\/)\.DS_Store$/.test(f)
    || (/(^|\/)\.env($|\.)/.test(f) && f !== '.env.example') || /\.(xlsx|eml)$/i.test(f))
  assert.deepEqual(bad, [])
  const ignored = read('.gitignore').split('\n').map((l) => l.trim())
  for (const line of ['_private/', '.env', '.env.*', '.agentflow/', 'node_modules/', 'dist/', '.DS_Store']) {
    assert.ok(ignored.includes(line), `.gitignore 少了 ${line}`)
  }
})

test('repo 裡沒有任何金鑰（TECH-03）', () => {
  const found = files.flatMap((f) => keysIn(read(f)).map((name) => `${f}：${name}`))
  assert.deepEqual(found, [])
  for (const line of read('.env.example').split('\n').filter((l) => l.includes('='))) {
    assert.match(line, /^[A-Z_]+=\s*$/, '.env.example 只寫名稱，不寫值')
  }
})

test('VITE_ 開頭的變數只有網址和公開金鑰兩個；前端沒有提到管理金鑰（TECH-03）', () => {
  const names = new Set(files.filter((f) => f !== 'tests/security.test.js').flatMap((f) => read(f).match(/VITE_[A-Z0-9_]+/g) ?? []))
  assert.deepEqual([...names].sort(), ['VITE_SUPABASE_ANON_KEY', 'VITE_SUPABASE_URL'])
  const front = files.filter((f) => f.startsWith('src/') && /service_role|SERVICE_ROLE|SECRET_KEY/.test(read(f)))
  assert.deepEqual(front, [], '前端的檔案提到管理金鑰')
})

test('程式不用產業名稱做判斷：產業欄只拿來顯示（CORE-01）', () => {
  // 拿 industry 去比較、當 switch 或查表的鍵，都算判斷
  const judge = /\bindustry\b\s*(===?|!==?)|(===?|!==?)\s*[\w.?]*\bindustry\b|switch\s*\([^)]*\bindustry\b|\[[\w.?]*\bindustry\b\]|\bindustry\b\??\.(includes|startsWith|match|endsWith)\(/
  assert.deepEqual(files.filter((f) => isProgram(f) && judge.test(read(f))), [])
})

test('列級權限自動檢查的清單，涵蓋每張有試用客戶欄的表（PERM-02、NFR-05）', () => {
  const sql = files.filter((f) => f.startsWith('supabase/migrations/')).map(read).join('\n')
  const tables = [...sql.matchAll(/create table (?:if not exists )?public\.(\w+) \(([\s\S]*?)\n\);/g)]
  assert.ok(tables.length >= 26, '從 migration 讀到的表太少，檢查方式可能壞了')
  const withClient = tables.filter(([, name, body]) => name === 'clients' || /^\s*client_code\s/m.test(body)).map(([, name]) => name)
  assert.deepEqual([...CLIENT_TABLES].sort(), withClient.sort(), '新增資料表後，要在 tests/acceptance/rls-sweep.js 的 CLIENT_TABLES 加上')
})

// 名單只在組員電腦上；沒有就跳過（例如 GitHub Actions）
const skip = existsSync(ROSTER) ? false : '沒有 _private/設定檔/（只在組員電腦）'

// 某一個分頁：欄名 → 那一欄的全部值
function columns(rows, names) {
  const head = rows.findIndex((r) => names.every((n) => r.values.includes(n)))
  assert.ok(head >= 0, `試用客戶設定找不到欄位：${names.join('、')}`)
  return names.map((n) => {
    const i = rows[head].values.indexOf(n)
    return rows.slice(head + 1).map((r) => String(r.values[i] ?? '').trim()).filter(Boolean)
  })
}

test('repo 裡沒有素材的公司名、人名、信箱、網域（TECH-03、PERM-02）', { skip }, () => {
  const book = toBook(readXlsx(ROSTER))
  const [people, emails] = columns(book.人員, ['姓名', '信箱'])
  const [companies, domains] = columns(book.客戶, ['公司名稱', '信箱網域'])
  assert.equal(people.length, 15)
  assert.equal(companies.length, 3)
  const words = { 人名: people, 信箱: emails, 公司名: companies, 網域: domains.map((d) => d.replace(/^@/, '')) }
  const found = files.flatMap((f) => {
    const text = `${f}\n${read(f)}`.toLowerCase()
    return Object.entries(words).filter(([, list]) => list.some((w) => text.includes(w.toLowerCase()))).map(([kind]) => `${f}：${kind}`)
  })
  assert.deepEqual(found, [])
})

test('程式裡沒有寫死三家的產業名稱（CORE-01）', { skip }, () => {
  const [industries] = columns(toBook(readXlsx(ROSTER)).客戶, ['產業'])
  assert.equal(industries.length, 3)
  assert.deepEqual(files.filter((f) => isProgram(f) && industries.some((w) => read(f).includes(w))), [])
})

test('打包後的網頁只有網址和公開金鑰，旁邊的其他金鑰不會被包進去（TECH-03）', () => {
  // 故意放假的管理金鑰在環境變數裡，再打包到暫存資料夾檢查
  const fakes = { SUPABASE_SERVICE_ROLE_KEY: 'fake-service-4471', GMAIL_CLIENT_SECRET: 'fake-gmail-4472', GEMINI_API_KEY: 'fake-ai-4473' }
  const url = 'https://check.example.test'
  const out = mkdtempSync(join(tmpdir(), 'dm-build-'))
  try {
    execFileSync(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], {
      cwd: root,
      env: { ...process.env, NODE_ENV: 'production', ...fakes, VITE_SUPABASE_URL: url, VITE_SUPABASE_ANON_KEY: 'public-key-4470' },
    })
    const built = readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
      .map((e) => readFileSync(join(e.parentPath, e.name), 'utf8')).join('\n')
    assert.ok(built.includes(url) && built.includes('public-key-4470'), '打包檔裡找不到網址和公開金鑰，檢查可能沒有真的打包')
    for (const [name, value] of Object.entries(fakes)) {
      assert.ok(!built.includes(value) && !built.includes(name), `打包檔裡出現 ${name}`)
    }
    assert.ok(!/service_role/.test(built), '打包檔裡出現 service_role')
    assert.deepEqual(keysIn(built), [])
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})
