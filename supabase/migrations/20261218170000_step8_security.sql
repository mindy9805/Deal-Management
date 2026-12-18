-- 步驟 8：可疑信與換窗口（設計 A-158 T-1）
-- 規則：SEC-01、SEC-03、SEC-04、PERM-02、PERM-03、STG-03、FUP-02。只加欄位和函式，不改舊資料。

-- ════════════════════════════════════════════════════════════════════
-- 1. 素材的檢查、已處理、換窗口查證欄位
-- ════════════════════════════════════════════════════════════════════
alter table public.materials
  add column screened_at                      timestamptz,   -- 可疑內容檢查完成的時間；空的代表還沒查
  add column screen_attempts                  int not null default 0,
  add column screen_error                     text,          -- AI 沒完成的原因（只用關鍵字檢查）
  add column suspicious_handled_at            timestamptz,
  add column suspicious_handled_by_person_id  uuid references public.people (id),
  add column suspicious_handled_memo          text,
  add column contact_change                   jsonb,         -- { quote, emails: [] }；空的代表沒有
  add column contact_decision                 text check (contact_decision in ('changed', 'kept')),
  add column contact_method                   text,
  add column contact_checked_at               timestamptz,
  add column contact_result                   text,
  add column contact_decided_by_person_id     uuid references public.people (id),
  add column contact_decided_at               timestamptz;

-- ════════════════════════════════════════════════════════════════════
-- 2. 共用判斷
-- ════════════════════════════════════════════════════════════════════

-- 電話號碼比對用的寫法：全形轉半形、+886 視同 0、拿掉空白與連字號、括號（SEC-03）
create function app.phone_digits(p_text text) returns text
language sql immutable set search_path = ''
as $$
  select regexp_replace(regexp_replace(normalize(coalesce(p_text, ''), NFKC), '\+\s*886[\s-]*', '0', 'g'), '[\s()-]', '', 'g')
$$;

-- 文字裡有沒有「這一個」信箱（整個相同才算，不比對片段）
create function app.has_email(p_text text, p_email text) returns boolean
language sql immutable set search_path = ''
as $$
  select exists (
    select 1 from regexp_matches(lower(coalesce(p_text, '')), '[a-z0-9._+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+', 'g') as x (m)
    where x.m[1] = lower(p_email))
$$;

-- 這家公司還沒查證成立的換窗口信提到的信箱；不管那封信有沒有歸戶都算（SEC-03）
create function app.pending_swap_email(p_client text, p_email text) returns boolean
language sql stable set search_path = ''
as $$
  select exists (
    select 1 from public.materials m
    where m.client_code = p_client and m.contact_change is not null and m.contact_decision is distinct from 'changed'
      and (m.contact_change -> 'emails') ? lower(p_email))
$$;

-- 這個信箱是不是「不能自己補進案件」：是還沒查證的新信箱，
-- 或在本案只出現在可疑信、還沒做可疑檢查的來信（寄件人或內文）（SEC-01、SEC-03）
create function app.tainted_email(p_case_id uuid, p_email text) returns boolean
language sql stable set search_path = ''
as $$
  with seen as (
    select m.suspicious or (m.kind = 'email' and m.screened_at is null) as bad, m.contact_change is null as no_swap
    from public.materials m
    where m.case_id = p_case_id and (lower(m.identity ->> 'email') = lower(p_email) or app.has_email(m.content ->> 'text', p_email))
  )
  select exists (select 1 from public.cases c where c.id = p_case_id and app.pending_swap_email(c.client_code, p_email))
    or (exists (select 1 from seen where bad) and not exists (select 1 from seen where not bad and no_swap))
$$;

