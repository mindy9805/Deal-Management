-- 步驟 3 里程碑 3-c：需求單存版本、確認、鎖試算
-- 規則：REQ-01、REQ-02、REQ-11、REQ-14、FLOW-03、PERM-02、PERM-03、STG-03、DEMO-02、NFR-01、SEC-02、SEC-03
-- 設計：A-071 R-9「確認與鎖」、「資料庫變更」；Q-071-3 選 A、Q-071-4 選 A（Mindy，A-104）
-- 只加不改：已合併的 migration 不動。登入的人仍然不能直接寫需求單表（PERM-02），
-- 只能呼叫 confirm_requirement（確認）與 calc_ready（問能不能試算）；寫版本只有後端（管理金鑰）能呼叫。

-- 需求單版本：輸入指紋（同樣內容重跑不產生新版本，NFR-01）、擋試算的原因（REQ-14）
alter table public.requirement_versions
  add column input_hash text,
  add column blockers   jsonb not null default '[]'::jsonb;
comment on column public.requirement_versions.input_hash is '素材、設定與手動值的指紋；和最新一版相同就不產生新版本（NFR-01）';
comment on column public.requirement_versions.blockers is '擋住試算的原因：選項外的值被試算公式用到（REQ-14）';

-- 素材的可疑標記（3-e 讀取；偵測由步驟 8 寫入，SEC-01、SEC-02）
alter table public.materials
  add column suspicious         boolean not null default false,
  add column suspicious_reasons jsonb;
comment on column public.materials.suspicious is '這份素材被標為可疑（SEC-02）';

