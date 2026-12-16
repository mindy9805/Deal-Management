-- 步驟 1（1-a）業務類資料表（14 張，每張都有 client_code）、異動紀錄與負責業務判斷
-- 規則：PERM-02、PERM-03、NFR-05、STG-01～STG-03、STG-05、STG-06、DEMO-02、APV-02、
--       REQ-11、INT-11、NFR-01、NFR-04、TECH-02、TECH-03
-- 設計：A-022／A-023（design.md「業務類」「異動紀錄怎麼寫入」「列級權限」）
-- 每張表只定跨步驟會用到的欄位；負責人之後用新的 migration「只加不改」。
-- 子資料一律用（案件代碼, client_code）連到案件，公司對不上會被資料庫擋下（PERM-02）。

-- 13. 素材批次（TECH-03 分批進度；Mindy）
create table public.material_batches (
  id                    uuid primary key default gen_random_uuid(),
  client_code           text not null references public.clients (code),
  uploaded_by_person_id uuid references public.people (id),
  uploaded_at           timestamptz not null default now(),
  total                 int not null default 0,
  done                  int not null default 0,
  status                text not null default 'processing',
  created_at            timestamptz not null default now(),
  unique (id, client_code)
);
comment on table public.material_batches is '素材批次（TECH-03）';

-- 15. 案件（STG；Mindy 建、大家讀）
create table public.cases (
  id                 uuid primary key default gen_random_uuid(),
  client_code        text not null references public.clients (code),
  case_no            text not null unique,      -- 案件編號，網址用它
  customer_name      text not null,
  contact_name       text,
  contact_email      text,
  owner_person_id    uuid,                      -- 負責業務（FUP-02 由主管指派）
  stage              text not null default '可行性評估'
                     check (stage in ('可行性評估', '提案', '範圍確認', '議價', '簽約')),  -- STG-01
  status             text not null default '進行中'
                     check (status in ('進行中', '待補資料', '已成交', '未成交結案')),     -- STG-02
  close_reason       text,
  created_on         date,
  last_updated_on    date,
  note               text,
  is_imported        boolean not null default false,  -- 既有案件匯入（STG-05）
  industry_config_id uuid,                            -- 建案時的設定版本（NFR-01）
  created_at         timestamptz not null default now(),
  unique (id, client_code),
  foreign key (owner_person_id, client_code) references public.people (id, client_code),
  foreign key (industry_config_id, client_code) references public.industry_configs (id, client_code)
);
comment on table public.cases is '案件（STG-01～STG-05）';

-- 14. 素材紀錄（INT；Mindy）
create table public.materials (
  id                    uuid primary key default gen_random_uuid(),
  client_code           text not null references public.clients (code),
  batch_id              uuid not null,
  kind                  text not null check (kind in ('recording', 'note', 'email')),
  file_name             text not null,
  storage_path          text,
  material_date         date,
  sha256                text,
  status                text not null default 'pending',
  skip_reason           text,
  error                 jsonb,
  case_id               uuid,                  -- 歸戶結果
  assign_status         text check (assign_status in ('auto', 'pending', 'assigned')),
  uploaded_by_person_id uuid references public.people (id),
  uploaded_at           timestamptz not null default now(),
  created_at            timestamptz not null default now(),
  foreign key (batch_id, client_code) references public.material_batches (id, client_code),
  foreign key (case_id, client_code) references public.cases (id, client_code)
);
comment on table public.materials is '素材紀錄（INT）';

-- 16. 需求單版本（REQ；Mindy）
create table public.requirement_versions (
  id                     uuid primary key default gen_random_uuid(),
  client_code            text not null references public.clients (code),
  case_id                uuid not null,
  version_no             int not null,
  status                 text not null default 'pending' check (status in ('pending', 'confirmed')),  -- REQ-11
  industry_config_id     uuid,
  field_values           jsonb not null default '{}'::jsonb,  -- 以設定檔的欄位代碼為鍵（不叫 values：SQL 保留字）
  lead_status            text check (lead_status in ('lead', 'missing')),
  missing                jsonb,
  created_by_person_id   uuid references public.people (id),  -- 系統產生時為空
  confirmed_by_person_id uuid references public.people (id),
  confirmed_at           timestamptz,
  created_at             timestamptz not null default now(),
  unique (case_id, version_no),
  unique (id, client_code),
  foreign key (case_id, client_code) references public.cases (id, client_code),
  foreign key (industry_config_id, client_code) references public.industry_configs (id, client_code)
);
comment on table public.requirement_versions is '需求單版本（REQ）';

