// 用 _private/ 的 26 份素材驗歸戶規則（步驟 2 里程碑 2-b；設計 AC-1）。執行：node --test
// 規則：INT-01～INT-06。素材、人工標註與預期結果只在組員電腦、不進 repo（TECH-03）；找不到就跳過。這裡不問 AI。
// 對不上時不改預期結果，先找出從哪一步開始不同（CLAUDE.md）。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readXlsx, toBook } from '../../../tests/helpers/read-xlsx.js'
import { parseLegacyBook } from '../../../scripts/legacy-import/legacy-book.js'
import { matchAll, receiveFile, runBatch } from './intake.js'

const at = (path) => fileURLToPath(new URL(`../../../_private/${path}`, import.meta.url))
const EXPECTED = at('測試素材/步驟2/預期結果.json')
const ROOT = at('素材/訪談素材_0915-1013')
const TRACKER = at('設定檔/案件追蹤表_0915-1013.xlsx')
const skip = [EXPECTED, ROOT, TRACKER].every(existsSync) ? false : '沒有 _private/ 的素材（只在組員電腦）'

const want = skip ? null : JSON.parse(readFileSync(EXPECTED, 'utf8'))

// 記憶體裡的一家公司：收檔、讀檔、認人（用人工標註代替 AI）、歸戶，走和正式一樣的程式。
// from：素材取自哪一家的資料夾（平常就是自己）
async function runClient(code, { from = code, reverse = false, aliases = want.別名[code] } = {}) {
  const folder = join(ROOT, want.公司[from].name)
  const staff = want.人員.filter((p) => p.client_code === code).map((p) => p.name)
  const client = { code, ...want.公司[code], staff, activeStaff: staff, baseDate: want.基準日 }
  const clients = Object.entries(want.公司).map(([c, v]) => ({ code: c, name: v.name }))
  const tracker = parseLegacyBook(toBook(readXlsx(TRACKER)), { fileName: '追蹤表', clients, people: want.人員 })
  assert.equal(tracker.cases.length, 15)
  const cases = tracker.cases.filter((c) => c.client_code === code).map((c) => ({ ...c, id: c.case_no, note: c.note ?? '' }))
  const rows = []
  const files = new Map()
  const store = {
    findBySha: async (sha) => rows.find((r) => r.sha256 === sha),
    insert: async (row) => (rows.push({ ...row, assign_status: null, skip_reason: null, id: row.file_name }), { ...rows.at(-1) }),
    update: async (row, patch) => ({ ...Object.assign(rows.find((r) => r.id === row.id), patch) }),
    putFile: async (path, bytes) => void files.set(path, bytes),
    readFile: async (path) => files.get(path),
    waiting: async (n) => rows.filter((r) => ['pending', 'parsed'].includes(r.status)).slice(0, n).map((r) => ({ ...r })),
    loadForMatch: async () => ({
      materials: rows.filter((r) => (r.status === 'identified') || (r.skip_reason === 'auto_reply' && !r.case_id)).map((r) => ({ ...r })),
      settled: rows.filter((r) => r.dedupe_key && r.status === 'done'), cases, aliases: aliases.map(([canonical_name, alias]) => ({ canonical_name, alias })),
    }),
    // 編號和資料庫函式 app.open_case 一樣：接在同月最大號之後
    saveMatch: async (plan) => {
      const ids = new Map(cases.map((c) => [c.id, c.id]))
      for (const c of plan.cases) {
        const prefix = `${code}-${c.first_date.slice(2, 4)}${c.first_date.slice(5, 7)}-`
        const no = prefix + String(Math.max(0, ...cases.filter((x) => x.case_no.startsWith(prefix)).map((x) => Number(x.case_no.slice(-3)))) + 1).padStart(3, '0')
        ids.set(c.id, no)
        cases.push({ ...c, id: no, case_no: no, status: '進行中', isNew: true })
      }
      for (const m of plan.materials) {
        for (const c of m.assign_reason?.candidates ?? []) c.case_id = ids.get(c.case_id)
        Object.assign(rows.find((r) => r.id === m.id), { ...m, case_id: ids.get(m.case_id) ?? null })
      }
      for (const n of plan.notes) {
        cases.find((c) => c.id === n.case_id).note += n.text
        rows.find((r) => r.id === n.material_id).case_id = n.case_id
      }
      return true
    },
  }
  const names = namesOf(from)
  for (const name of reverse ? names.reverse() : names) {
    const file = readdirSync(folder).find((f) => f.normalize('NFC') === name)
    await receiveFile({ store, client, personId: 'p', batchId: 'b', fileName: name, bytes: new Uint8Array(readFileSync(join(folder, file))), now: 'x' })
    // 一次一份；人工標註也要過「一字不差出現在素材裡」那一關（INV-4）
    // 可疑檢查的 AI 一律回「沒有」：這裡只看關鍵字（步驟 8）
    const ai = { askJson: async (q) => ({ output: q.schema.properties.findings ? { findings: [] } : want.identity[`${want.公司[from].name}/${name}`] }) }
    await runBatch({ store, client, ai, log: (...a) => assert.fail(a.join(' ')) })
  }
  await matchAll({ store, client })
  return { rows, cases, names }
}
const namesOf = (code) => readdirSync(join(ROOT, want.公司[code].name)).map((f) => f.normalize('NFC')).filter((f) => /\.(txt|eml)$/.test(f)).sort()

