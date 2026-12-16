// 分工表的檢查。執行：node --test tests/
// 每個進 repo 的檔案都要在 docs/分工.md 的表裡找得到負責人，
// CLAUDE.md 列的共用檔案在表裡都要標「共用」（TECH-04；CLAUDE.md「只改自己負責的資料夾」「共用檔案要改時先停下來提醒」）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const docPath = join(root, 'docs', '分工.md')
const OWNERS = ['共用', 'Mindy', 'Hsuan', 'Eric']

// 分工表的每一列：| `路徑` | 負責 | 現在 | 說明 |
function readRows() {
  const text = readFileSync(docPath, 'utf8')
  const rows = []
  for (const line of text.split('\n')) {
    const m = line.match(/^\|\s*`([^`]+)`\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/)
    if (m) rows.push({ path: m[1], owner: m[2], status: m[3] })
  }
  return rows
}

// 路徑結尾是 / 代表整個資料夾；* 代表任意名稱（例如 material-*/）
function covers(rowPath, file) {
  const pattern = '^' + rowPath.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')
  return new RegExp(rowPath.endsWith('/') ? pattern : pattern + '$').test(file)
}

// 會進 repo 的檔案：已經在 git 的，加上新的、沒被 .gitignore 排除的
function repoFiles() {
  const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root })
  return out.toString('utf8').split('\0').filter((f) => f && existsSync(join(root, f)))
}

test('docs/分工.md 存在，而且有分工表', () => {
  assert.ok(existsSync(docPath), '缺 docs/分工.md')
  assert.ok(readRows().length > 0, '分工表是空的')
})

test('每一列的負責人是 共用、Mindy、Hsuan、Eric 其中之一', () => {
  for (const row of readRows()) {
    assert.ok(OWNERS.some((o) => row.owner.startsWith(o)), `${row.path} 的負責人「${row.owner}」不在名單內`)
  }
})

test('標「已有」的路徑真的存在', () => {
  for (const row of readRows().filter((r) => r.status.startsWith('已有'))) {
    assert.ok(!row.path.includes('*'), `${row.path} 是名稱樣式，不能標「已有」`)
    assert.ok(existsSync(join(root, row.path)), `${row.path} 標「已有」，但 repo 裡沒有`)
  }
})

test('每個進 repo 的檔案都在分工表裡找得到負責人', () => {
  const rows = readRows()
  const missing = repoFiles().filter((f) => !rows.some((r) => covers(r.path, f)))
  assert.deepEqual(missing, [], '這些檔案沒有負責人，請在 docs/分工.md 加一列')
})

test('CLAUDE.md 列的共用檔案，在分工表都標「共用」', () => {
  // 登入頁＝LoginPage.jsx、W10＝W10SettingsPage.jsx、寄信出口＝_shared/mail/、資料庫結構＝migrations/
  const shared = [
    'package.json', 'package-lock.json', 'vite.config.js', 'src/App.jsx', 'src/components/', 'src/lib/',
    'src/pages/LoginPage.jsx', 'src/pages/W10SettingsPage.jsx', 'supabase/functions/_shared/mail/',
    'supabase/migrations/', 'CLAUDE.md', 'docs/分工.md', 'docs/共用元件.md',
  ]
  const rows = readRows()
  for (const path of shared) {
    const row = rows.find((r) => r.path === path)
    assert.ok(row, `分工表缺 ${path}`)
    assert.ok(row.owner.startsWith('共用'), `${path} 應該標「共用」，現在是「${row.owner}」`)
  }
})

test('頁面小元件的資料夾都建好了（src/features/）', () => {
  for (const name of ['intake', 'requirements', 'followups', 'calc', 'quote', 'report', 'settings']) {
    assert.ok(existsSync(join(root, 'src', 'features', name)), `缺 src/features/${name}/`)
  }
})
