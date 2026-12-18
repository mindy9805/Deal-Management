// PRD 18.5、RPT-03、PERM-03、SEC-01：W01 畫面怎麼分組、排序。案件與人名都是虛構的。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CATEGORIES, fitsRole, quoteItems, todoView } from './todo-view.js'

const item = (case_no, kind, fields = {}) => ({ id: `${case_no}:${kind}`, case_no, kind, owner_id: 'p1', owner: '甲業務', ...fields })
const unowned = { owner_id: null, owner: null }
const data = (fields) => ({ items: [], quote_items: [], unassigned: [], ...fields })
const view = (fields, role = 'sales', scope = 'mine') => todoView({ data: data(fields), role, personId: 'p1', scope })
const ids = (items) => items.map((row) => row.id)

test('RPT-03：類別照急迫程度排：違規、追問逾期、今天到期、已過期、快到期、已回覆、補件', () => {
  assert.deepEqual(Object.keys(CATEGORIES).slice(0, 7), ['violation', 'overdue', 'due_today', 'quote_expired', 'quote_due', 'reply_pending', 'phone'])
})

test('RPT-03：段內先照類別，再照到期日、案件編號；步驟 7 的報價一起排', () => {
  const { groups } = view({
    items: [
      item('T-4', 'reply_pending'),
      item('T-3', 'overdue', { due_date: '2026-10-13' }),
      item('T-2', 'overdue', { due_date: '2026-10-13' }),
      item('T-1', 'overdue', { due_date: '2026-10-12' }),
    ],
    quote_items: [item('T-5', 'quote_due', { due_date: '2026-10-15' })],
  })
  assert.deepEqual(ids(groups[0].items), ['T-1:overdue', 'T-2:overdue', 'T-3:overdue', 'T-5:quote_due', 'T-4:reply_pending'])
})

test('PERM-03：業務預設只看自己，切到全公司依負責業務分段，沒指派的另列待指派', () => {
  const items = [item('T-1', 'overdue'), item('T-2', 'overdue', { owner_id: 'p2', owner: '乙業務' }), item('T-3', 'requirement', unowned)]
  const mine = view({ items })
  assert.deepEqual(mine.groups.map((group) => [group.key, group.name, ids(group.items)]), [['p1', null, ['T-1:overdue']]])
  assert.deepEqual(view({ items }, 'sales', 'all').groups.map((group) => group.name).sort(), ['甲業務', '乙業務', '待指派'].sort())
})

test('RPT-03：主管的未指派案件只列在待指派區，不再重複列在業務分段', () => {
  const result = view({ items: [item('T-1', 'overdue'), item('T-3', 'requirement', unowned)], unassigned: [{ id: 'c3', case_no: 'T-3' }] }, 'manager')
  assert.deepEqual(result.groups.flatMap((group) => ids(group.items)), ['T-1:overdue'])
  assert.deepEqual(result.unassigned.map((row) => row.case_no), ['T-3'])
})

test('SEC-01：還沒指派的案件收到可疑信，主管在待指派區看得到', () => {
  const result = view({
    items: [item('T-3', 'suspicious', { ...unowned, note: '甲.eml' })],
    unassigned: [{ id: 'c3', case_no: 'T-3' }, { id: 'c4', case_no: 'T-4' }],
  }, 'manager')
  assert.deepEqual(result.unassigned.map((row) => [row.case_no, row.suspicious]), [['T-3', '甲.eml'], ['T-4', null]])
})

test('18.5：摘要只數目前範圍看得到的件數', () => {
  const items = [item('T-1', 'overdue'), item('T-2', 'overdue', { owner_id: 'p2' }), item('T-3', 'phone'), item('T-4', 'requirement')]
  assert.deepEqual(view({ items }).counts, { overdue: 1, due_today: 0, reply_pending: 0, phone: 1 })
  assert.equal(view({ items }, 'sales', 'all').counts.overdue, 2)
})

test('QUOTE-04、STG-04：週報後端的報價三類轉成待辦列，日期照類別放，不自己算', () => {
  const row = (category, fields = {}) => ({ owner_id: 'p1', owner: '甲業務', category, case_no: 'T-1', customer: '甲客戶', date: '2026-10-15', todo: '說明', ...fields })
  const items = quoteItems([row('違規', { date: '2026-10-01' }), row('違規', { date: '2026-10-02' }), row('已過期報價'), row('快到期'), row('寄送失敗')])
  assert.deepEqual(items.map((i) => [i.kind, i.sent_on ?? null, i.due_date ?? null]), [
    ['violation', '2026-10-01', null], ['violation', '2026-10-02', null], ['quote_expired', null, '2026-10-15'], ['quote_due', null, '2026-10-15'],
  ], '不認得的分類先不列')
  assert.equal(new Set(items.map((i) => i.id)).size, 4, '同一案兩個違規版本不能共用編號')
  assert.deepEqual([items[0].case_no, items[0].customer_name, items[0].owner_id, items[0].note, items[0].page], ['T-1', '甲客戶', 'p1', '說明', 'w07'])
  assert.deepEqual(ids(view({ quote_items: items }).groups[0].items).length, 4)
})

test('FUP-08：週報後端的「寄送失敗」列成 W01 待辦，追問信連到 W05、報價信連到 W07，日期是失敗那天', () => {
  const row = (todo, fields = {}) => ({ owner_id: 'p1', owner: '甲業務', category: '補件與各種失敗', label: '寄送失敗', case_no: 'T-1', customer: '甲客戶', date: '2026-10-13', todo, ...fields })
  const items = quoteItems([row('追問信寄送失敗（gmail_rejected）：確認信箱後手動重寄'), row('報價信寄送失敗（gmail_auth）：確認信箱後手動重寄', { case_no: 'T-2' }), row('x', { label: '讀取失敗' })])
  assert.deepEqual(items.map((i) => [i.kind, i.case_no, i.page, i.sent_on]), [['send_failed', 'T-1', 'w05', '2026-10-13'], ['send_failed', 'T-2', 'w07', '2026-10-13']])
  assert.equal(CATEGORIES.send_failed, '寄送失敗')
  assert.match(items[0].note, /手動重寄/)
})

test('DEMO-02：身分在別的視窗被切換，後端回的是另一種版型時認得出來，畫面不能拿去畫', () => {
  const sales = { base_date: '2026-10-14', items: [], unassigned: [], quote_items: [] }
  const gm = { base_date: '2026-10-14', actions: [] }
  assert.deepEqual([fitsRole(sales, 'sales'), fitsRole(sales, 'manager'), fitsRole(gm, 'gm')], [true, true, true])
  assert.deepEqual([fitsRole(gm, 'sales'), fitsRole(gm, 'manager'), fitsRole(sales, 'gm')], [false, false, false])
})
