// 回信對回案件與能不能回填（步驟 9 R-1、R-4、R-5、R-9；INT-03、INT-10、SEC-03、DEMO-01）。執行：node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify, findCase, hasCaseNo, replyDate, taipei } from './match.js'

const cases = [{ id: 'c1', case_no: 'T1-2610-001', status: '待補資料', contact_email: 'Window@Example.com' }, { id: 'c2', case_no: 'T1-2610-002', status: '進行中', contact_email: null }]
const index = { threads: new Map([['t1', 'c1']]), otherThreads: new Set(['quote-thread']) }
const find = (threadId, subject) => findCase({ threadId, subject }, { ...index, cases })?.id ?? null

test('郵件串優先，對不上才看主旨的完整案件編號加追問固定字句', () => {
  assert.equal(find('t1', '隨便改的主旨'), 'c1')
  assert.equal(find('t1', 'Re: T1-2610-002 想再跟您確認幾件事'), 'c1')
  assert.equal(find('new', 'Re: T1-2610-002 想再跟您確認幾件事'), 'c2')
  assert.equal(find('new', '回覆: T1-2610-001 再請協助確認待補資料'), 'c1')
})

test('只有案件編號、編號只是一部分、或在報價信郵件串：不當回信', () => {
  assert.equal(find('new', 'T1-2610-002 的其他事情'), null)
  assert.equal(find('new', 'T1-2610-0021 想再跟您確認幾件事'), null)
  assert.equal(find('quote-thread', 'T1-2610-002 想再跟您確認幾件事'), null)
  assert.equal(hasCaseNo('(T1-2610-001)', 'T1-2610-001'), true)
  assert.equal(hasCaseNo('XT1-2610-001', 'T1-2610-001'), false)
})

const ok = { caseRow: cases[0], sender: 'window@example.com', body: '預算 120 萬', noise: null, testMailbox: 'box@test.example' }

test('窗口信箱或測試信箱才回填；別人寄的交給業務看（SEC-03、DEMO-01）', () => {
  assert.equal(classify(ok).status, 'saved')
  assert.equal(classify({ ...ok, sender: 'box@test.example' }).status, 'saved')
  assert.equal(classify({ ...ok, sender: 'someone@else.example' }).status, 'needs_confirm')
  assert.equal(classify({ ...ok, sender: null }).status, 'needs_confirm')
})

test('自動回覆、退信、電子報、已結案、空內容', () => {
  assert.equal(classify({ ...ok, noise: 'auto_reply' }).status, 'auto_reply')
  assert.equal(classify({ ...ok, sender: 'mailer-daemon@googlemail.com' }).status, 'ignored')
  assert.equal(classify({ ...ok, noise: 'newsletter' }).status, 'ignored')
  assert.equal(classify({ ...ok, caseRow: { ...cases[0], status: '已成交' } }).status, 'ignored')
  assert.equal(classify({ ...ok, body: '' }).status, 'needs_confirm')
})

test('回信日期：實際收信日，不早於寄出日、不晚於基準日（R-9、CORE-05）', () => {
  assert.equal(replyDate('2026-12-21', '2026-10-14', '2026-10-14'), '2026-10-14')
  assert.equal(replyDate('2026-10-16', '2026-10-14', '2026-10-20'), '2026-10-16')
  assert.equal(replyDate('2026-10-13', '2026-10-14', '2026-10-20'), '2026-10-14')
  assert.equal(replyDate('2026-12-21', '2026-10-14', '2026-10-13'), '2026-10-13') // 基準日被改早：交給資料庫擋
  assert.deepEqual(taipei(Date.parse('2026-12-20T17:30:00Z')), { date: '2026-12-21', time: '01:30' })
})

test('主旨同時帶兩個案件編號：不猜是哪一案（INT-10）', () => {
  const cases = [{ id: 'a', case_no: 'T1-2610-001' }, { id: 'b', case_no: 'T1-2610-002' }]
  assert.equal(findCase({ threadId: 'x', subject: 'T1-2610-001 T1-2610-002 想再跟您確認幾件事' }, { threads: new Map(), otherThreads: new Set(), cases }), null)
})

test('結案案件的自動回覆不寫備註（STG-02）', () => {
  assert.equal(classify({ caseRow: { status: '已成交', contact_email: 'a@b.example' }, sender: 'a@b.example', body: 'x', noise: 'auto_reply', testMailbox: null }).status, 'ignored')
})
