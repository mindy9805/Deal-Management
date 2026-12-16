-- 步驟 1（1-a）列級權限、前端函式、檔案儲存區
-- 規則：PERM-01～PERM-04、NFR-05、CORE-02、DEMO-01、DEMO-02、STG-06、INT-11、TECH-02、TECH-03
-- 設計：A-022／A-023（design.md「列級權限」「登入與身分切換」「檔案儲存區」）
-- 資料隔離靠資料庫，不只靠程式判斷（PERM-02、TECH-02）。

-- ════════════════════════════════════════════════════════════════════
-- 每張表都開列級權限（沒有規則＝什麼都讀不到、寫不了）
-- ════════════════════════════════════════════════════════════════════

alter table public.clients               enable row level security;
alter table public.people                enable row level security;
alter table public.demo_accounts         enable row level security;
alter table public.demo_sessions         enable row level security;
alter table public.system_settings       enable row level security;
alter table public.client_settings       enable row level security;
alter table public.approval_thresholds   enable row level security;
alter table public.company_aliases       enable row level security;
alter table public.holidays              enable row level security;
alter table public.holiday_confirmations enable row level security;
alter table public.client_holidays       enable row level security;
alter table public.industry_configs      enable row level security;
alter table public.material_batches      enable row level security;
alter table public.materials             enable row level security;
alter table public.cases                 enable row level security;
alter table public.requirement_versions  enable row level security;
alter table public.conflicts             enable row level security;
alter table public.followups             enable row level security;
alter table public.calc_results          enable row level security;
alter table public.quotes                enable row level security;
alter table public.approvals             enable row level security;
alter table public.audit_logs            enable row level security;
alter table public.mail_logs             enable row level security;
alter table public.inbound_mails         enable row level security;
alter table public.ai_cache              enable row level security;
alter table public.weekly_reports        enable row level security;

-- ════════════════════════════════════════════════════════════════════
-- 表的權限（列級權限之外的第二層）
-- ════════════════════════════════════════════════════════════════════

-- 還沒登入（anon）不能碰任何表；只能呼叫 can_sign_in()
-- 注意：之後新建的表，Supabase 預設又會給 anon 權限，所以新表一定要開列級權限（測試會檢查）
revoke all on all tables in schema public from anon;
revoke truncate, references, trigger on all tables in schema public from authenticated;

-- 前端不能直接寫：試用客戶、全系統設定、官方假日表、產業設定檔版本、異動紀錄
revoke insert, update, delete on
  public.clients, public.system_settings, public.holidays, public.industry_configs, public.audit_logs
  from authenticated;

-- 展示帳號清單與身分紀錄：前端完全不能直接讀寫，只透過下面的函式（DEMO-02）
revoke all on public.demo_accounts, public.demo_sessions from authenticated;

-- ════════════════════════════════════════════════════════════════════
-- 讀取規則：只回目前身分所屬試用客戶的列（PERM-02、NFR-05、DEMO-02）
-- 寫成 (select app.…()) 讓資料庫每次查詢只算一次
-- ════════════════════════════════════════════════════════════════════

-- 業務資料表 14 張：只讀。寫入規則由各步驟負責人用新的 migration 加（多半走後端函式）
create policy material_batches_read on public.material_batches for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy materials_read on public.materials for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy cases_read on public.cases for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy requirement_versions_read on public.requirement_versions for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy conflicts_read on public.conflicts for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy followups_read on public.followups for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy calc_results_read on public.calc_results for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy quotes_read on public.quotes for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy approvals_read on public.approvals for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy audit_logs_read on public.audit_logs for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy mail_logs_read on public.mail_logs for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy inbound_mails_read on public.inbound_mails for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy ai_cache_read on public.ai_cache for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy weekly_reports_read on public.weekly_reports for select to authenticated
  using (client_code = (select app.current_client_code()));

-- 試用客戶：只有自己公司那一列
create policy clients_read on public.clients for select to authenticated
  using (code = (select app.current_client_code()));

-- 產業設定檔版本：同公司可讀；匯入與覆核走後端函式（1-d）
create policy industry_configs_read on public.industry_configs for select to authenticated
  using (client_code = (select app.current_client_code()));

-- 官方假日表、全系統設定：有身分就能讀（三家共用）
create policy holidays_read on public.holidays for select to authenticated
  using ((select app.current_person_id()) is not null);
create policy system_settings_read on public.system_settings for select to authenticated
  using ((select app.current_person_id()) is not null);

-- ════════════════════════════════════════════════════════════════════
-- 設定的寫入規則（PERM-04；R-9；INV-9）
-- ════════════════════════════════════════════════════════════════════