-- 查證用的原電話（SEC-03）：換窗口信之前的素材裡有的號碼，或業務手動填、而且沒出現在換窗口信和之後素材的號碼
create function app.original_phone(p_case_id uuid) returns text
language sql stable set search_path = ''
as $$
  with first_change as (
    select m.material_date as d, coalesce(m.material_time, '00:00'::time) as t
    from public.materials m
    where m.case_id = p_case_id and m.contact_change is not null
    order by 1 nulls last, 2
    limit 1
  ),
  phones as (
    select r.version_no,
           r.field_values -> 'contact_phone' ->> 'value' as shown,
           substring(app.phone_digits(r.field_values -> 'contact_phone' ->> 'value') from '[0-9]{8,}') as digits,
           r.field_values -> 'contact_phone' ->> 'basis' as basis
    from public.requirement_versions r
    where r.case_id = p_case_id
  )
  select p.shown
  from phones p
  where p.digits is not null and (
    exists (
      select 1 from public.materials m
      where m.case_id = p_case_id and m.contact_change is null
        and position(p.digits in app.phone_digits(m.content ->> 'text')) > 0
        and (not exists (select 1 from first_change)
             or (m.material_date, coalesce(m.material_time, '00:00'::time)) < (select f.d, f.t from first_change f)))
    or (p.basis = 'manual' and not exists (
      select 1 from public.materials m, first_change f
      where m.case_id = p_case_id
        and (m.contact_change is not null or (m.material_date, coalesce(m.material_time, '00:00'::time)) >= (f.d, f.t))
        and position(p.digits in app.phone_digits(m.content ->> 'text')) > 0))
  )
  order by p.version_no desc
  limit 1
$$;

-- 這份素材的案件、目前身分是不是它在職的負責業務（PERM-03）；不是就拒絕。順便把素材鎖住
create function app.lock_owned_material(p_material_id uuid) returns public.materials
language plpgsql set search_path = ''
as $$
declare
  v_m public.materials;
begin
  select m.* into v_m from public.materials m
  where m.id = p_material_id and m.client_code = app.current_client_code()
  for update;
  if v_m.id is null or app.current_person_id() is null or app.current_system_role() not in ('sales', 'manager')
     then
    raise exception using errcode = '42501', message = '只有這個案件的負責業務能操作';
  end if;
  -- 連案件一起鎖住再看負責人：改派要等這裡做完，已經改派走的人按不了
  perform 1 from public.cases c
  where c.id = v_m.case_id and c.client_code = v_m.client_code and c.owner_person_id = app.current_person_id()
  for no key update;
  if not found then
    raise exception using errcode = '42501', message = '只有這個案件的負責業務能操作';
  end if;
  return v_m;
end $$;

-- ════════════════════════════════════════════════════════════════════
-- 3. 畫面呼叫的函式
-- ════════════════════════════════════════════════════════════════════

