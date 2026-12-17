-- 步驟 2 里程碑 2-b：排除雜訊、歸戶、開新案、業務指定歸戶
-- 規則：INT-02～INT-06、INT-09、STG-01、STG-03、FUP-02、SEC-03、PERM-02、PERM-03、DEMO-02、NFR-01；設計 A-072 R-4、R-7～R-10、R-12
-- 只加欄位與函式，不動已有的資料；登入者仍然不能直接寫素材與案件。比對規則在後端函式 material-import/match.js，這裡只負責一次寫完。

alter table public.materials
  add column dedupe_key            text,   -- 同一封信的指紋：原寄件者＋原時間＋原主旨＋內文（INT-02）
  add column duplicate_of          uuid references public.materials (id),  -- 和哪一份相同
  add column assign_reason         jsonb,  -- 為什麼沒有自動歸戶 {code, message, candidates}（INT-04）
  add column assigned_by_person_id uuid references public.people (id),     -- 業務指定歸戶：誰
  add column assigned_at           timestamptz;                            -- 什麼時候
create index materials_dedupe on public.materials (client_code, dedupe_key) where dedupe_key is not null;
comment on column public.materials.skip_reason is 'newsletter 電子報、auto_reply 自動回覆、duplicate 重複轉寄（INT-02）、not_ours 業務標記不是本公司的素材';

-- 這家有沒有「既有案件」要先匯入（INT-05、STG-05）。有的話，匯入之前不開新案：
-- 先開會搶走追蹤表的編號，之後匯入遇到相同編號會略過，那筆既有案件就不見了。
-- 預設有；沒有追蹤表的公司改成 false（由部署負責人在資料庫設定）
alter table public.clients add column has_legacy_cases boolean not null default true;
comment on column public.clients.has_legacy_cases is '有既有案件要先匯入才能歸戶（INT-05、STG-05）';

-- 窗口姓名去掉稱呼：「陳小姐」→ 陳。和 match.js 的 TITLE 相同
create function app.bare_name(p_name text) returns text
language sql immutable set search_path = ''
as $$
  select regexp_replace(regexp_replace(normalize(p_name, NFKC), '\s', '', 'g'), '(先生|小姐|女士|太太|老師|經理|主任|老闆|店長|總監|助理)$', '')
$$;

