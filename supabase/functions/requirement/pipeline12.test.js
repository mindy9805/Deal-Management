// 12 案走完整條 AI 流程（假的 AI，答案是人工標註）：步驟 2 的讀檔程式 → 擷取與檢查 → 規則 → 判定（AC-1、AC-5；設計 R-2）。
// 證明：人工標註的每一句在真的讀檔結果裡都找得到、通過檢查，整條流程的結果和預期相同。
// 真的 Gemini 抄得準不準，要在自己的終端機跑 _private/測試需求單/步驟3/run-ai.mjs（AC-6）。
// 沒有 _private/ 時整份跳過；這個檔案不放任何素材內容、公司名或人名。執行：node --test
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readXlsx, toBook } from '../../../tests/helpers/read-xlsx.js'
import { parseConfigBook } from '../config-import/config-book.js'
import { createAi } from '../_shared/ai/index.js'
import { parseEmail } from '../material-import/email.js'
import { parseText } from '../material-import/text.js'
import { buildCase, materialText } from './extract.js'

const root = fileURLToPath(new URL('../../../_private/', import.meta.url))
const annotation = join(root, '測試需求單/步驟3/cases.mjs')
const skip = !existsSync(annotation) || !existsSync(join(root, '設定檔')) || !existsSync(join(root, '素材')) ? '沒有 _private/ 的人工標註、設定檔或素材（只在組員電腦）' : false
const mod = skip ? null : await import(pathToFileURL(annotation).href)
const cases = skip ? [] : mod.default

// 我們公司的信箱網域（讀信用，分辨誰是同事）放在 _private 的人工標註檔，不放進 repo（TECH-03）
const OWN = skip ? {} : mod.OWN

function load(m) {
  const bytes = new Uint8Array(readFileSync(join(root, '素材', m.path)))
  const dir = m.path.split('/')[1]
  const r = m.file_name.endsWith('.eml') ? parseEmail(bytes, { ownDomain: OWN[dir] }) : parseText(bytes, { fileName: m.file_name, baseDate: '2026-10-14' })
  assert.ok(r.ok, `${m.file_name} 讀不進來：${JSON.stringify(r.error)}`)
  return { id: m.path, kind: r.kind, file_name: m.file_name, date: r.date, content: r.content }
}

for (const k of cases) {
  test(`${k.name}：讀檔 → 假的 AI 抄標註的句子 → 檢查 → 規則 → 判定，結果和預期相同`, { skip }, async () => {
    const book = parseConfigBook(toBook(readXlsx(join(root, '設定檔', k.config))))
    assert.deepEqual(book.errors, [])
    const materials = k.materials.map((m) => ({ ...load(m), annotated: m }))
    // 讀檔的日期要和人工標註的日期一樣（轉寄信用客戶原信日期）
    for (const m of materials) assert.equal(m.date, m.annotated.date, `${m.file_name} 的日期`)
    const answers = new Map(materials.map((m) => [materialText(m), m.annotated.candidates]))
    const cache = new Map()
    const key = (x) => JSON.stringify([x.client_code, x.task, x.model, x.input_sha256])
    const provider = { model: 'fake-annotation', ask: async ({ text }) => ({ candidates: answers.get(text).map((c) => ({ shares: null, same_as: null, choice: null, ...c })) }) }
    const ai = createAi({ cache: { get: async (x) => cache.get(key(x)) ?? null, put: async (x, o) => void cache.set(key(x), o) }, provider })
    const r = await buildCase({ ai, clientCode: 'T1', content: book.content, materials: materials.map(({ annotated: _a, ...m }) => m) })
    assert.equal(r.ok, true, JSON.stringify(r.failed))
    assert.deepEqual(r.rejected, [], '人工標註的句子被檢查丟掉了')
    assert.deepEqual(mod.diffs(k, r.requirement), [])
  })
}
