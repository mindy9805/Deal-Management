// W02 顯示規則的測試（步驟 2 里程碑 2-a、2-b）。執行：node --test
// 規則：INT-01～INT-06、INT-08、INT-11、TECH-03。只用虛構資料。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assignRequest, batchProgress, caseCounts, caseText, dateText, describe, fetchSummary, intervalText, isUnfinished, nextStep, replyRows, statusOf, tabOf, uploadSummary } from './view-core.js'

const row = (o) => ({ id: 'm1', file_name: 'a.txt', status: 'done', assign_status: 'auto', storage_path: 'x', kind: 'note', material_date: '2026-10-07', material_time: null, error: null, identity: { companies: ['範例食品'], contact: '陳客戶', email: null }, author: '某甲', ...o })

test('轉寄信的日期標明是客戶原信的日期（INT-01）', () => {
  assert.equal(dateText(row({ kind: 'email', material_date: '2026-10-01', material_time: '17:45:00', forwarded_by: { name: '業務甲' } })), '原信 10/1 17:45')
  assert.equal(dateText(row({ kind: 'recording', material_time: '14:00:00' })), '10/7 14:00')
  assert.equal(dateText(row()), '10/7')
  assert.equal(dateText(row({ material_date: null })), '—')
})

test('系統處理欄：認到誰、缺什麼、為什麼失敗', () => {
  assert.equal(describe(row()), '客戶：範例食品；窗口：陳客戶；沒有信箱')
  assert.equal(describe(row({ identity: { companies: [], contact: null, email: 'a@b.example.test' } })), '沒有提到公司；沒有提到窗口；a@b.example.test')
  assert.match(describe(row({ identity: { companies: [], contact: null, email: null, email_ambiguous: true } })), /兩個以上的信箱/)
  assert.equal(describe(row({ missing_original: true })), '同事寄來的信，找不到客戶原文')
  assert.equal(describe(row({ status: 'failed', error: { message: '格式不支援' } })), '格式不支援')
  assert.equal(describe(row({ status: 'parsed' })), '內容已讀取，等 AI 認人')
  assert.equal(describe(row({ status: 'pending' })), '等待處理')
  assert.match(describe(row({ status: 'pending', storage_path: null })), /再上傳一次/)
})

test('沒存到檔案的那一份不算「沒做完」，不會讓畫面一直轉', () => {
  assert.equal(isUnfinished(row({ status: 'pending' })), true)
  assert.equal(isUnfinished(row({ status: 'pending', storage_path: null })), false)
  assert.equal(isUnfinished(row({ status: 'failed' })), false)
})

test('進度只算最近一批', () => {
  const b = (batch_id, uploaded_at, status) => row({ batch_id, uploaded_at, status })
  assert.equal(batchProgress([]), null)
  assert.deepEqual(batchProgress([b('old', '2026-12-16T00:00:00Z', 'identified'), b('new', '2026-12-17T00:00:00Z', 'failed'), b('new', '2026-12-17T00:00:01Z', 'pending')]), { done: 1, total: 2, uploaded_at: '2026-12-17T00:00:01Z' })
})

test('上傳結果：新的、已上傳過、失敗分開講（INT-11）', () => {
  const list = [{ result: 'new' }, { result: 'retry' }, { result: 'duplicate', file_name: '原檔.txt', uploaded_at: '2026-10-13T16:30:00+00:00', name: '重複.txt' }, { result: 'failed', name: 'a.pdf', error: { message: '格式不支援' } }]
  assert.deepEqual(uploadSummary(list), { text: '收到 2 份；1 份已上傳過，沒有重複算；1 份處理失敗', details: ['重複.txt：已上傳過（原檔.txt，10/14 00:30）', 'a.pdf：格式不支援'] })
  assert.equal(uploadSummary([{ result: 'new' }]).text, '收到 1 份')
})

test('接下來做什麼：做完就停、沒做完就繼續、太忙就等、一直沒進度就停下來說明（TECH-03）', () => {
  assert.deepEqual(nextStep({ processed: 5, remaining: 0 }, 0), { done: true })
  assert.deepEqual(nextStep({ processed: 5, remaining: 3 }, 2), { wait: 0, idle: 0 })
  assert.deepEqual(nextStep({ processed: 0, remaining: 3, stop: 'locked', wait_seconds: 5 }, 0), { wait: 5, idle: 1 })
  assert.deepEqual(nextStep({ processed: 1, remaining: 3, stop: 'busy', wait_seconds: 20 }, 3), { wait: 20, idle: 4 }, '只重讀同一份不算有進度')
  assert.match(nextStep({ processed: 0, remaining: 3, stop: 'busy', wait_seconds: 20 }, 5).message, /額度/)
  assert.equal(nextStep({ processed: 1, remaining: 3, stop: 'config', message: 'AI 金鑰還沒設定' }, 0).message, 'AI 金鑰還沒設定，已經上傳的不會不見，設定好後按「繼續處理」')
  assert.equal(nextStep({ processed: 1, remaining: 0, stop: 'legacy', message: '既有案件還沒匯入' }, 0).message, '既有案件還沒匯入。已經上傳的不會不見，匯入後按「繼續處理」', '都讀完了也要說明為什麼沒有歸戶')
})

