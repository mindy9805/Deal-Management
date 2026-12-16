-- 步驟 1（1-a）設定類資料表（12 張）與「目前是誰」的判斷函式
-- 規則：CORE-01、CORE-02、CORE-05、CORE-07、PERM-01～PERM-04、DEMO-01、DEMO-02、
--       APV-02、FLOW-03、RPT-01、EXT-01、FUP-05、INT-04、INT-06、CALC-04、NFR-01、NFR-04
-- 設計：A-022／A-023（.agentflow/artifacts/A-022/design.md「資料庫結構」「列級權限」「設定資料表」）
-- 之後要加欄位：用新的 migration「只加不改」，不改這個檔案。

-- 不對外開放的 schema：判斷函式與觸發器函式放這裡（不在 API 的 schemas 清單裡）
create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to authenticated, service_role;

-- ════════════════════════════════════════════════════════════════════
-- 設定類 12 張
-- ════════════════════════════════════════════════════════════════════

-- 1. 試用客戶（「客戶」分頁；INT-06、CORE-01）
create table public.clients (
  code        text primary key check (code ~ '^[A-Z0-9]{2,10}$'),  -- 客戶代碼，也用在檔案路徑
  name        text not null,                                         -- 公司名稱
  short_name  text,                                                  -- 簡稱（手機頁首用）
  industry    text not null,   -- 產業：只顯示，程式不拿來判斷（CORE-01）
  config_file text not null,   -- 產業設定檔檔名：決定這家用哪份設定（CORE-01）
  domain      text not null,   -- 信箱網域：判斷信件屬於哪家（INT-06）
  created_at  timestamptz not null default now()
);
comment on table public.clients is '試用客戶（INT-06、CORE-01）';

-- 2. 人員（「人員」分頁；CORE-02、CORE-07、PERM-01）
create table public.people (
  id                   uuid primary key default gen_random_uuid(),
  client_code          text not null references public.clients (code),
  name                 text not null,
  title                text,                                                         -- 職稱，自由填寫
  system_role          text not null check (system_role in ('sales', 'manager', 'gm')), -- PERM-01
  email                text not null unique,                                         -- 登入帳號，存小寫
  active               boolean not null default true,                                -- 刪除改成停用（CORE-07）
  updated_at           timestamptz,
  updated_by_person_id uuid references public.people (id),
  created_at           timestamptz not null default now(),
  unique (id, client_code)
);
comment on table public.people is '人員名單（CORE-02、CORE-07、PERM-01）';

-- 3. 展示帳號（DEMO-02）：組內在後台加，不進 repo
create table public.demo_accounts (
  email      text primary key,
  note       text,
  created_at timestamptz not null default now()
);
comment on table public.demo_accounts is '展示帳號（DEMO-02）：值由組內在後台加，不進 repo';

-- 4. 展示帳號目前的身分（DEMO-02）：只能透過 switch_identity() 改
create table public.demo_sessions (
  user_id     uuid primary key,                                   -- 登入帳號（auth.uid()）
  person_id   uuid not null references public.people (id),
  switched_at timestamptz not null default now()
);
comment on table public.demo_sessions is '展示帳號目前切換到的人員（DEMO-02）';

-- 5. 全系統設定（單列；組內在 Supabase 後台改，W10 唯讀；PRD 0.2）
create table public.system_settings (
  id                           int primary key default 1 check (id = 1),
  base_date                    date not null default '2026-10-14',             -- CORE-05
  test_mode                    boolean not null default true check (test_mode), -- DEMO-01、NFR-04：不能關
  test_mailbox                 text,                                           -- DEMO-01：組內在後台填，不進 repo
  identity_switch_enabled      boolean not null default true,                  -- DEMO-02：正式導入時改 false
  reply_fetch_interval_minutes int not null default 60
                               check (reply_fetch_interval_minutes > 0),       -- EXT-01
  created_at                   timestamptz not null default now()
);
comment on table public.system_settings is '全系統設定（PRD 0.2、CORE-05、DEMO-01、DEMO-02、EXT-01）';
insert into public.system_settings (id) values (1);

-- 6. 各家設定（業務主管在 W10 改；PRD 0.2）
create table public.client_settings (
  client_code           text primary key references public.clients (code),
  followup_send_mode    text not null default 'preview'
                        check (followup_send_mode in ('preview', 'auto')),      -- FLOW-03
  weekly_report_weekday int not null default 3
                        check (weekly_report_weekday between 1 and 7),          -- RPT-01：1＝週一…7＝週日
  updated_at            timestamptz,
  updated_by_person_id  uuid references public.people (id),
  created_at            timestamptz not null default now()
);
comment on table public.client_settings is '各家設定（FLOW-03、RPT-01）';

