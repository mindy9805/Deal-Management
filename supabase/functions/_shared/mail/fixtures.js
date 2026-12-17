// 測試用的虛構資料（T1～T3 是 supabase/seed.sql 的虛構公司）。只有測試引用。
const PDF = new TextEncoder().encode('%PDF-1.7\n虛構報價單\n%%EOF')
const SHA = 'a'.repeat(64)

export const followup = { kind: 'followup', subject: 'T1-001 想再跟您確認幾件事', text: '您好：\n想請您補充預計日期與預算。\n謝謝' }
export const quote = { kind: 'quote', subject: '報價單 Q-T1-261014-01', text: '您好：\n附上報價單，含稅 84,924 元。' }
export const weekly = { kind: 'weekly_report', subject: '主管週報 10/8–10/14', text: '本週寄出 1 份' }

const short = (n) => n.replace(/(股份)?有限公司$/, '')

// 一封資料齊全、可以寄的信；測試只改要看的那一項
export function mailData({ kind = 'followup', ref = {}, settings = {}, customerName = '甲乙活動有限公司', contactEmail = 'window@client.example.test', otherNames = ['丙丁貿易有限公司', '虛構二號公司', '虛構三號公司'], otherAliases = ['小丙丁', 'Bing Ding Studio'], ownNames, attachment, ...rest } = {}) {
  const defaults = {
    followup: { kind: 'followup', status: 'draft' },
    quote: { status: 'approved', quote_no: 'Q-T1-261014-01', quote_date: '2026-10-14', valid_until: '2026-10-29', files: { pdf: { path: 'T1/T1-001/v1/quote.pdf', sha256: SHA } } },
    weekly_report: {},
    test: null,
  }[kind]
  return {
    system: false,
    preview: false,
    clientCode: 'T1',
    ref: defaults && { ...defaults, ...ref },
    log: null,
    caseRow: ['followup', 'quote'].includes(kind) ? { case_no: 'T1-001', customer_name: customerName, contact_name: '王小明', contact_email: contactEmail } : null,
    owner: { name: '業務一號', email: 't1-sales@example.test', active: true },
    confirmedContact: 'window@client.example.test',
    managers: [{ name: '主管一號', email: 't1-manager@example.test' }],
    gms: [{ name: '總經理一號', email: 't1-gm@example.test' }],
    settings: { base_date: '2026-10-14', test_mode: true, test_mailbox: 'box@example.test', ...settings },
    ownNames: ownNames ?? [customerName, short(customerName), '虛構一號公司'],
    otherNames,
    otherAliases: [...otherAliases, ...otherNames.map(short).filter((n) => !otherNames.includes(n))],
    ownCaseNos: ['T1-001'],
    otherCaseNos: ['T2-009', 'T3-005'],
    ownAmounts: [80880, 4044, 84924, 50550, 6066, 69044],
    otherAmounts: [777777],
    internalAmounts: [50550, 6066, 69044],
    allowedAmounts: [80880, 4044, 84924],
    attachment: attachment === undefined && kind === 'quote' ? { path: 'T1/T1-001/v1/quote.pdf', sha256: SHA, actualSha256: SHA, bytes: PDF } : attachment ?? null,
    ...rest,
  }
}