test('狀態與頁籤：已歸戶、待指定、已略過、處理失敗分開（INT-02、INT-04、INT-08）', () => {
  const pending = row({ status: 'identified', assign_status: 'pending' })
  assert.deepEqual([statusOf(row()).text, tabOf(row())], ['已歸戶', 'result'])
  assert.deepEqual([statusOf(pending).text, tabOf(pending)], ['待指定歸戶', 'assign'])
  assert.deepEqual([statusOf(row({ status: 'skipped' })).text, tabOf(row({ status: 'skipped' }))], ['已略過', 'skipped'])
  assert.deepEqual([statusOf(row({ status: 'failed' })).text, tabOf(row({ status: 'failed' }))], ['處理失敗', 'failed'])
  assert.deepEqual([statusOf(row({ status: 'parsed' })).text, tabOf(row({ status: 'parsed' }))], ['處理中', 'result'])
})

test('認完人、還沒歸戶的也算沒做完，打開頁面會接著做（TECH-03）', () => {
  assert.equal(isUnfinished(row({ status: 'identified', assign_status: null })), true)
  assert.equal(isUnfinished(row({ status: 'identified', assign_status: 'pending' })), false, '在等業務，不是沒做完')
  assert.equal(isUnfinished(row()), false)
})

test('略過的註明原因；重複的寫出和哪一份相同（INT-02、INT-03）', () => {
  const skipped = (o) => describe(row({ status: 'skipped', ...o }), [row({ id: 'm9', file_name: '先到的.eml' })])
  assert.match(skipped({ skip_reason: 'newsletter' }), /電子報/)
  assert.match(skipped({ skip_reason: 'duplicate', duplicate_of: 'm9' }), /先到的\.eml/)
  assert.match(skipped({ skip_reason: 'auto_reply', case_id: 'c1' }), /已記到案件備註/)
  assert.match(skipped({ skip_reason: 'auto_reply', case_id: null }), /沒有對得上的案件/)
  assert.match(skipped({ skip_reason: 'not_ours', assigned_by: { name: '業務甲' } }), /業務甲.*不是本公司/)
})

test('待指定的寫出為什麼沒有自動歸戶；業務指定的寫出是誰（INT-04、FLOW-01）', () => {
  assert.equal(describe(row({ status: 'identified', assign_status: 'pending', assign_reason: { message: '沒有提到公司名' } })), '沒有提到公司名')
  assert.match(describe(row({ assign_status: 'assigned', assigned_by: { name: '業務甲' } })), /業務甲 指定/)
})

test('歸到哪個案件：標明新案或既有；新案待指派（INT-05、FUP-02）', () => {
  const cases = [{ id: 'c1', case_no: 'T1-2610-001', customer_name: '範例食品', is_imported: false, owner_person_id: null }, { id: 'c2', case_no: 'T1-2609-001', customer_name: '既有公司', is_imported: true, owner_person_id: 'p1' }]
  assert.equal(caseText(row({ case_id: 'c1' }), cases), 'T1-2610-001 範例食品（新案）')
  assert.equal(caseText(row({ case_id: 'c2' }), cases), 'T1-2609-001 既有公司（既有）')
  assert.equal(caseText(row({ case_id: null }), cases), '—')
  assert.equal(caseCounts(cases), '目前有新案 1 件（待指派 1 件）、既有案件 1 件')
})

test('指定歸戶：沒選不能送；開新案要填公司和窗口（INT-04）', () => {
  assert.equal(assignRequest({ choice: null }).ok, false)
  assert.equal(assignRequest({ choice: 'other', other: '' }).ok, false)
  assert.equal(assignRequest({ choice: 'new', company: ' ', contact: '陳' }).ok, false)
  assert.deepEqual(assignRequest({ choice: 'case:c1' }), { ok: true, args: { p_choice: 'case', p_case_id: 'c1' } })
  assert.deepEqual(assignRequest({ choice: 'other', other: 'c2' }), { ok: true, args: { p_choice: 'case', p_case_id: 'c2' } })
  assert.deepEqual(assignRequest({ choice: 'new', company: ' 範例 ', contact: ' 陳測試 ' }), { ok: true, args: { p_choice: 'new', p_customer_name: '範例', p_contact_name: '陳測試' } })
  assert.deepEqual(assignRequest({ choice: 'not_ours' }), { ok: true, args: { p_choice: 'not_ours' } })
})