-- 7. 核准門檻（總經理在 W10 改；APV-02）
create table public.approval_thresholds (
  client_code          text primary key references public.clients (code),
  margin_min           numeric not null default 0.15
                       check (margin_min >= 0 and margin_min <= 1),  -- 毛利率低於它加總經理（用未四捨五入值比）
  gross_limit          bigint not null default 2000000
                       check (gross_limit > 0),                      -- 含稅總價大於等於它加總經理（APV-03）
  updated_at           timestamptz,
  updated_by_person_id uuid references public.people (id),
  created_at           timestamptz not null default now()
);
comment on table public.approval_thresholds is '核准門檻（APV-02、APV-03）';

-- 8. 公司別名（INT-04）
create table public.company_aliases (
  id             uuid primary key default gen_random_uuid(),
  client_code    text not null references public.clients (code),
  canonical_name text not null,
  alias          text not null,
  created_at     timestamptz not null default now(),
  unique (client_code, alias)
);
comment on table public.company_aliases is '公司別名（INT-04）';

-- 9. 官方假日表（FUP-05）：三家共用，所以沒有 client_code；只有後端能寫
create table public.holidays (
  date        date primary key,
  weekday     text,
  is_holiday  smallint not null check (is_holiday in (0, 2)),  -- 官方值：2＝放假、0＝上班
  note        text,
  source_year int,
  imported_at timestamptz,
  created_at  timestamptz not null default now()
);
comment on table public.holidays is '官方假日表（FUP-05），三家共用';

-- 10. 假日表確認（FUP-05）
create table public.holiday_confirmations (
  client_code            text not null references public.clients (code),
  year                   int not null,
  confirmed_by_person_id uuid references public.people (id),
  confirmed_at           timestamptz not null default now(),
  created_at             timestamptz not null default now(),
  primary key (client_code, year)
);
comment on table public.holiday_confirmations is '各家確認過的假日表年度（FUP-05）';

-- 11. 自訂放假日（FUP-05）
create table public.client_holidays (
  id          uuid primary key default gen_random_uuid(),
  client_code text not null references public.clients (code),
  date        date not null,
  note        text,
  created_at  timestamptz not null default now(),
  unique (client_code, date)
);
comment on table public.client_holidays is '各家自訂放假日（FUP-05）';

-- 12. 產業設定檔版本（CORE-01、CALC-04、PERM-04）：匯入與覆核走後端函式（1-d）
create table public.industry_configs (
  id                    uuid primary key default gen_random_uuid(),
  client_code           text not null references public.clients (code),
  config_name           text not null,   -- 檔名去掉 .xlsx，對應 clients.config_file
  version_no            int not null,
  status                text not null
                        check (status in ('active', 'pending_review', 'rejected', 'superseded', 'failed')),
  content               jsonb,           -- 七個分頁轉成的結構；沒過檢查時為空
  check_result          jsonb,           -- 錯誤列成 [{sheet, row, field, reason, suggestion}]
  param_changes         jsonb,           -- 和生效版比，變動的試算參數 [{code, old, new}]
  file_name             text,
  file_sha256           text,
  imported_by_person_id uuid references public.people (id),
  imported_at           timestamptz not null default now(),
  reviewed_by_person_id uuid references public.people (id),
  reviewed_at           timestamptz,
  review_note           text,
  created_at            timestamptz not null default now(),
  unique (client_code, config_name, version_no),
  unique (id, client_code)
);
comment on table public.industry_configs is '產業設定檔版本（CORE-01、CALC-04、PERM-04）';
-- 同一家、同一份設定，同時只能有一個生效版（NFR-01）
create unique index industry_configs_one_active
  on public.industry_configs (client_code, config_name) where status = 'active';

-- ════════════════════════════════════════════════════════════════════
-- 「目前是誰」的判斷函式（PERM-02、DEMO-02；R-3）
-- 都用 security definer、固定 search_path，避免被換掉；結果是空時什麼都讀不到
-- ════════════════════════════════════════════════════════════════════

-- 登入信箱（小寫、去空白）
create function app.login_email() returns text
language sql stable security definer set search_path = ''
as $$
  select nullif(lower(btrim(auth.jwt() ->> 'email')), '')
$$;

-- 登入的是展示帳號，而且身分切換開著（DEMO-02）
create function app.is_demo_login() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.demo_accounts d where d.email = app.login_email())
     and coalesce((select s.identity_switch_enabled from public.system_settings s where s.id = 1), false)
$$;

-- 目前身分（人員代碼）：展示帳號＝目前切換的人員；一般帳號＝信箱對到的在職人員（PERM-02、DEMO-02）
create function app.current_person_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select case
    when exists (select 1 from public.demo_accounts d where d.email = app.login_email()) then (
      select s.person_id
      from public.demo_sessions s
      join public.people p on p.id = s.person_id and p.active
      join public.system_settings ss on ss.id = 1 and ss.identity_switch_enabled
      where s.user_id = auth.uid()
    )
    else (
      select p.id from public.people p
      where p.email = app.login_email() and p.active
    )
  end