-- ════════════════════════════════════════════════════════════════════
-- 存一版需求單（只給後端）。一次寫完版本、衝突、案件狀態與修改紀錄，失敗就全部不寫
-- ════════════════════════════════════════════════════════════════════
--   p_requirement：{ field_values, lead_status（lead／missing）, missing, blockers, conflicts, industry_config_id }
--   p_input_hash：這次輸入的指紋，和最新一版相同就什麼都不寫（REQ-11、NFR-01）
--   p_expected_version_no：業務看到的版本號；最新版不是它就擋下（R-9）。空＝不檢查（重新整理、系統）
--   p_actor：操作的業務；空＝系統（歸戶後自動整理）。有值時一定要是這個案件在職的負責業務（PERM-03）
--   p_login：{ user_id, email }，後端從權杖確認後傳入，手動修改的紀錄用（DEMO-02）
--   p_changes：手動修改 [{ field_code, from, to }]，每個欄位一筆異動紀錄（STG-03）
create function public.save_requirement_version(
  p_case_id uuid, p_requirement jsonb, p_input_hash text, p_expected_version_no int,
  p_actor uuid, p_login jsonb, p_changes jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_case     public.cases;
  v_last     public.requirement_versions;
  v_fields   jsonb := p_requirement -> 'field_values';
  v_lead     text := p_requirement ->> 'lead_status';
  v_changes  jsonb := coalesce(p_changes, '[]'::jsonb);
  v_conflict jsonb;
  v_change   jsonb;
  v_email    text;
  v_id       uuid;
  v_no       int;
begin
  -- 資料長相不對：整筆不寫
  if p_input_hash is null or btrim(p_input_hash) = ''
     or jsonb_typeof(v_fields) is distinct from 'object'
     or v_lead is null or v_lead not in ('lead', 'missing')
     or jsonb_typeof(coalesce(p_requirement -> 'missing', '[]'::jsonb)) is distinct from 'array'
     or jsonb_typeof(coalesce(p_requirement -> 'blockers', '[]'::jsonb)) is distinct from 'array'
     or jsonb_typeof(coalesce(p_requirement -> 'conflicts', '[]'::jsonb)) is distinct from 'array'
     or jsonb_typeof(v_changes) is distinct from 'array' then
    raise exception using errcode = '22023', message = '需求單資料格式不對';
  end if;
  for v_conflict in select * from jsonb_array_elements(coalesce(p_requirement -> 'conflicts', '[]'::jsonb)) loop
    if jsonb_typeof(v_conflict) is distinct from 'object' or coalesce(btrim(v_conflict ->> 'field_code'), '') = '' then
      raise exception using errcode = '22023', message = '衝突資料少了欄位代碼';
    end if;
  end loop;
  for v_change in select * from jsonb_array_elements(v_changes) loop
    if jsonb_typeof(v_change) is distinct from 'object' or coalesce(btrim(v_change ->> 'field_code'), '') = '' then
      raise exception using errcode = '22023', message = '修改資料少了欄位代碼';
    end if;
  end loop;
  if jsonb_array_length(v_changes) > 0 and (p_actor is null or p_login is null) then
    raise exception using errcode = '22023', message = '手動修改一定要有操作人與登入帳號';
  end if;

  -- 鎖住案件：同一個案件的存版本與確認一次只有一個在跑（版本號不會重複）
  select * into v_case from public.cases c where c.id = p_case_id for update;
  if v_case.id is null then
    raise exception using errcode = '42501', message = '找不到這個案件';
  end if;
  -- PERM-03、INV-7：有操作人時，一定是這個案件在職的負責業務
  if p_actor is not null then
    if v_case.owner_person_id is distinct from p_actor then
      raise exception using errcode = '42501', message = '只有這個案件的負責業務能修改需求單';
    end if;
    perform 1 from public.people p
      where p.id = p_actor and p.client_code = v_case.client_code and p.active and p.system_role in ('sales', 'manager')
      for share;
    if not found then
      raise exception using errcode = '42501', message = '只有這個案件在職的負責業務能修改需求單';
    end if;
  end if;

  select * into v_last from public.requirement_versions rv where rv.case_id = p_case_id order by rv.version_no desc limit 1;
  if p_expected_version_no is not null and p_expected_version_no is distinct from coalesce(v_last.version_no, 0) then
    raise exception using errcode = '40001', message = '需求單已有新版本，請重新整理後再試';
  end if;
  -- NFR-01：同樣的素材、設定與手動值重跑，不產生新版本，已確認的不會被鎖回去
  if v_last.id is not null and v_last.input_hash is not distinct from p_input_hash then
    return jsonb_build_object('created', false, 'version_id', v_last.id, 'version_no', v_last.version_no, 'status', v_last.status);
  end if;

  v_no := coalesce(v_last.version_no, 0) + 1;
  -- REQ-11：每次內容改變都是新的一列，一律待確認；舊版本（含已確認的）不動
  insert into public.requirement_versions
    (client_code, case_id, version_no, status, industry_config_id, field_values, lead_status, missing, blockers, input_hash, created_by_person_id)
  values
    (v_case.client_code, v_case.id, v_no, 'pending', nullif(p_requirement ->> 'industry_config_id', '')::uuid, v_fields, v_lead,
     coalesce(p_requirement -> 'missing', '[]'::jsonb), coalesce(p_requirement -> 'blockers', '[]'::jsonb), p_input_hash, p_actor)
  returning id into v_id;

  -- REQ-02：衝突記在這一版底下，被捨棄的值查得到
  for v_conflict in select * from jsonb_array_elements(coalesce(p_requirement -> 'conflicts', '[]'::jsonb)) loop
    insert into public.conflicts (client_code, case_id, requirement_version_id, field_code, candidates, adopted, rule_text)
    values (v_case.client_code, v_case.id, v_id, v_conflict ->> 'field_code',
            coalesce(v_conflict -> 'candidates', '[]'::jsonb), v_conflict -> 'adopted', v_conflict ->> 'rule_text');
  end loop;

  -- STG-03、DEMO-02：手動修改，每個欄位一筆（哪一欄、從什麼改成什麼、登入帳號與當時身分）
  for v_change in select * from jsonb_array_elements(v_changes) loop
    insert into public.audit_logs
      (client_code, case_id, entity, entity_id, action, from_value, to_value, detail, login_user_id, login_email, acting_person_id)
    values
      (v_case.client_code, v_case.id, 'requirement_versions', v_id, 'edit', v_change ->> 'from', v_change ->> 'to',
       jsonb_build_object('field_code', v_change ->> 'field_code', 'version_no', v_no),
       nullif(p_login ->> 'user_id', '')::uuid, p_login ->> 'email', p_actor);
  end loop;

  -- 案件狀態跟著判定：線索 → 進行中、待補 → 待補資料；已成交、未成交結案的不動
  -- 窗口信箱：案件還沒有才補上；已經有值而需求單不同時不改，換窗口要先查證（SEC-03）
  v_email := nullif(btrim(v_fields -> 'contact_email' ->> 'value'), '');
  if v_email is not null and position('@' in v_email) < 2 then
    v_email := null;
  end if;
  update public.cases c set
    status = case when c.status in ('進行中', '待補資料') then case v_lead when 'lead' then '進行中' else '待補資料' end else c.status end,
    contact_email = case when coalesce(btrim(c.contact_email), '') = '' and v_email is not null then v_email else c.contact_email end
  where c.id = v_case.id;

  return jsonb_build_object('created', true, 'version_id', v_id, 'version_no', v_no, 'status', 'pending');
end $$;
comment on function public.save_requirement_version(uuid, jsonb, text, int, uuid, jsonb, jsonb) is '存一版需求單，一次寫完版本、衝突、案件狀態與修改紀錄（REQ-11、STG-03）；只給後端';

-- ════════════════════════════════════════════════════════════════════
-- 確認（前端用登入權杖呼叫）：只有負責業務、只能確認最新版
-- ════════════════════════════════════════════════════════════════════
create function public.confirm_requirement(p_version_id uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_ver    public.requirement_versions;
  v_latest int;
begin
  if app.current_person_id() is null then
    raise exception using errcode = '42501', message = '沒有身分，不能確認需求單';
  end if;
  -- PERM-02：只找自己公司的版本
  select * into v_ver from public.requirement_versions rv where rv.id = p_version_id and rv.client_code = app.current_client_code();
  if v_ver.id is null then
    raise exception using errcode = '42501', message = '找不到這份需求單';
  end if;
  -- 先鎖案件，和存版本同一個順序；鎖完再讀一次，避免讀到過期的狀態
  perform 1 from public.cases c where c.id = v_ver.case_id for update;
  -- PERM-03：只有負責業務；待指派的案件沒有負責業務，沒有人能確認
  if not app.is_case_owner(v_ver.case_id) then
    raise exception using errcode = '42501', message = '只有這個案件的負責業務能確認需求單';
  end if;
  select * into v_ver from public.requirement_versions rv where rv.id = p_version_id;
  select max(rv.version_no) into v_latest from public.requirement_versions rv where rv.case_id = v_ver.case_id;
  -- R-9：拿舊版本按確認會擋下，請業務重新整理
  if v_ver.version_no <> v_latest then
    raise exception using errcode = '40001', message = '需求單已有新版本，請重新整理後再確認';
  end if;
  -- 重複按確認：不報錯、不多留紀錄
  if v_ver.status <> 'confirmed' then
    -- STG-03：觸發器 requirement_versions_audit 會寫一筆「待確認 → 已確認」，記下登入帳號與當時身分
    update public.requirement_versions rv set status = 'confirmed', confirmed_by_person_id = app.current_person_id(), confirmed_at = now()
      where rv.id = v_ver.id
      returning * into v_ver;
  end if;
  return jsonb_build_object('version_id', v_ver.id, 'version_no', v_ver.version_no, 'status', v_ver.status,
                            'confirmed_by_person_id', v_ver.confirmed_by_person_id, 'confirmed_at', v_ver.confirmed_at);
end $$;
comment on function public.confirm_requirement(uuid) is '負責業務確認最新版需求單（REQ-11、PERM-03）';

-- ════════════════════════════════════════════════════════════════════
-- 能不能試算：W04 與 Hsuan 的試算共用（INV-3）
-- ════════════════════════════════════════════════════════════════════
-- 只看最新一版，三個條件都要成立：已確認、是線索、blockers 是空的。
-- 用呼叫者的權限執行，別家公司的案件讀不到，就當作沒有需求單（PERM-02）。
create function public.calc_ready(p_case_id uuid) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_ver     public.requirement_versions;
  v_reasons jsonb := '[]'::jsonb;
begin
  select * into v_ver from public.requirement_versions rv where rv.case_id = p_case_id order by rv.version_no desc limit 1;
  if v_ver.id is null then
    return jsonb_build_object('ready', false, 'version_id', null, 'reasons', jsonb_build_array('no_requirement'));
  end if;
  if v_ver.status is distinct from 'confirmed' then v_reasons := v_reasons || '"not_confirmed"'::jsonb; end if;
  if v_ver.lead_status is distinct from 'lead' then v_reasons := v_reasons || '"not_lead"'::jsonb; end if;
  if jsonb_array_length(coalesce(v_ver.blockers, '[]'::jsonb)) > 0 then v_reasons := v_reasons || '"blocked"'::jsonb; end if;
  return jsonb_build_object('ready', jsonb_array_length(v_reasons) = 0, 'version_id', v_ver.id, 'reasons', v_reasons);
end $$;
comment on function public.calc_ready(uuid) is '最新一版需求單能不能試算：已確認、是線索、沒有擋住的原因（INV-3）';

revoke all on function public.save_requirement_version(uuid, jsonb, text, int, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.save_requirement_version(uuid, jsonb, text, int, uuid, jsonb, jsonb) to service_role;
revoke all on function public.confirm_requirement(uuid), public.calc_ready(uuid) from public, anon, authenticated;
grant execute on function public.confirm_requirement(uuid), public.calc_ready(uuid) to authenticated, service_role;
