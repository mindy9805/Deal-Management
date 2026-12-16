// W10「試用客戶設定與人員名單」頁籤（mockup wf10x2；PERM-04、CORE-02、CORE-07、TECH-02；1-c）。
// 業務主管新增、編輯、停用人員，存檔馬上生效。總經理那一列只有總經理能改（A-024）：
// 畫面不給按，資料庫觸發器 app.guard_people_gm() 也會擋。
// 匯入試用客戶設定.xlsx（1-d，T-9；R-11、AC-13）：後端函式 config-import 檢查後，用登入者的權杖寫入，列級權限照樣把關。
import { useState } from 'react'
import Button from '../../components/Button.jsx'
import DataTable from '../../components/DataTable.jsx'
import Modal from '../../components/Modal.jsx'
import { StatusTag } from '../../components/StatusTag.jsx'
import { supabase } from '../../lib/supabase.js'
import { useSession } from '../../lib/session.js'
import { canEditPerson, lockedFields, roleOptions, ROLE_LABELS, validatePerson } from './w10-core.js'
import { noRowsError, readableError, useRows } from './data.js'
import { errorRows, rosterSummary } from './configs-core.js'
import { uploadImport } from './import-api.js'
import { Field, Loading, Notice } from './ui.jsx'

const ROLE_ORDER = { gm: 0, manager: 1, sales: 2 }
const EMPTY = { name: '', title: '', email: '', system_role: 'sales', active: true }