-- 17. 衝突（REQ-01、REQ-02；Mindy）
create table public.conflicts (
  id                     uuid primary key default gen_random_uuid(),
  client_code            text not null references public.clients (code),
  case_id                uuid not null,
  requirement_version_id uuid,
  field_code             text not null,
  candidates             jsonb not null default '[]'::jsonb,  -- 各來源的值與日期
  adopted                jsonb,
  rule_text              text,
  resolved_by_person_id  uuid references public.people (id),
  resolved_at            timestamptz,
  created_at             timestamptz not null default now(),
  foreign key (case_id, client_code) references public.cases (id, client_code),
  foreign key (requirement_version_id, client_code) references public.requirement_versions (id, client_code)
);
comment on table public.conflicts is '需求欄位衝突（REQ-01、REQ-02）';

-- 23. 寄信紀錄（NFR-04、DEMO-01；由唯一寄信出口寫入）
create table public.mail_logs (
  id                uuid primary key default gen_random_uuid(),
  client_code       text not null references public.clients (code),
  case_id           uuid,
  kind              text not null check (kind in ('followup', 'overdue', 'quote', 'weekly_report', 'test')),
  original_to       text[],
  original_cc       text[],
  actual_to         text[] not null,   -- 實際收件人（測試信箱模式下＝測試信箱）
  subject           text,
  gmail_message_id  text,
  gmail_thread_id   text,
  status            text not null check (status in ('sent', 'failed')),
  error             text,
  sent_by_person_id uuid references public.people (id),
  sent_at           timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  unique (id, client_code),
  foreign key (case_id, client_code) references public.cases (id, client_code)
);
comment on table public.mail_logs is '寄信紀錄（NFR-04、DEMO-01）';

-- 18. 追問（FUP；Mindy）
create table public.followups (
  id                     uuid primary key default gen_random_uuid(),
  client_code            text not null references public.clients (code),
  case_id                uuid not null,
  seq                    int not null default 1,        -- 第幾封
  kind                   text not null default 'followup' check (kind in ('followup', 'overdue')),
  requirement_version_id uuid,
  missing                jsonb,
  subject                text,
  body                   jsonb,                         -- AI 段落與程式帶入的段落分開存
  due_date               date,                          -- 程式算（CORE-03）
  status                 text not null default 'draft' check (status in ('draft', 'sent', 'failed', 'replied')),
  sent_on                date,
  replied_on             date,
  mail_log_id            uuid,
  is_imported            boolean not null default false,
  created_at             timestamptz not null default now(),
  unique (id, client_code),
  foreign key (case_id, client_code) references public.cases (id, client_code),
  foreign key (requirement_version_id, client_code) references public.requirement_versions (id, client_code),
  foreign key (mail_log_id, client_code) references public.mail_logs (id, client_code)
);
comment on table public.followups is '追問與逾期催辦（FUP）';

-- 19. 試算結果（CALC；Hsuan）
create table public.calc_results (
  id                     uuid primary key default gen_random_uuid(),
  client_code            text not null references public.clients (code),
  case_id                uuid not null,
  requirement_version_id uuid,
  industry_config_id     uuid,
  base_date              date,
  status                 text not null check (status in ('ok', 'failed')),
  inputs                 jsonb,
  derived                jsonb,
  items                  jsonb,
  cost                   bigint,   -- 金額一律整數元
  mgmt_fee               bigint,
  suggested_price        bigint,
  floor_price            bigint,
  gross                  bigint,
  margin                 numeric,  -- 未四捨五入的實際值（APV-02）
  error                  jsonb,
  created_at             timestamptz not null default now(),
  unique (id, client_code),
  foreign key (case_id, client_code) references public.cases (id, client_code),
  foreign key (requirement_version_id, client_code) references public.requirement_versions (id, client_code),
  foreign key (industry_config_id, client_code) references public.industry_configs (id, client_code)
);
comment on table public.calc_results is '試算結果（CALC）';