-- 開一件新案並給編號：公司代碼-年月-三碼流水，接在同月最大號之後（R-8、R-9）。
-- 呼叫前要先鎖住該家的 clients 那一列，兩邊同時開案才不會重號
create function app.open_case(
  p_client_code text, p_id uuid, p_customer_name text, p_contact_name text, p_contact_email text, p_first_date date, p_note text
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_prefix text := p_client_code || '-' || to_char(p_first_date, 'YYMM') || '-';
  v_no     text;
  v_today  date := (select s.base_date from public.system_settings s where s.id = 1);  -- 建立日用基準日（CORE-05）
begin
  if exists (select 1 from public.clients k where k.code = p_client_code and k.has_legacy_cases)
     and not exists (select 1 from public.cases c where c.client_code = p_client_code and c.is_imported) then
    raise exception using errcode = '55000', message = '這家公司的既有案件還沒匯入，先匯入才能開新案';
  end if;
  if p_first_date is null then
    raise exception using errcode = '22023', message = '素材沒有日期，不能開新案';
  end if;
  select v_prefix || lpad((coalesce(max(substr(c.case_no, length(v_prefix) + 1)::int), 0) + 1)::text, 3, '0') into v_no
  from public.cases c
  where c.client_code = p_client_code and c.case_no ~ ('^' || v_prefix || '[0-9]{1,6}$');

  -- 階段、狀態用預設值「可行性評估」「進行中」；負責業務留空＝待指派（STG-01、FUP-02）
  insert into public.cases (id, client_code, case_no, customer_name, contact_name, contact_email, note, created_on, last_updated_on, industry_config_id)
  values (p_id, p_client_code, v_no, p_customer_name, p_contact_name, p_contact_email, p_note, v_today, v_today,
    -- 當時生效的產業設定版本（NFR-01）；還沒匯入設定檔時是空的
    (select i.id from public.industry_configs i join public.clients k on k.code = i.client_code
     where i.client_code = p_client_code and i.status = 'active' and i.config_name = regexp_replace(k.config_file, '\.xlsx$', '', 'i')));
  return v_no;
end $$;

-- 寫入一次比對的結果（只給後端）。整個函式是一個交易：失敗就全部不寫。
-- 回 false：讀完資料之後，案件或素材被別人改過，後端要重讀再比對（TECH-03、INV-6）
create function public.save_intake_matches(p_client_code text, p_seen_cases int, p_plan jsonb) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
begin
  perform 1 from public.clients c where c.code = p_client_code for no key update;  -- 同一家一次只有一個在寫
  if (select count(*) from public.cases c where c.client_code = p_client_code) <> p_seen_cases then
    return false;
  end if;
  -- 每一份都要還沒定案：還在等歸戶，或還沒記到備註的自動回覆。業務處理過的不會被改掉（AC-13）
  if exists (
    select 1
    from (select (x ->> 'id')::uuid as id from jsonb_array_elements(p_plan -> 'materials') x
          union all select (x ->> 'material_id')::uuid from jsonb_array_elements(p_plan -> 'notes') x) want
    left join public.materials m on m.id = want.id and m.client_code = p_client_code and m.case_id is null
      and ((m.status = 'identified' and coalesce(m.assign_status, 'pending') = 'pending') or (m.status = 'skipped' and m.skip_reason = 'auto_reply'))
    where m.id is null
  ) then
    return false;
  end if;
  -- 比對之後案件剛好結案：也要重讀（INT-09）
  if exists (
    select 1 from jsonb_array_elements((p_plan -> 'materials') || (p_plan -> 'notes')) x
    join public.cases c on c.id = (x ->> 'case_id')::uuid
    where c.client_code = p_client_code and c.status in ('已成交', '未成交結案')
  ) then
    return false;
  end if;

  for r in select x from jsonb_array_elements(p_plan -> 'cases') with ordinality t(x, n) order by n loop
    perform app.open_case(p_client_code, (r.x ->> 'id')::uuid, r.x ->> 'customer_name', r.x ->> 'contact_name', r.x ->> 'contact_email', (r.x ->> 'first_date')::date, r.x ->> 'note');
  end loop;

  update public.materials m
  set status = x.status, assign_status = x.assign_status, assign_reason = x.assign_reason,
      skip_reason = x.skip_reason, duplicate_of = x.duplicate_of, case_id = x.case_id
  from jsonb_to_recordset(p_plan -> 'materials') as x(id uuid, status text, assign_status text, assign_reason jsonb, skip_reason text, duplicate_of uuid, case_id uuid)
  where m.id = x.id and m.client_code = p_client_code;

  -- 窗口信箱只在空白時補，不覆蓋（SEC-03、FUP-02）
  update public.cases c set contact_email = x.email
  from jsonb_to_recordset(p_plan -> 'emails') as x(case_id uuid, email text)
  where c.id = x.case_id and c.client_code = p_client_code and c.contact_email is null;

  -- 自動回覆只加備註；狀態、追問、回覆日都不動，逾期照算（INT-03）
  for r in select x from jsonb_array_elements(p_plan -> 'notes') with ordinality t(x, n) order by n loop
    update public.cases c set note = concat_ws(E'\n\n', nullif(c.note, ''), r.x ->> 'text')
    where c.id = (r.x ->> 'case_id')::uuid and c.client_code = p_client_code;
    update public.materials m set case_id = (r.x ->> 'case_id')::uuid
    where m.id = (r.x ->> 'material_id')::uuid and m.client_code = p_client_code;
  end loop;
  return true;
end $$;

-- 業務指定歸戶（確認點，INT-04、FLOW-01）：同公司的業務、業務主管。
-- p_choice：case 歸到現有案件、new 開新案、not_ours 不是本公司的素材。回 { case_no }
create function public.resolve_material(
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
    -- 素材的信箱由程式讀（來信是寄件人，錄音與筆記是內文唯一的外部信箱），不是 AI 給的。步驟 8 有可疑信之後，可疑信不能補（SEC-01）
    update public.cases c set contact_email = v_m.identity ->> 'email'
    where c.id = v_case_id and c.contact_email is null and c.contact_name ~ '^[一-鿿]'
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
    v_case_no := app.open_case(v_client, v_case_id, v_name, btrim(p_contact_name), v_m.identity ->> 'email', v_m.material_date, null);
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

-- 新函式預設任何人都能執行，全部收回，再逐一開放（PERM-02）
revoke all on function app.bare_name(text), app.open_case(text, uuid, text, text, text, date, text) from public, anon, authenticated;
revoke all on function public.save_intake_matches(text, int, jsonb), public.resolve_material(uuid, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.save_intake_matches(text, int, jsonb) to service_role;
grant execute on function public.resolve_material(uuid, text, uuid, text, text) to authenticated;