-- 人員：同公司可讀；業務主管、總經理可以新增、修改同公司人員（刪除改成停用，不開放刪除）
-- 誰能改哪一列再由觸發器 app.guard_people_gm() 細分：總經理列歸總經理，其他人歸業務主管（PERM-04；A-024）
create policy people_read on public.people for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy people_insert_manager_gm on public.people for insert to authenticated
  with check (client_code = (select app.current_client_code())
              and (select app.current_system_role()) in ('manager', 'gm'));
create policy people_update_manager_gm on public.people for update to authenticated
  using (client_code = (select app.current_client_code())
         and (select app.current_system_role()) in ('manager', 'gm'))
  with check (client_code = (select app.current_client_code()));

-- 公司別名：業務主管新增、修改、刪除
create policy company_aliases_read on public.company_aliases for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy company_aliases_insert_manager on public.company_aliases for insert to authenticated
  with check (client_code = (select app.current_client_code())
              and (select app.current_system_role()) = 'manager');
create policy company_aliases_update_manager on public.company_aliases for update to authenticated
  using (client_code = (select app.current_client_code())
         and (select app.current_system_role()) = 'manager')
  with check (client_code = (select app.current_client_code()));
create policy company_aliases_delete_manager on public.company_aliases for delete to authenticated
  using (client_code = (select app.current_client_code())
         and (select app.current_system_role()) = 'manager');

-- 自訂放假日：業務主管新增、修改、刪除（FUP-05）
create policy client_holidays_read on public.client_holidays for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy client_holidays_insert_manager on public.client_holidays for insert to authenticated
  with check (client_code = (select app.current_client_code())
              and (select app.current_system_role()) = 'manager');
create policy client_holidays_update_manager on public.client_holidays for update to authenticated
  using (client_code = (select app.current_client_code())
         and (select app.current_system_role()) = 'manager')
  with check (client_code = (select app.current_client_code()));
create policy client_holidays_delete_manager on public.client_holidays for delete to authenticated
  using (client_code = (select app.current_client_code())
         and (select app.current_system_role()) = 'manager');

-- 假日表確認：業務主管新增（FUP-05）
create policy holiday_confirmations_read on public.holiday_confirmations for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy holiday_confirmations_insert_manager on public.holiday_confirmations for insert to authenticated
  with check (client_code = (select app.current_client_code())
              and (select app.current_system_role()) = 'manager');

-- 各家設定：業務主管修改（FLOW-03、RPT-01）
create policy client_settings_read on public.client_settings for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy client_settings_update_manager on public.client_settings for update to authenticated
  using (client_code = (select app.current_client_code())
         and (select app.current_system_role()) = 'manager')
  with check (client_code = (select app.current_client_code()));

-- 核准門檻：只有同公司總經理能改（APV-02、PERM-04）
create policy approval_thresholds_read on public.approval_thresholds for select to authenticated
  using (client_code = (select app.current_client_code()));
create policy approval_thresholds_update_gm on public.approval_thresholds for update to authenticated
  using (client_code = (select app.current_client_code())
         and (select app.current_system_role()) = 'gm')
  with check (client_code = (select app.current_client_code()));

-- ════════════════════════════════════════════════════════════════════
-- 給前端呼叫的五個函式（前端用 supabase.rpc() 呼叫）
-- ════════════════════════════════════════════════════════════════════

-- 登入前比對名單：只回是或否（R-1、CORE-02；Q-022-7）。真正的防線是上面的列級權限
create function public.can_sign_in(p_email text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    exists (select 1 from public.people p where p.email = lower(btrim(p_email)) and p.active)
    or exists (select 1 from public.demo_accounts d where d.email = lower(btrim(p_email))),
    false)
$$;

-- 目前是誰：頁首與路由用（DEMO-02、PERM-01）
create function public.whoami() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_demo   boolean := app.is_demo_login();
  v_person public.people;
  v_client public.clients;
begin
  select * into v_person from public.people p where p.id = app.current_person_id();
  if v_person.id is not null then
    select * into v_client from public.clients c where c.code = v_person.client_code;
  end if;
  return jsonb_build_object(
    'kind', case when v_demo then 'demo' when v_person.id is not null then 'person' else 'none' end,
    'login_email', app.login_email(),
    'person', case when v_person.id is null then null
                   else jsonb_build_object('id', v_person.id, 'name', v_person.name, 'title', v_person.title) end,
    'client', case when v_client.code is null then null
                   else jsonb_build_object('code', v_client.code, 'name', v_client.name,
                                           'short_name', v_client.short_name) end,
    'role', v_person.system_role,
    'switch_enabled', v_demo
  );
