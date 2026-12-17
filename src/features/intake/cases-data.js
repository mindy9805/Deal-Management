// W03 的資料：讀同公司的案件、人員、公司別名、需求單判定與異動紀錄；業務主管指派負責業務。
// 只能讀自己公司的資料（列級權限，PERM-02）；同公司全部案件業務都看得到（PERM-03）。
// 唯一的寫入是指派：呼叫資料庫函式 assign_case_owner，由資料庫檢查是不是業務主管並留紀錄（FUP-02、STG-03）。
import { supabase } from '../../lib/supabase.js'
import { readableError, useRows } from '../settings/data.js'

const CASES = 'id,case_no,customer_name,contact_name,owner_person_id,stage,status,is_imported,created_on'

// 換公司時頁面會整個重來（W03CasesPage 的 key），所以 clientCode 在這裡不會變
export function useCaseList(clientCode) {
  const cases = useRows(() => supabase.from('cases').select(CASES).eq('client_code', clientCode).order('case_no'), clientCode)
  const people = useRows(() => supabase.from('people').select('id,name,system_role,active').eq('client_code', clientCode).order('name'), clientCode)
  const aliases = useRows(() => supabase.from('company_aliases').select('customer_name:canonical_name,alias').eq('client_code', clientCode), clientCode)
  // 判定只讀後端存好的結果（LEAD-01、LEAD-02）
  const reqs = useRows(() => supabase.from('requirement_versions').select('case_id,version_no,lead_status').eq('client_code', clientCode), clientCode)
  // 既有案件的「系統匯入」紀錄（STG-05）與指派、改派紀錄（STG-03）
  const audits = useRows(
    () => supabase.from('audit_logs').select('case_id,action,from_value,to_value,acting_person_id,at,detail').eq('client_code', clientCode).eq('entity', 'cases').in('action', ['import', 'owner']),
    clientCode,
  )
  const all = [cases, people, aliases, reqs, audits]

  // 業務主管指派或改派（FUP-02、PERM-03）；成功後重讀案件與紀錄
  const assign = async (caseId, personId) => {
    const { error } = await supabase.rpc('assign_case_owner', { p_case_id: caseId, p_person_id: personId })
    if (error) throw new Error(readableError(error))
    cases.reload()
    audits.reload()
  }

  return {
    data: all.every((x) => x.rows) ? { cases: cases.rows, people: people.rows, aliases: aliases.rows, reqs: reqs.rows, audits: audits.rows } : null,
    error: all.find((x) => x.error)?.error ?? null,
    assign,
  }
}