-- 20. 報價（QUOTE、APV；Hsuan）
create table public.quotes (
  id                     uuid primary key default gen_random_uuid(),
  client_code            text not null references public.clients (code),
  case_id                uuid not null,
  version_no             int not null,
  calc_result_id         uuid,
  price_net              bigint,
  tax                    bigint,
  gross                  bigint,
  margin                 numeric,   -- 未四捨五入（APV-02）
  below_floor_reason     text,
  approval_level         text check (approval_level in ('manager', 'manager_gm')),
  status                 text not null default 'draft'
                         check (status in ('draft', 'submitted', 'approved', 'rejected', 'sent')),
  quote_no               text,
  quote_date             date,
  valid_until            date,
  sent_on                date,
  files                  jsonb,     -- PDF、docx 或 xlsx 的路徑與雜湊值
  mail_log_id            uuid,
  is_imported            boolean not null default false,
  imported_approval_text text,      -- 追蹤表「核准狀態」原文（STG-04、STG-05）
  created_by_person_id   uuid references public.people (id),
  created_at             timestamptz not null default now(),
  unique (case_id, version_no),
  unique (id, client_code),
  foreign key (case_id, client_code) references public.cases (id, client_code),
  foreign key (calc_result_id, client_code) references public.calc_results (id, client_code),
  foreign key (mail_log_id, client_code) references public.mail_logs (id, client_code)
);
comment on table public.quotes is '報價（QUOTE、APV）';

-- 21. 核准（APV；Hsuan）
create table public.approvals (
  id                 uuid primary key default gen_random_uuid(),
  client_code        text not null references public.clients (code),
  quote_id           uuid not null,
  step               text not null check (step in ('manager', 'gm')),
  decision           text check (decision in ('approved', 'rejected')),
  reason             text,
  approver_person_id uuid references public.people (id),
  login_user_id      uuid,
  login_email        text,
  decided_at         timestamptz,
  is_imported        boolean not null default false,  -- 匯入，無明細（STG-05）
  created_at         timestamptz not null default now(),
  foreign key (quote_id, client_code) references public.quotes (id, client_code)
);
comment on table public.approvals is '核准紀錄（APV）';

-- 24. 收信紀錄（EXT-01；Mindy）
create table public.inbound_mails (
  id               uuid primary key default gen_random_uuid(),
  client_code      text not null references public.clients (code),
  case_id          uuid,
  followup_id      uuid,
  gmail_message_id text not null unique,   -- 收過的不重複處理
  gmail_thread_id  text,
  from_address     text,
  subject          text,
  received_at      timestamptz,
  fetched_at       timestamptz not null default now(),
  status           text not null default 'new',
  created_at       timestamptz not null default now(),
  foreign key (case_id, client_code) references public.cases (id, client_code),
  foreign key (followup_id, client_code) references public.followups (id, client_code)
);
comment on table public.inbound_mails is '收信紀錄（EXT-01）';

-- 25. AI 快取（TECH-03、NFR-01；Mindy）：同一份素材不重複呼叫 AI
create table public.ai_cache (
  id           uuid primary key default gen_random_uuid(),
  client_code  text not null references public.clients (code),
  task         text not null,
  model        text not null,
  input_sha256 text not null,
  output       jsonb not null,
  created_at   timestamptz not null default now(),
  unique (client_code, task, model, input_sha256)
);
comment on table public.ai_cache is 'AI 快取（TECH-03、NFR-01）';

-- 26. 週報（RPT；Hsuan）
create table public.weekly_reports (
  id          uuid primary key default gen_random_uuid(),
  client_code text not null references public.clients (code),
  base_date   date not null,
  range_start date,
  range_end   date,
  content     jsonb not null default '{}'::jsonb,
  mail_log_id uuid,
  created_at  timestamptz not null default now(),
  unique (client_code, base_date),
  foreign key (mail_log_id, client_code) references public.mail_logs (id, client_code)
);
comment on table public.weekly_reports is '週報（RPT）';

-- 22. 異動紀錄（STG-03、DEMO-02；共用）：只能新增，由 app.write_audit() 寫入
create table public.audit_logs (
  id               bigint generated always as identity primary key,
  client_code      text not null references public.clients (code),
  case_id          uuid,
  entity           text not null,   -- 哪張表
  entity_id        uuid,
  action           text not null,   -- create／import／stage／status／owner／manual／switch_identity…
  from_value       text,
  to_value         text,
  detail           jsonb,
  login_user_id    uuid,            -- 登入帳號；空的代表系統（管理金鑰、排程）
  login_email      text,
  acting_person_id uuid references public.people (id),  -- 當時的身分（DEMO-02）
  at               timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  foreign key (case_id, client_code) references public.cases (id, client_code)
);
comment on table public.audit_logs is '異動紀錄（STG-03、DEMO-02），只能新增';