$$;

-- 目前身分所屬的試用客戶（PERM-02）
create function app.current_client_code() returns text
language sql stable security definer set search_path = ''
as $$
  select p.client_code from public.people p where p.id = app.current_person_id()
$$;

-- 目前身分的系統角色（PERM-01）。不叫 current_role：那是 PostgreSQL 的保留字
create function app.current_system_role() returns text
language sql stable security definer set search_path = ''
as $$
  select p.system_role from public.people p where p.id = app.current_person_id()
$$;

revoke all on all functions in schema app from public;
grant execute on function
  app.current_person_id(), app.current_client_code(), app.current_system_role()
  to authenticated, service_role;

-- ════════════════════════════════════════════════════════════════════
-- 設定類的觸發器
-- ════════════════════════════════════════════════════════════════════

-- 信箱一律存小寫、去空白；人員與展示帳號的信箱不能重複（CORE-02、DEMO-02）
create function app.normalize_email() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  new.email := lower(btrim(new.email));
  if tg_table_name = 'people' then
    if exists (select 1 from public.demo_accounts d where d.email = new.email) then
      raise exception using errcode = '23505', message = '這個信箱和展示帳號重複';
    end if;
  else
    if exists (select 1 from public.people p where p.email = new.email) then
      raise exception using errcode = '23505', message = '這個信箱已經在人員名單裡';
    end if;
  end if;
  return new;
end $$;

create trigger people_normalize_email
  before insert or update of email on public.people
  for each row execute function app.normalize_email();
create trigger demo_accounts_normalize_email
  before insert or update of email on public.demo_accounts
  for each row execute function app.normalize_email();

-- 新增試用客戶時，自動建各家設定與核准門檻的預設值（PERM-04、APV-02、FLOW-03、RPT-01）
create function app.create_client_defaults() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.client_settings (client_code) values (new.code) on conflict do nothing;
  insert into public.approval_thresholds (client_code) values (new.code) on conflict do nothing;
  return null;
end $$;

create trigger clients_create_defaults
  after insert on public.clients
  for each row execute function app.create_client_defaults();

-- 記下最後修改時間與修改人（PERM-04）
create function app.touch_updated() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_person uuid := app.current_person_id();
begin
  new.updated_at := now();
  if v_person is not null then
    new.updated_by_person_id := v_person;
  end if;
  return new;
end $$;

create trigger people_touch before update on public.people
  for each row execute function app.touch_updated();
create trigger client_settings_touch before update on public.client_settings
  for each row execute function app.touch_updated();
create trigger approval_thresholds_touch before update on public.approval_thresholds
  for each row execute function app.touch_updated();

-- 人員名單誰能改（PERM-04、APV-01、FLOW-01；組內決定 2026-12-16，A-024）：
--   總經理那一列（system_role = 'gm'）只有同公司的總經理能新增、修改、停用，含把人設成總經理；
--   其他人由業務主管維護。這樣業務主管不能把自己或別人變成總經理，總經理的兩人把關才有效。
-- 沒有目前身分時（管理金鑰、Supabase 後台、名單匯入）不檢查。公司對不對由列級權限擋。
create function app.guard_people_gm() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_role       text;
  v_touches_gm boolean;
begin
  if app.current_person_id() is null then
    return new;
  end if;
  v_role := app.current_system_role();

  if tg_op = 'INSERT' then
    v_touches_gm := new.system_role = 'gm';
  else
    v_touches_gm := new.system_role = 'gm' or old.system_role = 'gm';
  end if;

  if v_touches_gm and v_role is distinct from 'gm' then
    raise exception using errcode = '42501',
      message = '總經理的資料只有同公司的總經理能新增或修改（PERM-04、APV-01）';
  end if;
  if not v_touches_gm and v_role is distinct from 'manager' then
    raise exception using errcode = '42501',
      message = '人員名單由業務主管維護（PERM-04）';
  end if;
  return new;
end $$;

create trigger people_guard_gm before insert or update on public.people
  for each row execute function app.guard_people_gm();

-- 假日表確認：記下是誰確認的（FUP-05）
create function app.stamp_confirmed_by() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_person uuid := app.current_person_id();
begin
  if v_person is not null then
    new.confirmed_by_person_id := v_person;
  end if;
  return new;
end $$;

create trigger holiday_confirmations_stamp before insert on public.holiday_confirmations
  for each row execute function app.stamp_confirmed_by();

revoke all on all functions in schema app from public;
grant execute on function
  app.current_person_id(), app.current_client_code(), app.current_system_role()
  to authenticated, service_role;
