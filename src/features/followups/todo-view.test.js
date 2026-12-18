// PRD 18.5、RPT-03、PERM-03、SEC-01：W01 畫面怎麼分組、排序。案件與人名都是虛構的。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CATEGORIES, todoView } from './todo-view.js'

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