-- 查原電話：同公司的人都能看（業務主管要看得到，但不能按）
create function public.case_original_phone(p_case_id uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select app.original_phone(c.id) from public.cases c where c.id = p_case_id and c.client_code = app.current_client_code()
$$;

-- SEC-01：負責業務查看後標「已處理」。可疑記號留著，只是不再列待辦
create function public.mark_suspicious_handled(p_material_id uuid, p_memo text default null) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_m    public.materials := app.lock_owned_material(p_material_id);
  v_memo text := nullif(btrim(p_memo), '');
begin
  if not v_m.suspicious or v_m.suspicious_handled_at is not null then
    raise exception using errcode = '22023', message = '這封信不是待處理的可疑信，請重新整理';
  end if;
  if length(v_memo) > 500 then
    raise exception using errcode = '22023', message = '備註最多 500 字';
  end if;
  update public.materials set suspicious_handled_at = now(), suspicious_handled_by_person_id = app.current_person_id(), suspicious_handled_memo = v_memo
  where id = v_m.id;
  perform app.write_audit(v_m.client_code, v_m.case_id, 'materials', v_m.id, 'suspicious_handled', null, null,
    jsonb_build_object('file_name', v_m.file_name, 'memo', v_memo));
end $$;

-- SEC-03：用原電話向原窗口查證後，確認換窗口（changed）或不換（kept）
create function public.decide_contact_change(
  p_material_id uuid, p_decision text, p_new_email text, p_new_name text, p_checked_at timestamptz, p_result text
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_m      public.materials := app.lock_owned_material(p_material_id);
  v_case   public.cases;
  v_email  text := lower(nullif(btrim(p_new_email), ''));
  v_name   text := nullif(btrim(p_new_name), '');
  v_result text := nullif(btrim(p_result), '');
begin
  if v_m.contact_change is null or v_m.contact_decision is not null then
    raise exception using errcode = '22023', message = '這封信沒有待查證的換窗口要求，請重新整理';
  end if;
  if p_decision is null or p_decision not in ('changed', 'kept') then
    raise exception using errcode = '22023', message = '請選「確認換窗口」或「不換」';
  end if;
  if p_checked_at is null or v_result is null or length(v_result) > 500 then
    raise exception using errcode = '22023', message = '請填查證時間和查證結果（500 字以內）';
  end if;
  select * into v_case from public.cases c where c.id = v_m.case_id for update;
  if p_decision = 'changed' then
    if v_email is null or not coalesce((v_m.contact_change -> 'emails') ? v_email, false) then
      raise exception using errcode = '22023', message = '只能選信裡偵測到的信箱';
    end if;
    if app.original_phone(v_case.id) is null then
      raise exception using errcode = '22023', message = '找不到原窗口的電話，請先到需求單補上';
    end if;
    if length(v_name) > 50 or v_name ~ '[[:cntrl:]]' then
      raise exception using errcode = '22023', message = '窗口姓名最多 50 字，不能有換行';
    end if;
    update public.cases set contact_email = v_email, contact_name = coalesce(v_name, contact_name) where id = v_case.id;
  end if;
  update public.materials
  set contact_decision = p_decision, contact_method = '用原電話向原窗口查證', contact_checked_at = p_checked_at, contact_result = v_result,
      contact_decided_by_person_id = app.current_person_id(), contact_decided_at = now()
  where id = v_m.id;
  perform app.write_audit(v_m.client_code, v_m.case_id, 'materials', v_m.id, 'contact_decision',
    v_case.contact_email, case when p_decision = 'changed' then v_email else v_case.contact_email end,
    jsonb_build_object('decision', p_decision, 'checked_at', p_checked_at, 'result', v_result, 'file_name', v_m.file_name));
end $$;

-- ════════════════════════════════════════════════════════════════════
-- 4. 不能偷偷補信箱（R-9）：重建指定歸戶與存需求單，只加條件
-- ════════════════════════════════════════════════════════════════════
create or replace function public.resolve_material(
  p_material_id uuid, p_choice text, p_case_id uuid default null, p_customer_name text default null, p_contact_name text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_client  text := app.current_client_code();
  v_person  uuid := app.current_person_id();
  v_m       public.materials;
  v_case_id uuid;
  v_case_no text;
  v_name    text := btrim(p_customer_name);
begin
  if v_person is null or app.current_system_role() not in ('sales', 'manager') then
    raise exception using errcode = '42501', message = '只有業務和業務主管能指定歸戶';
  end if;
  perform 1 from public.clients c where c.code = v_client for no key update;  -- 和自動歸戶互相等，不會同時開案
  select * into v_m from public.materials m where m.id = p_material_id and m.client_code = v_client for update;
  if v_m.id is null then
    raise exception using errcode = '42501', message = '找不到這份素材';
  end if;
  if v_m.status <> 'identified' or v_m.assign_status is distinct from 'pending' then
    raise exception using errcode = '22023', message = '這份素材已經處理過了，請重新整理';
  end if;

  if p_choice = 'case' then
    select c.id, c.case_no into v_case_id, v_case_no from public.cases c
    where c.id = p_case_id and c.client_code = v_client and c.status not in ('已成交', '未成交結案');  -- 已結案的不重開（INT-09）
    if v_case_id is null then
      raise exception using errcode = '22023', message = '找不到這個進行中的案件，請重新選';
    end if;
    -- 案件還沒有信箱，而且是同一個人才補：姓名相同，或其中一邊只寫了姓和稱呼。已經有的不覆蓋（R-8、FUP-02、SEC-03）。
    -- 素材的信箱由程式讀（來信是寄件人，錄音與筆記是內文唯一的外部信箱），不是 AI 給的。
    -- 可疑信、換窗口信、還沒查過的舊信不能補信箱（SEC-01、SEC-03；步驟 8 R-9）
    update public.cases c set contact_email = v_m.identity ->> 'email'
    where c.id = v_case_id and c.contact_email is null and c.contact_name ~ '^[一-鿿]'
      and not v_m.suspicious and v_m.contact_change is null and (v_m.kind <> 'email' or v_m.screened_at is not null)
      and not app.tainted_email(v_case_id, v_m.identity ->> 'email')
      and exists (
        select 1 from (select app.bare_name(c.contact_name) as a, app.bare_name(coalesce(v_m.identity ->> 'contact', v_m.content -> 'from' ->> 'name')) as b) n
        where n.a <> '' and (n.a = n.b or (left(n.a, 1) = left(n.b, 1) and 1 in (length(n.a), length(n.b))))
      );
  elsif p_choice = 'new' then
    if coalesce(v_name, '') = '' or coalesce(btrim(p_contact_name), '') = '' then
      raise exception using errcode = '22023', message = '開新案要填客戶公司和窗口姓名';
    end if;
    if length(v_name) > 100 or length(p_contact_name) > 50 or v_name || p_contact_name ~ '[[:cntrl:]]' then  -- 會放進信件主旨
      raise exception using errcode = '22023', message = '公司最多 100 字、窗口最多 50 字，不能有換行';
    end if;
    v_name := coalesce((select a.canonical_name from public.company_aliases a where a.client_code = v_client and a.alias = v_name), v_name);
    v_case_id := gen_random_uuid();
    -- 信箱只用程式從素材讀到的，不採用前端傳的值（FUP-02、INV-4）
    v_case_no := app.open_case(v_client, v_case_id, v_name, btrim(p_contact_name),
      case when v_m.contact_change is null and (v_m.kind <> 'email' or v_m.screened_at is not null)
        and not app.pending_swap_email(v_client, v_m.identity ->> 'email') then v_m.identity ->> 'email' end,
      v_m.material_date, null);  -- 換窗口信、待查證的新信箱、還沒查過的舊信開的新案，信箱留空（R-9）
  elsif p_choice is distinct from 'not_ours' then
    raise exception using errcode = '22023', message = '請選歸到哪裡';
  end if;

  update public.materials m
  set status = case when v_case_id is null then 'skipped' else 'done' end,
      skip_reason = case when v_case_id is null then 'not_ours' end,
      assign_status = 'assigned', case_id = v_case_id, assigned_by_person_id = v_person, assigned_at = now()
  where m.id = v_m.id;
  perform app.write_audit(v_client, v_case_id, 'materials', v_m.id, 'assign_material', null, v_case_no,
    jsonb_build_object('choice', p_choice, 'file_name', v_m.file_name));
  return jsonb_build_object('case_no', v_case_no);
end $$;

create or replace function public.save_requirement_version(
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
  -- SEC-01、SEC-03（步驟 8 R-9）：只來自可疑信、沒查過的舊信，或還沒查證成立的新信箱，不能補進案件
  if v_email is not null and app.tainted_email(v_case.id, v_email) then
    v_email := null;
  end if;
  update public.cases c set
    status = case when c.status in ('進行中', '待補資料') then case v_lead when 'lead' then '進行中' else '待補資料' end else c.status end,
    contact_email = case when coalesce(btrim(c.contact_email), '') = '' and v_email is not null then v_email else c.contact_email end
  where c.id = v_case.id;

  return jsonb_build_object('created', true, 'version_id', v_id, 'version_no', v_no, 'status', 'pending');
end $$;

-- 新函式預設任何人都能執行，全部收回，再逐一開放（PERM-02）
revoke all on function app.phone_digits(text), app.has_email(text, text), app.pending_swap_email(text, text), app.tainted_email(uuid, text), app.original_phone(uuid), app.lock_owned_material(uuid) from public, anon, authenticated;
revoke all on function public.case_original_phone(uuid), public.mark_suspicious_handled(uuid, text), public.decide_contact_change(uuid, text, text, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.case_original_phone(uuid), public.mark_suspicious_handled(uuid, text), public.decide_contact_change(uuid, text, text, text, timestamptz, text) to authenticated;
