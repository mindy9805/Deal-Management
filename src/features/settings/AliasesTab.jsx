// W10「公司別名」頁籤（mockup wf10x3；INT-04、PERM-04；1-c）。
// 業務主管新增、編輯、刪除；資料庫一個別名一列，畫面依正式名稱分組。存檔馬上生效。
import { useState } from 'react'
import Button from '../../components/Button.jsx'
import DataTable from '../../components/DataTable.jsx'
import Modal from '../../components/Modal.jsx'
import { supabase } from '../../lib/supabase.js'
import { useSession } from '../../lib/session.js'
import { groupAliases, validateAlias } from './w10-core.js'
import { noRowsError, readableError, useRows } from './data.js'
import { Field, Loading, Notice } from './ui.jsx'

const DUPLICATE = '這個別名已經有了（同一家的別名不能重複）'

export default function AliasesTab() {
  const { client } = useSession()
  const aliases = useRows(
    () => supabase.from('company_aliases').select('id, canonical_name, alias').eq('client_code', client.code),
    client.code,
  )
  const [editing, setEditing] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [errors, setErrors] = useState({})
  const [saveError, setSaveError] = useState(null)
  const [saved, setSaved] = useState(null)
  const [busy, setBusy] = useState(false)

  function openForm(row) {
    setEditing(row ? { ...row } : { canonical_name: '', alias: '' })
    setErrors({})
    setSaveError(null)
  }

  async function save() {
    const e = validateAlias(editing)
    setErrors(e)
    if (Object.keys(e).length) return
    setBusy(true)
    const values = { canonical_name: editing.canonical_name.trim(), alias: editing.alias.trim() }
    const { data, error } = editing.id
      ? await supabase.from('company_aliases').update(values).eq('id', editing.id).select('id')
      : await supabase.from('company_aliases').insert({ ...values, client_code: client.code }).select('id')
    setBusy(false)
    const message = error ? readableError(error, DUPLICATE) : noRowsError(data)
    if (message) {
      setSaveError(message)
      return
    }
    setSaved(`已存檔：${values.alias} → ${values.canonical_name}（馬上生效）`)
    setEditing(null)
    aliases.reload()
  }

  async function remove() {
    setBusy(true)
    const { data, error } = await supabase.from('company_aliases').delete().eq('id', removing.id).select('id')
    setBusy(false)
    const message = error ? readableError(error) : noRowsError(data)
    if (message) {
      setSaveError(message)
      return
    }
    setSaved(`已刪除別名：${removing.alias}`)
    setRemoving(null)
    aliases.reload()
  }

  const rows = groupAliases(aliases.rows ?? []).flatMap((g) =>
    g.rows.map((r, i) => ({
      key: r.id,
      cells: [
        i === 0 ? g.canonical_name : '',
        r.alias,
        <div className="app-row" key="act">
          <Button onClick={() => openForm(r)}>編輯</Button>
          <Button
            kind="danger"
            onClick={() => {
              setSaveError(null)
              setRemoving(r)
            }}
          >
            刪除
          </Button>
        </div>,
      ],
    })),
  )
  const set = (key) => (ev) => setEditing({ ...editing, [key]: ev.target.value })

  return (
    <section className="app-stack-sm" data-rule="INT-04、PERM-04">
      {saved && <Notice kind="success" label="已存檔">{saved}</Notice>}
      {aliases.error && <Notice kind="danger" label="讀取失敗">{aliases.error}</Notice>}
      {aliases.loading ? (
        <Loading />
      ) : rows.length ? (
        <DataTable caption="公司別名" columns={['正式名稱', '別名（全名、簡稱、英文名）', '動作']} rows={rows} />
      ) : (
        <div className="cd-empty">還沒有別名。</div>
      )}
      <div className="app-row">
        <Button kind="primary" onClick={() => openForm(null)}>
          ＋ 新增別名
        </Button>
      </div>
      <p className="app-sm app-muted" data-rule="INT-04">
        沒有信箱時的精確比對，先用這張表把公司名正規化。
      </p>

      <Modal
        open={editing !== null}
        title={editing?.id ? '編輯別名' : '新增別名'}
        onClose={() => setEditing(null)}
        footer={
          <Button kind="primary" onClick={save} disabled={busy}>
            存檔（馬上生效）
          </Button>
        }
      >
        {editing && (
          <div className="app-stack-sm">
            <Field id="a-name" label="正式名稱" error={errors.canonical_name}>
              <input id="a-name" className="cd-input" value={editing.canonical_name} onChange={set('canonical_name')} aria-invalid={!!errors.canonical_name} />
            </Field>
            <Field id="a-alias" label="別名（全名、簡稱或英文名，一個一筆）" error={errors.alias}>
              <input id="a-alias" className="cd-input" value={editing.alias} onChange={set('alias')} aria-invalid={!!errors.alias} />
            </Field>
            {saveError && <Notice kind="danger" label="沒有存檔">{saveError}</Notice>}
          </div>
        )}
      </Modal>

      <Modal
        open={removing !== null}
        title="刪除別名"
        onClose={() => setRemoving(null)}
        footer={
          <Button kind="danger" onClick={remove} disabled={busy}>
            確定刪除
          </Button>
        }
      >
        {removing && (
          <div className="app-stack-sm">
            <p>
              要刪除「{removing.alias}」（{removing.canonical_name}）嗎？刪除後馬上生效。
            </p>
            {saveError && <Notice kind="danger" label="沒有刪除">{saveError}</Notice>}
          </div>
        )}
      </Modal>
    </section>
  )
}