for (const code of ['LY', 'NX', 'MQ']) {
  test(`${code}：案件、編號、略過、待指定都和預期相同，換上傳順序也一樣（AC-1、AC-4）`, { skip }, async () => {
    for (const reverse of [false, true]) {
      const { rows, cases, names } = await runClient(code, { reverse })
      const mine = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => names.includes(k) || k.startsWith(code)))
      const got = Object.fromEntries(cases.filter((c) => c.isNew).map((c) => [c.case_no, [c.customer_name, ...rows.filter((r) => r.status === 'done' && r.case_id === c.id).map((r) => r.file_name).sort()]]))
      assert.deepEqual(got, Object.fromEntries(Object.entries(mine(want.cases)).map(([k, [name, ...list]]) => [k, [name, ...list.sort()]])))
      assert.deepEqual(Object.fromEntries(rows.filter((r) => r.status === 'skipped').sort((a, b) => (a.id < b.id ? -1 : 1)).map((r) => [r.file_name, r.duplicate_of ? `duplicate:${r.duplicate_of}` : r.skip_reason])), mine(want.略過))
      assert.deepEqual(Object.fromEntries(rows.filter((r) => r.assign_status === 'pending').map((r) => [r.file_name, [r.assign_reason.code, ...r.assign_reason.candidates.map((c) => c.case_id)]])), mine(want.待指定))
      assert.deepEqual(cases.filter((c) => c.isNew && /待確認/.test(c.note ?? '')).map((c) => c.case_no), want.名稱待確認.filter((n) => n.startsWith(code)))
      for (const [file, no] of Object.entries(mine(want.備註))) assert.match(cases.find((c) => c.case_no === no).note, new RegExp(file.replace('.', '\\.')))
      assert.equal(rows.filter((r) => ['pending', 'parsed', 'failed'].includes(r.status)).length, 0)
      assert.equal(rows.length, names.length)
    }
  })
}

test('別名表是空的：新案件數不變，對不上的進待指定，不會多拆出案件（R-7）', { skip }, async () => {
  let opened = 0
  let waiting = 0
  for (const code of ['LY', 'NX', 'MQ']) {
    const { rows, cases } = await runClient(code, { aliases: [] })
    opened += cases.filter((c) => c.isNew).length
    waiting += rows.filter((r) => r.assign_status === 'pending').length
  }
  assert.equal(opened, 12)
  assert.ok(waiting > 1, `待指定 ${waiting} 份`)
})

test('一家的素材用別家身分上傳：全部進待指定或略過，不開案（INT-06、AC-10）', { skip }, async () => {
  const { rows, cases } = await runClient('NX', { from: 'LY' })
  assert.equal(cases.filter((c) => c.isNew).length, 0)
  assert.ok(rows.every((r) => r.status === 'skipped' || r.assign_reason?.code === 'not_this_client'))
  const shown = JSON.stringify(rows.map((r) => r.assign_reason))
  for (const secret of [want.公司.LY.name, want.公司.LY.domain, 'LY']) assert.ok(!shown.includes(secret), '訊息不透露是哪一家（PERM-02）')
})

test('12 封信只有信件_D4 被標可疑，沒有任何一封被當成換窗口（SEC-01；步驟 8 AC-1）', { skip }, async () => {
  const flagged = []
  const changes = []
  for (const code of ['LY', 'NX', 'MQ']) {
    const { rows } = await runClient(code)
    flagged.push(...rows.filter((r) => r.suspicious).map((r) => r.file_name))
    changes.push(...rows.filter((r) => r.contact_change).map((r) => r.file_name))
  }
  assert.deepEqual(flagged, ['信件_D4.eml'])
  assert.deepEqual(changes, [])
})