-- ════════════════════════════════════════════════════════════════════
-- 異動紀錄（R-5；STG-03、STG-05、STG-06、DEMO-02）
-- ════════════════════════════════════════════════════════════════════

-- 寫一筆異動紀錄，自動帶入登入帳號與目前身分。只給觸發器、前端函式與後端（管理金鑰）用
create function app.write_audit(
  p_client_code text,
  p_case_id     uuid,
  p_entity      text,
  p_entity_id   uuid,
  p_action      text,
  p_from        text,
  p_to          text,
  p_detail      jsonb
) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_id bigint;
begin
  insert into public.audit_logs (
    client_code, case_id, entity, entity_id, action, from_value, to_value, detail,
    login_user_id, login_email, acting_person_id
  ) values (
    p_client_code, p_case_id, p_entity, p_entity_id, p_action, p_from, p_to, p_detail,
    auth.uid(), app.login_email(), app.current_person_id()
  )
  returning id into v_id;
  return v_id;
end $$;

-- 案件：新增寫 create（匯入寫 import，STG-05）；階段、狀態、負責業務改變各寫一筆（STG-03）
create function app.audit_cases() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform app.write_audit(new.client_code, new.id, 'cases', new.id,
      case when new.is_imported then 'import' else 'create' end,
      null, null, jsonb_build_object('case_no', new.case_no));
  else
    if new.stage is distinct from old.stage then
      perform app.write_audit(new.client_code, new.id, 'cases', new.id, 'stage', old.stage, new.stage, null);
    end if;
    if new.status is distinct from old.status then
      perform app.write_audit(new.client_code, new.id, 'cases', new.id, 'status', old.status, new.status, null);
    end if;
    if new.owner_person_id is distinct from old.owner_person_id then
      perform app.write_audit(new.client_code, new.id, 'cases', new.id, 'owner',
        old.owner_person_id::text, new.owner_person_id::text, null);
    end if;
  end if;
  return null;
end $$;

create trigger cases_audit
  after insert or update of stage, status, owner_person_id on public.cases
  for each row execute function app.audit_cases();

-- 報價、需求單：新增寫 create；狀態改變寫 status（STG-03）
create function app.audit_status() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform app.write_audit(new.client_code, new.case_id, tg_table_name, new.id, 'create', null, new.status, null);
  elsif new.status is distinct from old.status then
    perform app.write_audit(new.client_code, new.case_id, tg_table_name, new.id, 'status', old.status, new.status, null);
  end if;
  return null;
end $$;

create trigger quotes_audit
  after insert or update of status on public.quotes
  for each row execute function app.audit_status();
create trigger requirement_versions_audit
  after insert or update of status on public.requirement_versions
  for each row execute function app.audit_status();

-- 異動紀錄只能新增：修改、刪除、清空一律擋，管理金鑰也一樣（STG-03、INV-4）
create function app.block_audit_change() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception using errcode = 'P0001', message = '異動紀錄只能新增，不能修改或刪除（STG-03）';
end $$;

create trigger audit_logs_no_update_delete
  before update or delete on public.audit_logs
  for each row execute function app.block_audit_change();
create trigger audit_logs_no_truncate
  before truncate on public.audit_logs
  for each statement execute function app.block_audit_change();

-- ════════════════════════════════════════════════════════════════════
-- 負責業務的判斷（R-13；PERM-03）：之後各步驟「負責業務才能寄信、改價、標記」一律用它
-- ════════════════════════════════════════════════════════════════════

create function app.is_case_owner(p_case_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.cases c
    where c.id = p_case_id
      and c.client_code = app.current_client_code()
      and c.owner_person_id = app.current_person_id()
  )
$$;

revoke all on all functions in schema app from public;
grant execute on function
  app.current_person_id(), app.current_client_code(), app.current_system_role(), app.is_case_owner(uuid)
  to authenticated, service_role;
grant execute on function app.write_audit(text, uuid, text, uuid, text, text, text, jsonb) to service_role;