// EXT-01：回信素材與回信紀錄
const done = (o) => ({ ok: true, applied: 0, needs_confirm: 0, skipped: 0, failed: 0, waiting: 0, remaining: 0, ...o })

test('回信素材在處理結果寫客戶回信；需要業務看的寫在回信紀錄（EXT-01）', () => {
  const reply = row({ kind: 'email', batch: { source: 'reply' } })
  assert.equal(describe(reply), '客戶回信；需求單更新結果看「回信紀錄」')
  assert.equal(describe(row({ kind: 'email', batch: { source: 'upload' } })), '客戶：範例食品；窗口：陳客戶；沒有信箱')
})

test('回信不算上傳批次（EXT-01、INT-11）', () => {
  const upload = row({ id: 'u', batch_id: 'b1', uploaded_at: '2026-10-07T01:00:00Z', batch: { source: 'upload' } })
  const reply = row({ id: 'r', batch_id: 'b2', uploaded_at: '2026-10-14T01:00:00Z', batch: { source: 'reply' } })
  assert.equal(batchProgress([upload, reply]).total, 1)
  assert.equal(batchProgress([upload, reply]).uploaded_at, '2026-10-07T01:00:00Z')
  assert.equal(batchProgress([reply]), null)
})

test('收信間隔照設定值顯示（EXT-01）', () => {
  assert.equal(intervalText(60), '每小時')
  assert.equal(intervalText(15), '每 15 分鐘')
  assert.equal(intervalText(undefined), null)
})

test('收信結果用白話列出各有幾封（EXT-01）', () => {
  assert.deepEqual(fetchSummary(done()), { kind: 'info', text: '沒有新的回信' })
  assert.deepEqual(fetchSummary(done({ applied: 2 })), { kind: 'success', text: '2 封已回填需求單' })
  assert.deepEqual(fetchSummary(done({ applied: 1, needs_confirm: 1, skipped: 2, failed: 1 })), {
    kind: 'warning',
    text: '1 封已回填需求單；1 封要業務看一下；2 封略過（自動回覆或不是回信）；1 封讀不進來。詳情看「回信紀錄」',
  })
  assert.match(fetchSummary(done({ waiting: 1 })).text, /1 封已收下，需求單還沒更新，再按一次/)
  assert.match(fetchSummary(done({ remaining: 3 })).text, /還有 3 封，再按一次/)
  assert.equal(fetchSummary(done({ remaining: 3 })).kind, 'warning')
  assert.match(fetchSummary(done({ stop: 'busy', remaining: 1 })).text, /AI 太忙/)
  assert.match(fetchSummary(done({ stop: 'config', remaining: 1 })).text, /AI 還沒設定好/)
  assert.match(fetchSummary(done({ stop: 'time' })).text, /沒看完/)
})

test('回信紀錄：寄信時間用台北時間，結果與原因照收信紀錄（EXT-01、NFR-01）', () => {
  const mail = { id: 'i1', received_at: '2026-10-14T16:30:00Z', from_address: 'a@b.example.test', subject: 'Re: 範例', case_id: 'c1', status: 'applied', reason: null }
  const cases = [{ id: 'c1', case_no: 'T1-2610-001', customer_name: '範例公司', is_imported: false }]
  const [r] = replyRows([mail], cases)
  assert.deepEqual(r, { key: 'i1', sentAtText: '10/15 00:30', from: 'a@b.example.test', subject: 'Re: 範例', caseText: 'T1-2610-001 範例公司（新案）', status: { kind: 'success', text: '已回填' }, reason: null })
  const [other] = replyRows([{ ...mail, id: 'i2', received_at: null, from_address: null, subject: null, case_id: null, status: 'needs_confirm', reason: '寄件人不是案件窗口' }], cases)
  assert.equal(other.sentAtText, '—')
  assert.equal(other.from, '—')
  assert.equal(other.caseText, '—')
  assert.deepEqual(other.status, { kind: 'warning', text: '要業務看' })
  assert.equal(other.reason, '寄件人不是案件窗口')
  const texts = ['retry', 'saved', 'auto_reply', 'ignored', 'failed', 'new'].map((status) => replyRows([{ ...mail, status }], cases)[0].status.text)
  assert.deepEqual(texts, ['檢查中', '已收下，需求單待更新', '自動回覆', '沒有處理', '讀不進來', '處理中'])
})