end $$;

-- 身分切換清單：只有展示帳號（DEMO-02）
create function public.list_switchable_people()
returns table (id uuid, name text, title text, system_role text, client_code text, client_name text)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  if not app.is_demo_login() then
    raise exception using errcode = '42501', message = '只有展示帳號能切換身分（DEMO-02）';
  end if;
  return query
    select p.id, p.name, p.title, p.system_role, p.client_code, c.name
    from public.people p
    join public.clients c on c.code = p.client_code
    where p.active
    order by p.client_code, p.system_role, p.name;
end $$;

-- 切換身分：只有展示帳號、而且身分切換開著；每次切換寫一筆異動紀錄（DEMO-02、INV-3）
create function public.switch_identity(p_person_id uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_old    uuid;
  v_person public.people;
begin
  if auth.uid() is null or not app.is_demo_login() then
    raise exception using errcode = '42501',
      message = '只有展示帳號能切換身分，而且系統設定的身分切換要開著（DEMO-02）';
  end if;

  select * into v_person from public.people p where p.id = p_person_id and p.active;
  if v_person.id is null then
    raise exception using errcode = '22023', message = '找不到這位在職人員';
  end if;

  select s.person_id into v_old from public.demo_sessions s where s.user_id = auth.uid();

  insert into public.demo_sessions (user_id, person_id, switched_at)
  values (auth.uid(), p_person_id, now())
  on conflict (user_id) do update
    set person_id = excluded.person_id, switched_at = excluded.switched_at;

  perform app.write_audit(v_person.client_code, null, 'demo_sessions', auth.uid(), 'switch_identity',
    v_old::text, p_person_id::text, null);

  return public.whoami();
end $$;

-- 補登系統外的人工操作（STG-06）：負責業務或同公司業務主管；寫一筆 manual 異動紀錄
create function public.record_manual_action(p_case_id uuid, p_content text, p_done_at timestamptz)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_case public.cases;
begin
  if app.current_person_id() is null then
    raise exception using errcode = '42501', message = '沒有身分，不能補登';
  end if;

  select * into v_case from public.cases c
  where c.id = p_case_id and c.client_code = app.current_client_code();
  if v_case.id is null then
    raise exception using errcode = '42501', message = '找不到這個案件，或不是你公司的案件';
  end if;

  -- 負責業務的判斷一律用 app.is_case_owner()（R-13、PERM-03）
  if not (app.is_case_owner(p_case_id) or app.current_system_role() = 'manager') then
    raise exception using errcode = '42501', message = '只有負責業務或同公司業務主管能補登（STG-06）';
  end if;

  if p_content is null or btrim(p_content) = '' then
    raise exception using errcode = '22023', message = '補登內容不能空白';
  end if;

  return app.write_audit(v_case.client_code, v_case.id, 'cases', v_case.id, 'manual', null, null,
    jsonb_build_object('content', btrim(p_content), 'done_at', coalesce(p_done_at, now())));
end $$;

revoke all on function
  public.can_sign_in(text),
  public.whoami(),
  public.list_switchable_people(),
  public.switch_identity(uuid),
  public.record_manual_action(uuid, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.can_sign_in(text) to anon, authenticated;
grant execute on function
  public.whoami(),
  public.list_switchable_people(),
  public.switch_identity(uuid),
  public.record_manual_action(uuid, text, timestamptz)
  to authenticated;

-- 新加的 app 函式預設任何人都能執行，這裡收回（只留給列級權限要用的）
revoke all on all functions in schema app from public;
grant execute on function
  app.current_person_id(), app.current_client_code(), app.current_system_role(), app.is_case_owner(uuid)
  to authenticated, service_role;
grant execute on function app.write_audit(text, uuid, text, uuid, text, text, text, jsonb) to service_role;

-- ════════════════════════════════════════════════════════════════════
-- 檔案儲存區（INT-11；PERM-02）
-- ════════════════════════════════════════════════════════════════════

-- materials：素材，只有後端用管理金鑰寫，不開放任何使用者讀寫（INT-11）
-- quotes：報價單檔，路徑 <client_code>/<case_no>/<版本>/…；登入者只能讀自己公司的
insert into storage.buckets (id, name, public) values
  ('materials', 'materials', false),
  ('quotes', 'quotes', false)
on conflict (id) do nothing;

create policy quotes_read_own_client on storage.objects for select to authenticated
  using (bucket_id = 'quotes'
         and (storage.foldername(name))[1] = (select app.current_client_code()));