export default function PeopleTab() {
  const { client, role, person: me } = useSession()
  const company = useRows(
    () => supabase.from('clients').select('code, name, industry, config_file, domain').eq('code', client.code),
    client.code,
  )
  const people = useRows(
    () => supabase.from('people').select('id, name, title, email, system_role, active').eq('client_code', client.code),
    client.code,
  )
  const [editing, setEditing] = useState(null) // null＝沒開；{ id?, ...欄位 }
  const [errors, setErrors] = useState({})
  const [saveError, setSaveError] = useState(null)
  const [saved, setSaved] = useState(null)
  const [busy, setBusy] = useState(false)
  const [file, setFile] = useState(null)
  const [importing, setImporting] = useState(false)
  const [imported, setImported] = useState(null) // 匯入結果（後端回傳）
  const [importError, setImportError] = useState(null)

  const c = company.rows?.[0]
  const list = (people.rows ?? [])
    .slice()
    .sort((a, b) => Number(b.active) - Number(a.active) || ROLE_ORDER[a.system_role] - ROLE_ORDER[b.system_role] || a.name.localeCompare(b.name, 'zh-Hant'))

  function openForm(person) {
    setEditing(person ? { ...person, title: person.title ?? '' } : { ...EMPTY })
    setErrors({})
    setSaveError(null)
  }

  async function save() {
    const e = validatePerson(editing)
    setErrors(e)
    if (Object.keys(e).length) return
    setBusy(true)
    const values = {
      name: editing.name.trim(),
      title: editing.title.trim() || null,
      email: editing.email.trim(),
      system_role: editing.system_role,
      active: editing.active,
    }
    // PERM-04：寫入一律經過列級權限；client_code 只能是自己公司（PERM-02）
    const { data, error } = editing.id
      ? await supabase.from('people').update(values).eq('id', editing.id).select('id')
      : await supabase.from('people').insert({ ...values, client_code: client.code }).select('id')
    setBusy(false)
    const message = error ? readableError(error, '這個信箱已經在人員名單裡（信箱就是登入帳號，不能重複）') : noRowsError(data)
    if (message) {
      setSaveError(message)
      return
    }
    setSaved(`已存檔：${values.name}（馬上生效）`)
    setEditing(null)
    people.reload()
  }

  // R-11：整份檢查沒錯才寫入；總經理列略過（Q-042-1 A）、只匯入本公司的人（PERM-02）
  async function runImport() {
    if (!file) return
    setImporting(true)
    setImported(null)
    setImportError(null)
    setSaved(null)
    const { data, error } = await uploadImport('roster', file)
    setImporting(false)
    if (error) {
      setImportError(error)
      return
    }
    setImported(data)
    if (data.ok) people.reload()
  }
  const importInfo = imported && rosterSummary(imported)

  const set = (key) => (ev) => setEditing({ ...editing, [key]: key === 'active' ? ev.target.checked : ev.target.value })
  // 編輯中的人如果原本是業務主管以外的角色，選單照 roleOptions；總經理列根本打不開
  const options = roleOptions(role)
  const locked = editing ? lockedFields(editing, me) : []

  return (
    <div className="app-stack" data-rule="PERM-04、CORE-02、CORE-07、TECH-02">
      <div className="app-grid-2">
        <section className="app-upload" aria-label="匯入試用客戶設定" data-rule="PERM-04、CORE-07">
          <label htmlFor="w10-roster">匯入 試用客戶設定.xlsx</label>
          <input id="w10-roster" type="file" accept=".xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <p className="app-muted">
            只匯入本公司的人；同信箱的人會更新，新信箱會新增，馬上生效。總經理那一列略過，由總經理自己維護。
          </p>
          <div className="app-row">
            <Button kind="primary" onClick={runImport} disabled={!file || importing}>
              {importing ? '匯入中…' : '匯入'}
            </Button>
          </div>
        </section>
        <section className="app-stack-sm" aria-labelledby="w10-company">
          <h2 id="w10-company" className="app-h3">
            本公司（客戶分頁，唯讀）
          </h2>
          {company.error && <Notice kind="danger" label="讀取失敗">{company.error}</Notice>}
          {company.loading ? (
            <Loading />
          ) : (
            c && (
              <DataTable
                caption="本公司"
                rowHeader
                columns={['項目', '內容']}
                rows={[
                  ['客戶代碼／公司名稱', `${c.code}／${c.name}`],
                  ['產業／產業設定檔', `${c.industry}／${c.config_file}`],
                  ['信箱網域', `${c.domain}（判斷信件屬於哪家）`],
                ]}
              />
            )
          )}
        </section>
      </div>

      <section className="app-stack-sm" aria-labelledby="w10-staff">
        <h2 id="w10-staff" className="app-h2">
          人員名單（信箱就是登入帳號）
        </h2>
        {importError && <Notice kind="danger" label="沒有匯入">{importError}</Notice>}
        {importInfo && (
          <div className="cd-notice app-stack-sm" role={importInfo.kind === 'danger' ? 'alert' : 'status'} data-rule="R-11">
            <StatusTag kind={importInfo.kind}>{importInfo.label}</StatusTag>
            {importInfo.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {!imported.ok && (
              <DataTable caption="試用客戶設定錯誤" columns={['分頁', '列號', '欄位', '原因', '建議']} rows={errorRows(imported.errors)} />
            )}
          </div>
        )}
        {saved && <Notice kind="success" label="已存檔">{saved}</Notice>}
        {people.error && <Notice kind="danger" label="讀取失敗">{people.error}</Notice>}
        <div className="app-grid-main-side">
          {people.loading ? (
            <Loading />
          ) : (
            <DataTable
              caption="人員名單"
              columns={['姓名', '職稱（自由填寫）', '信箱（登入帳號）', '系統角色', '狀態', '動作']}
              rows={list.map((p) => ({
                key: p.id,
                cells: [
                  p.name,
                  p.title ?? '',
                  p.email,
                  ROLE_LABELS[p.system_role],
                  p.active ? <StatusTag kind="success">使用中</StatusTag> : <StatusTag kind="neutral">已停用</StatusTag>,
                  canEditPerson(role, p) ? (
                    <Button onClick={() => openForm(p)}>編輯</Button>
                  ) : (
                    <span className="app-sm app-muted" data-rule="PERM-04">
                      總經理自己維護
                    </span>
                  ),
                ],
              }))}
            />
          )}
          <ul className="app-list app-muted">
            <li data-rule="PERM-04">人員名單由業務主管維護，存檔後馬上生效；總經理那一列由總經理維護</li>
            <li data-rule="CORE-07">職稱自由填，系統角色只能選業務／業務主管／總經理</li>
            <li data-rule="CORE-02、RPT-04">核准人、週報收件人依系統角色判定</li>
            <li data-rule="TECH-02">登入時比對這裡的信箱，對不到就不能進入；不再任職的人改成停用</li>
            <li data-rule="DEMO-02">教學展示期這些信箱是虛構的，收不到登入信，改由展示帳號登入</li>
          </ul>
        </div>
        <div className="app-row">
          <Button kind="primary" onClick={() => openForm(null)}>
            ＋ 新增人員
          </Button>
        </div>
      </section>

      <Modal
        open={editing !== null}
        title={editing?.id ? '編輯人員' : '新增人員'}
        onClose={() => setEditing(null)}
        footer={
          <Button kind="primary" onClick={save} disabled={busy}>
            存檔（馬上生效）
          </Button>
        }
      >
        {editing && (
          <div className="app-stack-sm">
            <Field id="p-name" label="姓名" error={errors.name}>
              <input id="p-name" className="cd-input" value={editing.name} onChange={set('name')} aria-invalid={!!errors.name} />
            </Field>
            <Field id="p-title" label="職稱（自由填寫）">
              <input id="p-title" className="cd-input" value={editing.title} onChange={set('title')} />
            </Field>
            <Field id="p-email" label="信箱（登入帳號）" error={errors.email}>
              <input id="p-email" className="cd-input" type="email" value={editing.email} onChange={set('email')} aria-invalid={!!errors.email} />
            </Field>
            <Field
              id="p-role"
              label="系統角色"
              error={errors.system_role}
              hint={
                locked.includes('system_role')
                  ? '不能改自己的系統角色，請另一位業務主管幫忙改（PERM-04）'
                  : '業務主管不能把人設成總經理；總經理由總經理自己維護'
              }
            >
              <select
                id="p-role"
                className="cd-select"
                value={editing.system_role}
                onChange={set('system_role')}
                disabled={locked.includes('system_role')}
              >
                {options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </Field>
            {editing.id && (
              <div className="cd-field">
                <label className="app-row">
                  <input
                    type="checkbox"
                    className="cd-check"
                    checked={editing.active}
                    onChange={set('active')}
                    disabled={locked.includes('active')}
                  />
                  使用中（取消勾選＝停用，舊紀錄仍保留這個人）
                </label>
                {locked.includes('active') && <p className="app-sm app-muted">不能停用自己（PERM-04）</p>}
              </div>
            )}
            {saveError && <Notice kind="danger" label="沒有存檔">{saveError}</Notice>}
          </div>
        )}
      </Modal>
    </div>
  )
}
