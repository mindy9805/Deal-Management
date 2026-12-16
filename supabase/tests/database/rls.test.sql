-- 步驟 1（1-a）資料庫測試：列級權限、身分切換、設定、異動紀錄（pgTAP）
-- 規則：PERM-01～PERM-04、PERM-02、NFR-05、DEMO-01、DEMO-02、CORE-02、CORE-05、
--       STG-01～STG-03、STG-05、STG-06、APV-02、FLOW-03、RPT-01、EXT-01、INT-11
-- 跑法：supabase test db（要先 supabase start）
--
-- 這個檔案自己準備假資料：虛構公司 XA、XB、XC，信箱一律 @example.test，
-- 不依賴 seed.sql，也不含素材裡的公司名、人名、信箱（TECH-03）。
-- 整個檔案在一個交易裡跑，最後 rollback，不會留下任何資料。

begin;

create extension if not exists pgtap with schema extensions;

select * from no_plan();

-- ════════════════════════════════════════════════════════════════════
-- 0. 測試用的小工具（放在 tests schema，交易結束就消失）
-- ════════════════════════════════════════════════════════════════════

create schema tests;
grant usage on schema tests to anon, authenticated, service_role;

-- 測試用的固定代碼
create table tests.ids (name text primary key, id uuid not null);
insert into tests.ids values
  ('case_xa',     '2a000000-0000-0000-0000-000000000001'),
  ('case_xa2',    '2a000000-0000-0000-0000-000000000002'),
  ('case_xa_imp', '2a000000-0000-0000-0000-000000000003'),
  ('case_xb',     '2b000000-0000-0000-0000-000000000001'),
  ('case_xc',     '2c000000-0000-0000-0000-000000000001');

-- 測試用的登入帳號：who、信箱、登入帳號代碼（sub）、對應的人員
create table tests.users (
  who         text primary key,
  email       text not null,
  sub         uuid not null,
  person_id   uuid,
  client_code text,
  role        text,
  active      boolean
);
insert into tests.users values
  ('xa_s1',    'tst-xa-s1@example.test',    '1a000000-0000-0000-0000-000000000001', '0a000000-0000-0000-0000-000000000001', 'XA', 'sales',   true),
  ('xa_s2',    'tst-xa-s2@example.test',    '1a000000-0000-0000-0000-000000000002', '0a000000-0000-0000-0000-000000000002', 'XA', 'sales',   true),
  ('xa_m',     'tst-xa-m@example.test',     '1a000000-0000-0000-0000-000000000003', '0a000000-0000-0000-0000-000000000003', 'XA', 'manager', true),
  ('xa_g',     'tst-xa-g@example.test',     '1a000000-0000-0000-0000-000000000004', '0a000000-0000-0000-0000-000000000004', 'XA', 'gm',      true),
  ('xa_off',   'tst-xa-off@example.test',   '1a000000-0000-0000-0000-000000000005', '0a000000-0000-0000-0000-000000000005', 'XA', 'sales',   false),
  ('xb_s1',    'tst-xb-s1@example.test',    '1b000000-0000-0000-0000-000000000001', '0b000000-0000-0000-0000-000000000001', 'XB', 'sales',   true),
  ('xb_m',     'tst-xb-m@example.test',     '1b000000-0000-0000-0000-000000000003', '0b000000-0000-0000-0000-000000000003', 'XB', 'manager', true),
  ('xb_g',     'tst-xb-g@example.test',     '1b000000-0000-0000-0000-000000000004', '0b000000-0000-0000-0000-000000000004', 'XB', 'gm',      true),
  ('xc_s1',    'tst-xc-s1@example.test',    '1c000000-0000-0000-0000-000000000001', '0c000000-0000-0000-0000-000000000001', 'XC', 'sales',   true),
  ('xc_m',     'tst-xc-m@example.test',     '1c000000-0000-0000-0000-000000000003', '0c000000-0000-0000-0000-000000000003', 'XC', 'manager', true),
  ('xc_g',     'tst-xc-g@example.test',     '1c000000-0000-0000-0000-000000000004', '0c000000-0000-0000-0000-000000000004', 'XC', 'gm',      true),
  ('demo',     'tst-demo@example.test',     '1d000000-0000-0000-0000-000000000001', null, null, null, null),
  ('outsider', 'tst-outsider@example.test', '1e000000-0000-0000-0000-000000000001', null, null, null, null);

grant select on tests.ids, tests.users to anon, authenticated, service_role;

create function tests.id(p_name text) returns uuid
language sql stable as $$ select id from tests.ids where name = p_name $$;

create function tests.pid(p_who text) returns uuid
language sql stable as $$ select person_id from tests.users where who = p_who $$;

-- 模擬某人登入：資料庫角色改成 authenticated，權杖內容放 sub 與 email
create function tests.login(p_who text) returns void
language plpgsql as $$
declare
  u tests.users;
begin
  select * into strict u from tests.users where who = p_who;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', u.sub, 'email', u.email, 'role', 'authenticated')::text, true);
end $$;

-- 模擬用指定信箱登入（測大小寫）
create function tests.login_email(p_email text, p_sub uuid) returns void
language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'email', p_email, 'role', 'authenticated')::text, true);
end $$;

-- 只放權杖內容、不換角色：模擬後端函式用呼叫者的權杖寫資料
create function tests.claims_only(p_who text) returns void
language plpgsql as $$
declare
  u tests.users;
begin
  select * into strict u from tests.users where who = p_who;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u.sub, 'email', u.email, 'role', 'authenticated')::text, true);
end $$;

-- 還沒登入（anon）
create function tests.as_anon() returns void
language plpgsql as $$
begin
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
end $$;

-- 管理金鑰（service_role）
create function tests.as_service() returns void
language plpgsql as $$
begin
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end $$;

-- 目前身分在 public 每張表看得到幾列（列級權限照樣生效；沒有讀取權限算 0 列）
create function tests.visible_counts() returns table (table_name text, n bigint)
language plpgsql as $$
declare
  r record;
begin
  for r in
    select c.relname
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'public' and c.relkind in ('r', 'p')
    order by c.relname
  loop
    table_name := r.relname;
    begin
      execute format('select count(*) from public.%I', r.relname) into n;
    exception when insufficient_privilege then
      n := 0;
    end;
    return next;
  end loop;
end $$;

-- 有 client_code 欄的表：看得到「不是 p_client」的列，就回那張表（INV-1）
-- 新加的表只要有 client_code，就自動被測到
create function tests.foreign_rows(p_client text) returns setof text
language plpgsql as $$
declare
  r record;
  n bigint;
begin
  for r in
    select c.relname
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace s on s.oid = c.relnamespace
    join pg_catalog.pg_attribute a
      on a.attrelid = c.oid and a.attname = 'client_code' and not a.attisdropped
    where s.nspname = 'public' and c.relkind in ('r', 'p')
  loop
    execute format('select count(*) from public.%I where client_code is distinct from $1', r.relname)
      into n using p_client;
    if n > 0 then
      return next r.relname || '（' || n || ' 列）';
    end if;
  end loop;
end $$;

-- 有 client_code 欄的表：看不到自己公司任何一列，就回那張表（假資料每張表都有）
create function tests.own_missing(p_client text) returns setof text
language plpgsql as $$
declare
  r record;
  n bigint;
begin
  for r in
    select c.relname
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace s on s.oid = c.relnamespace
    join pg_catalog.pg_attribute a
      on a.attrelid = c.oid and a.attname = 'client_code' and not a.attisdropped
    where s.nspname = 'public' and c.relkind in ('r', 'p')
  loop
    execute format('select count(*) from public.%I where client_code = $1', r.relname)
      into n using p_client;
    if n = 0 then
      return next r.relname;
    end if;
  end loop;
end $$;

-- ════════════════════════════════════════════════════════════════════
-- 1. 結構：26 張表、判斷函式、前端函式、每張表都開了列級權限
-- ════════════════════════════════════════════════════════════════════

select has_table('public', t, '有資料表 ' || t)
from unnest(array[
  -- 設定類 12 張
  'clients', 'people', 'demo_accounts', 'demo_sessions', 'system_settings',
  'client_settings', 'approval_thresholds', 'company_aliases', 'holidays',
  'holiday_confirmations', 'client_holidays', 'industry_configs',
  -- 業務類 14 張
  'material_batches', 'materials', 'cases', 'requirement_versions', 'conflicts',
  'followups', 'calc_results', 'quotes', 'approvals', 'audit_logs', 'mail_logs',
  'inbound_mails', 'ai_cache', 'weekly_reports'
]) as t;

select has_column('public', t, 'client_code', '業務資料表 ' || t || ' 有 client_code（PERM-02）')
from unnest(array[
  'material_batches', 'materials', 'cases', 'requirement_versions', 'conflicts',
  'followups', 'calc_results', 'quotes', 'approvals', 'audit_logs', 'mail_logs',
  'inbound_mails', 'ai_cache', 'weekly_reports'
]) as t;

select is_empty(
  $$ select c.relname
     from pg_catalog.pg_class c
     join pg_catalog.pg_namespace s on s.oid = c.relnamespace
     where s.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity $$,
  'public 的每張表都開了列級權限（PERM-02、NFR-05）'
);

select has_function('app', 'current_person_id', '有 app.current_person_id()');
select has_function('app', 'current_client_code', '有 app.current_client_code()');
select has_function('app', 'current_system_role', '有 app.current_system_role()');
select has_function('app', 'is_case_owner', array['uuid'], '有 app.is_case_owner(uuid)（PERM-03）');
select has_function('app', 'write_audit', '有 app.write_audit()（STG-03）');
select has_function('public', 'can_sign_in', array['text'], '有 can_sign_in(text)');
select has_function('public', 'whoami', '有 whoami()');
select has_function('public', 'list_switchable_people', '有 list_switchable_people()');
select has_function('public', 'switch_identity', array['uuid'], '有 switch_identity(uuid)');
select has_function('public', 'record_manual_action',
  array['uuid', 'text', 'timestamp with time zone'], '有 record_manual_action(uuid, text, timestamptz)（STG-06）');

-- ════════════════════════════════════════════════════════════════════
-- 2. 假資料（資料庫擁有者建立，不受列級權限限制；沒有權杖＝系統）
-- ════════════════════════════════════════════════════════════════════

insert into public.clients (code, name, industry, config_file, domain) values
  ('XA', '測試甲公司', '測試產業甲', 'cfg-xa', 'xa.example.test'),
  ('XB', '測試乙公司', '測試產業乙', 'cfg-xb', 'xb.example.test'),
  ('XC', '測試丙公司', '測試產業丙', 'cfg-xc', 'xc.example.test');

insert into public.people (id, client_code, name, title, system_role, email, active)
select person_id, client_code, '測試人員 ' || who, '測試職稱', role, email, active
from tests.users
where person_id is not null;

insert into public.demo_accounts (email, note) values ('tst-demo@example.test', '測試用展示帳號');

insert into public.industry_configs (client_code, config_name, version_no, status, content)
select code, config_file, 1, 'active', '{}'::jsonb
from public.clients where code in ('XA', 'XB', 'XC');

insert into public.cases (id, client_code, case_no, customer_name, owner_person_id) values
  (tests.id('case_xa'),  'XA', 'XA-2610-001', '虛構客戶甲', tests.pid('xa_s1')),
  (tests.id('case_xa2'), 'XA', 'XA-2610-002', '虛構客戶乙', null),
  (tests.id('case_xb'),  'XB', 'XB-2610-001', '虛構客戶丙', tests.pid('xb_s1')),
  (tests.id('case_xc'),  'XC', 'XC-2610-001', '虛構客戶丁', tests.pid('xc_s1'));

create table tests.fx (client_code text primary key, case_key text not null);
insert into tests.fx values ('XA', 'case_xa'), ('XB', 'case_xb'), ('XC', 'case_xc');

insert into public.holidays (date, weekday, is_holiday, note, source_year)
values ('2026-10-10', '六', 2, '測試假日', 2026)
on conflict (date) do nothing;

insert into public.company_aliases (client_code, canonical_name, alias)
select client_code, '測試正式名', '測試別名-' || client_code from tests.fx;

insert into public.client_holidays (client_code, date, note)
select client_code, '2026-10-20', '測試自訂放假日' from tests.fx;

insert into public.holiday_confirmations (client_code, year)
select client_code, 2026 from tests.fx;

insert into public.material_batches (client_code, total, done, status)
select client_code, 1, 1, 'done' from tests.fx;

insert into public.materials (client_code, batch_id, kind, file_name, case_id)
select f.client_code,
       (select b.id from public.material_batches b where b.client_code = f.client_code limit 1),
       'note', 'note.txt', tests.id(f.case_key)
from tests.fx f;

insert into public.requirement_versions (client_code, case_id, version_no)
select client_code, tests.id(case_key), 1 from tests.fx;

insert into public.conflicts (client_code, case_id, field_code)
select client_code, tests.id(case_key), 'test_field' from tests.fx;

insert into public.followups (client_code, case_id, seq)
select client_code, tests.id(case_key), 1 from tests.fx;

insert into public.calc_results (client_code, case_id, status, gross, margin)
select client_code, tests.id(case_key), 'ok', 105000, 0.2 from tests.fx;

insert into public.quotes (client_code, case_id, version_no, price_net, gross)
select client_code, tests.id(case_key), 1, 100000, 105000 from tests.fx;

insert into public.approvals (client_code, quote_id, step, decision)
select q.client_code, q.id, 'manager', 'approved'
from public.quotes q join tests.fx f on f.client_code = q.client_code;

insert into public.mail_logs (client_code, case_id, kind, actual_to, status)
select client_code, tests.id(case_key), 'test', array['tst-box@example.test'], 'sent' from tests.fx;

insert into public.inbound_mails (client_code, case_id, gmail_message_id)
select client_code, tests.id(case_key), 'tst-msg-' || client_code from tests.fx;

insert into public.ai_cache (client_code, task, model, input_sha256, output)
select client_code, 'test_task', 'test-model', 'tst-sha-' || client_code, '{}'::jsonb from tests.fx;

insert into public.weekly_reports (client_code, base_date)
select client_code, '2026-10-14' from tests.fx;

-- ════════════════════════════════════════════════════════════════════
-- 3. 設定的預設值（AC-8；R-7、R-8；INV-5）
-- ════════════════════════════════════════════════════════════════════

select is((select count(*)::int from public.system_settings), 1, '全系統設定只有一列');
select is((select base_date from public.system_settings where id = 1), '2026-10-14'::date,
  '基準日預設 2026-10-14（CORE-05）');
select is((select test_mode from public.system_settings where id = 1), true,
  '測試信箱模式預設開著（DEMO-01）');
select is((select identity_switch_enabled from public.system_settings where id = 1), true,
  '身分切換預設開著（DEMO-02）');
select is((select reply_fetch_interval_minutes from public.system_settings where id = 1), 60,
  '收信間隔預設 60 分鐘（EXT-01）');
select col_hasnt_default('public', 'system_settings', 'test_mailbox',
  '測試信箱沒有預設值，值不進 repo（DEMO-01、TECH-03）');

select throws_ok(
  $$ update public.system_settings set test_mode = false where id = 1 $$,
  '23514', null, '資料庫擁有者也不能關掉測試信箱模式（AC-8、INV-5）');

select tests.as_service();
select throws_ok(
  $$ update public.system_settings set test_mode = false where id = 1 $$,
  '23514', null, '管理金鑰也不能關掉測試信箱模式（INV-5）');
reset role;

insert into public.clients (code, name, industry, config_file, domain)
values ('XD', '測試丁公司', '測試產業丁', 'cfg-xd', 'xd.example.test');

select is((select followup_send_mode from public.client_settings where client_code = 'XD'), 'preview',
  '新公司自動有各家設定：追問信預設「預覽後寄出」（FLOW-03）');
select is((select weekly_report_weekday from public.client_settings where client_code = 'XD'), 3,
  '新公司週報產出日預設週三（RPT-01）');
select is((select margin_min from public.approval_thresholds where client_code = 'XD'), 0.15,
  '新公司核准門檻：毛利率 0.15（APV-02）');
select is((select gross_limit from public.approval_thresholds where client_code = 'XD'), 2000000::bigint,
  '新公司核准門檻：含稅總價 2,000,000（APV-02）');

-- ════════════════════════════════════════════════════════════════════
-- 4. 登入前比對名單（R-1；Q-022-7）與未登入
-- ════════════════════════════════════════════════════════════════════

select tests.as_anon();
select is(public.can_sign_in('tst-xa-s1@example.test'), true, '名單裡的人可以登入');
select is(public.can_sign_in('  TST-XA-S1@Example.Test '), true, '信箱大小寫、前後空白不影響');
select is(public.can_sign_in('tst-demo@example.test'), true, '展示帳號可以登入');
select is(public.can_sign_in('tst-outsider@example.test'), false, '名單外的信箱不能登入（R-1、AC-1）');
select is(public.can_sign_in('tst-xa-off@example.test'), false, '停用的人員不能登入');
select is(public.can_sign_in(null), false, '空的信箱不能登入');
select throws_ok($$ select public.switch_identity(tests.pid('xb_s1')) $$,
  '42501', null, '未登入不能切換身分');
select is_empty($$ select * from tests.visible_counts() where n > 0 $$,
  '未登入：每張表都讀不到');
reset role;

-- ════════════════════════════════════════════════════════════════════
-- 5. whoami()：目前是誰
-- ════════════════════════════════════════════════════════════════════

select tests.login('xa_s1');
select is(public.whoami() ->> 'kind', 'person', '一般帳號：kind 是 person');
select is(public.whoami() #>> '{client,code}', 'XA', '一般帳號：公司是 XA');
select is(public.whoami() ->> 'role', 'sales', '一般帳號：角色是業務');
select is((public.whoami() ->> 'switch_enabled')::boolean, false, '一般帳號不能切換身分（R-4）');
select is(app.current_system_role(), 'sales', 'app.current_system_role() 回系統角色');

select tests.login_email('TST-XA-M@EXAMPLE.TEST', '1a000000-0000-0000-0000-000000000003');
select is(public.whoami() ->> 'role', 'manager', '登入信箱大小寫不同也對得到人員');
reset role;

-- ════════════════════════════════════════════════════════════════════
-- 6. 三家資料分開（AC-2；R-3；INV-1）
-- ════════════════════════════════════════════════════════════════════

select tests.login('xa_m');
select is_empty($$ select * from tests.foreign_rows('XA') $$,
  'XA 業務主管：每張有 client_code 的表都看不到別家的列（AC-2、INV-1）');
select is_empty($$ select * from tests.own_missing('XA') $$,
  'XA 業務主管：每張有 client_code 的表都看得到自己公司的列');
select is((select count(*)::int from public.people where client_code = 'XB'), 0,
  '指定查 XB 的人員也回 0 列');
select is((select array_agg(code) from public.clients), array['XA'],
  '試用客戶表只看得到自己公司');
select ok((select count(*) from public.holidays) > 0, '官方假日表三家共用，有身分就讀得到');
select is((select count(*)::int from public.system_settings), 1, '有身分就讀得到全系統設定');
select throws_ok($$ select * from public.demo_accounts $$, '42501', null, '展示帳號清單不能直接讀');
select throws_ok($$ select * from public.demo_sessions $$, '42501', null, '展示帳號的身分紀錄不能直接讀');
reset role;

select tests.login('xb_s1');
select is_empty($$ select * from tests.foreign_rows('XB') $$, 'XB 業務：看不到別家的列');
select is_empty($$ select * from tests.own_missing('XB') $$, 'XB 業務：看得到自己公司的列');
reset role;

select tests.login('xc_g');
select is_empty($$ select * from tests.foreign_rows('XC') $$, 'XC 總經理：看不到別家的列');
select is_empty($$ select * from tests.own_missing('XC') $$, 'XC 總經理：看得到自己公司的列');
reset role;

-- ════════════════════════════════════════════════════════════════════
-- 7. 名單外、停用的人沒有權限（AC-1b；R-1；INV-2）
-- ════════════════════════════════════════════════════════════════════

select tests.login('outsider');
select is(public.whoami() ->> 'kind', 'none', '名單外：whoami 回 none');
select is_empty($$ select * from tests.visible_counts() where n > 0 $$,
  '名單外：26 張表都查不到任何列（AC-1b、INV-2）');
select throws_ok(
  $$ insert into public.people (client_code, name, title, system_role, email)
     values ('XA', '外人', '外人', 'manager', 'tst-x@example.test') $$,
  '42501', null, '名單外：不能新增人員');
select throws_ok(
  $$ insert into public.cases (client_code, case_no, customer_name)
     values ('XA', 'XA-9999-999', '外人建的案') $$,
  '42501', null, '名單外：不能新增案件');
select lives_ok($$ update public.client_settings set followup_send_mode = 'auto' $$,
  '（名單外送出修改各家設定）');
select throws_ok($$ select public.switch_identity(tests.pid('xa_s1')) $$,
  '42501', null, '名單外：不能切換身分');
select throws_ok($$ select * from public.list_switchable_people() $$,
  '42501', null, '名單外：拿不到身分切換清單');
reset role;
select is((select count(*)::int from public.client_settings
           where client_code in ('XA', 'XB', 'XC') and followup_send_mode = 'auto'), 0,
  '名單外：各家設定都沒被改到');

select tests.login('xa_off');
select is(public.whoami() ->> 'kind', 'none', '停用的人員：whoami 回 none');
select is_empty($$ select * from tests.visible_counts() where n > 0 $$, '停用的人員：什麼都讀不到');
reset role;

-- ════════════════════════════════════════════════════════════════════
-- 8. 展示帳號切換身分（AC-4；R-4、R-5；INV-3）
-- ════════════════════════════════════════════════════════════════════

select tests.login('demo');
select is(public.whoami() ->> 'kind', 'demo', '展示帳號：kind 是 demo');
select ok(coalesce(public.whoami() -> 'person', 'null'::jsonb) = 'null'::jsonb, '展示帳號：還沒選身分');
select is((public.whoami() ->> 'switch_enabled')::boolean, true, '展示帳號：可以切換身分');
select is_empty($$ select * from tests.visible_counts() where n > 0 $$,
  '展示帳號還沒選身分時什麼都看不到（R-4）');
select is((select count(*)::int from public.list_switchable_people()
           where id in (select person_id from tests.users where active)), 10,
  '身分切換清單有三家全部在職人員');
select is((select count(*)::int from public.list_switchable_people() where id = tests.pid('xa_off')), 0,
  '停用的人員不在身分切換清單');

select lives_ok($$ select public.switch_identity(tests.pid('xb_s1')) $$, '展示帳號切到 XB 的業務');
select is(public.whoami() #>> '{client,code}', 'XB', '切換後公司是 XB');
select is(public.whoami() #>> '{person,id}', tests.pid('xb_s1')::text, '切換後身分是那位業務');
select is_empty($$ select * from tests.foreign_rows('XB') $$,
  '切到 XB 後只看得到 XB 的資料（AC-4、DEMO-02、INV-1）');
select is((select count(*)::int from public.people where client_code <> 'XB'), 0,
  '切到 XB 後人員名單只有 XB 的人');
select throws_ok($$ select public.switch_identity(tests.pid('xa_off')) $$,
  '22023', null, '不能切到停用的人員');
select throws_ok($$ select public.switch_identity('00000000-0000-0000-0000-000000000000') $$,
  '22023', null, '不能切到不存在的人員');
reset role;

select is((select count(*)::int from public.audit_logs
           where action = 'switch_identity'
             and login_email = 'tst-demo@example.test'
             and login_user_id = '1d000000-0000-0000-0000-000000000001'
             and acting_person_id = tests.pid('xb_s1')
             and to_value = tests.pid('xb_s1')::text
             and client_code = 'XB'), 1,
  '切換身分寫一筆異動紀錄，記登入帳號與新身分（AC-4、INV-3）');

select tests.login('xa_s1');
select throws_ok($$ select public.switch_identity(tests.pid('xb_s1')) $$,
  '42501', null, '一般帳號不能切換身分（AC-4、INV-3）');
select throws_ok($$ select * from public.list_switchable_people() $$,
  '42501', null, '一般帳號拿不到身分切換清單');
reset role;

update public.system_settings set identity_switch_enabled = false where id = 1;
select tests.login('demo');
select is(public.whoami() ->> 'kind', 'none', '身分切換關掉後，展示帳號沒有身分（INV-3）');
select is_empty($$ select * from tests.visible_counts() where n > 0 $$,
  '身分切換關掉後，展示帳號什麼都讀不到');
select throws_ok($$ select public.switch_identity(tests.pid('xa_s1')) $$,
  '42501', null, '身分切換關掉後，展示帳號也不能切換');
reset role;
update public.system_settings set identity_switch_enabled = true where id = 1;

-- ════════════════════════════════════════════════════════════════════
-- 9. 設定照權限改（AC-7 資料庫部分；R-9；INV-9；PERM-04）
-- ════════════════════════════════════════════════════════════════════

select tests.login('xa_m');
select lives_ok(
  $$ insert into public.people (client_code, name, title, system_role, email)
     values ('XA', '測試新人', '專員', 'sales', '  TST-XA-NEW@Example.Test ') $$,
  '業務主管新增同公司人員（PERM-04）');
select throws_ok(
  $$ insert into public.people (client_code, name, title, system_role, email)
     values ('XB', '測試越界', '專員', 'sales', 'tst-xb-new@example.test') $$,
  '42501', null, '業務主管不能新增別家的人員');
select lives_ok($$ update public.people set title = '資深專員' where id = tests.pid('xa_s2') $$,
  '業務主管修改同公司人員');
select throws_ok($$ update public.people set client_code = 'XB' where id = tests.pid('xa_s2') $$,
  '42501', null, '業務主管不能把人員移到別家');
select lives_ok(
  $$ insert into public.company_aliases (client_code, canonical_name, alias)
     values ('XA', '測試正式名', '測試新別名') $$,
  '業務主管新增公司別名（INT-04）');
select lives_ok(
  $$ insert into public.client_holidays (client_code, date, note) values ('XA', '2026-10-21', '測試公司旅遊') $$,
  '業務主管新增自訂放假日（FUP-05）');
select lives_ok(
  $$ insert into public.holiday_confirmations (client_code, year) values ('XA', 2027) $$,
  '業務主管確認假日表（FUP-05）');
select lives_ok(
  $$ update public.client_settings set followup_send_mode = 'auto' where client_code = 'XA' $$,
  '業務主管把追問信改成自動寄出（FLOW-03）');
select lives_ok(
  $$ update public.approval_thresholds set margin_min = 0.05 where client_code = 'XA' $$,
  '（業務主管送出修改核准門檻）');
select throws_ok(
  $$ update public.system_settings set base_date = '2026-11-01' where id = 1 $$,
  '42501', null, '前端不能改全系統設定（INV-9）');
select throws_ok(
  $$ insert into public.holidays (date, is_holiday) values ('2026-12-31', 2) $$,
  '42501', null, '前端不能改官方假日表');
select throws_ok(
  $$ insert into public.industry_configs (client_code, config_name, version_no, status)
     values ('XA', 'cfg-xa', 9, 'active') $$,
  '42501', null, '前端不能直接寫產業設定檔版本（1-d 走後端函式）');
select throws_ok($$ update public.clients set name = '亂改' where code = 'XA' $$,
  '42501', null, '前端不能改試用客戶資料');
reset role;

select is((select email from public.people where name = '測試新人'), 'tst-xa-new@example.test',
  '人員信箱存成小寫、去掉空白');
select is((select title from public.people where id = tests.pid('xa_s2')), '資深專員',
  '業務主管改人員，存檔馬上生效');
select is((select followup_send_mode from public.client_settings where client_code = 'XA'), 'auto',
  '業務主管改追問信寄出方式，存檔馬上生效');
select is((select updated_by_person_id from public.client_settings where client_code = 'XA'), tests.pid('xa_m'),
  '各家設定記下是誰改的');
select is((select margin_min from public.approval_thresholds where client_code = 'XA'), 0.15,
  '業務主管改核准門檻沒有生效（AC-7、INV-9）');

select tests.login('xa_g');
select lives_ok($$ update public.approval_thresholds set margin_min = 0.2 where client_code = 'XA' $$,
  '總經理修改同公司核准門檻');
select lives_ok($$ update public.approval_thresholds set margin_min = 0.3 where client_code = 'XB' $$,
  '（XA 總經理送出修改 XB 的核准門檻）');
reset role;
select is((select margin_min from public.approval_thresholds where client_code = 'XA'), 0.2,
  '總經理改核准門檻成功（APV-02、PERM-04）');
select is((select margin_min from public.approval_thresholds where client_code = 'XB'), 0.15,
  '總經理改不到別家的核准門檻');

select tests.login('xa_s1');
select throws_ok(
  $$ insert into public.company_aliases (client_code, canonical_name, alias)
     values ('XA', '測試正式名', '業務加的別名') $$,
  '42501', null, '業務不能改公司別名');
select lives_ok($$ update public.client_settings set weekly_report_weekday = 5 where client_code = 'XA' $$,
  '（業務送出修改週報產出日）');
reset role;
select is((select weekly_report_weekday from public.client_settings where client_code = 'XA'), 3,
  '業務改不了各家設定');

-- ════════════════════════════════════════════════════════════════════
-- 9b. 總經理那一列只有同公司總經理能維護（PERM-04、APV-01、FLOW-01；A-024）
-- ════════════════════════════════════════════════════════════════════

select tests.login('xa_m');
select throws_ok($$ update public.people set title = '改總經理職稱' where id = tests.pid('xa_g') $$,
  '42501', null, '業務主管不能修改總經理那一列');
select throws_ok($$ update public.people set email = 'tst-xa-g-new@example.test' where id = tests.pid('xa_g') $$,
  '42501', null, '業務主管不能改總經理的信箱');
select throws_ok($$ update public.people set active = false where id = tests.pid('xa_g') $$,
  '42501', null, '業務主管不能停用總經理');
select throws_ok($$ update public.people set system_role = 'gm' where id = tests.pid('xa_s2') $$,
  '42501', null, '業務主管不能把別人升成總經理');
select throws_ok($$ update public.people set system_role = 'gm' where id = tests.pid('xa_m') $$,
  '42501', null, '業務主管不能把自己升成總經理');
select throws_ok(
  $$ insert into public.people (client_code, name, title, system_role, email)
     values ('XA', '測試假總經理', '總經理', 'gm', 'tst-xa-fake-gm@example.test') $$,
  '42501', null, '業務主管不能新增總經理');
select lives_ok($$ update public.people set active = false where id = tests.pid('xa_s2') $$,
  '業務主管照常停用同公司業務（PERM-04）');
select lives_ok($$ update public.people set active = true where id = tests.pid('xa_s2') $$,
  '業務主管照常恢復同公司業務');
reset role;
select ok((select title = '測試職稱' and email = 'tst-xa-g@example.test' and active and system_role = 'gm'
           from public.people where id = tests.pid('xa_g')),
  '總經理那一列沒有被業務主管改到');
select is((select system_role from public.people where id = tests.pid('xa_m')), 'manager',
  '業務主管還是業務主管');

select tests.login('xa_g');
select lives_ok($$ update public.people set title = '測試總經理' where id = tests.pid('xa_g') $$,
  '總經理修改同公司的總經理列');
select lives_ok(
  $$ update public.people set system_role = 'gm'
     where id = (select id from public.people where email = 'tst-xa-new@example.test') $$,
  '總經理把同公司的人設成總經理');
select lives_ok(
  $$ insert into public.people (client_code, name, title, system_role, email)
     values ('XA', '測試副總', '副總經理', 'gm', 'tst-xa-g2@example.test') $$,
  '總經理新增同公司的總經理');
select lives_ok($$ update public.people set active = false where email = 'tst-xa-g2@example.test' $$,
  '總經理停用同公司的總經理');
select throws_ok($$ update public.people set title = '總經理改業務' where id = tests.pid('xa_s1') $$,
  '42501', null, '總經理不能改一般人員（那是業務主管的事，PERM-04）');
select throws_ok(
  $$ insert into public.people (client_code, name, title, system_role, email)
     values ('XA', '測試業務', '業務', 'sales', 'tst-xa-gm-adds@example.test') $$,
  '42501', null, '總經理不能新增一般人員');
select throws_ok(
  $$ insert into public.people (client_code, name, title, system_role, email)
     values ('XB', '測試別家總經理', '總經理', 'gm', 'tst-xb-g2@example.test') $$,
  '42501', null, '總經理不能新增別家的總經理');
select lives_ok($$ update public.people set title = '越界改別家' where id = tests.pid('xb_g') $$,
  '（XA 總經理送出修改 XB 的總經理列）');
reset role;
select is((select title from public.people where id = tests.pid('xa_g')), '測試總經理',
  '總經理改同公司總經理列成功');
select is((select system_role from public.people where email = 'tst-xa-new@example.test'), 'gm',
  '總經理把人設成總經理成功');
select is((select active from public.people where email = 'tst-xa-g2@example.test'), false,
  '總經理停用同公司總經理成功');
select is((select title from public.people where id = tests.pid('xb_g')), '測試職稱',
  '總經理改不到別家的總經理列');

select set_config('request.jwt.claims', '', true);
update public.people set title = '後台改的職稱' where id = tests.pid('xb_g');
select is((select title from public.people where id = tests.pid('xb_g')), '後台改的職稱',
  '後台（沒有登入身分）可以改總經理列，展示期由組內在後台改');

-- ════════════════════════════════════════════════════════════════════
-- 10. 異動紀錄只能新增（AC-9；R-5；INV-4）
-- ════════════════════════════════════════════════════════════════════

select throws_ok($$ update public.audit_logs set action = 'x' $$,
  'P0001', null, '資料庫擁有者也不能修改異動紀錄（INV-4）');
select throws_ok($$ delete from public.audit_logs $$,
  'P0001', null, '資料庫擁有者也不能刪除異動紀錄');
select throws_ok($$ truncate public.audit_logs $$,
  'P0001', null, '資料庫擁有者也不能清空異動紀錄');

select tests.as_service();
select throws_ok($$ update public.audit_logs set action = 'x' $$,
  'P0001', null, '管理金鑰不能修改異動紀錄（AC-9）');
select throws_ok($$ delete from public.audit_logs $$,
  'P0001', null, '管理金鑰不能刪除異動紀錄（AC-9）');
reset role;

select tests.login('xa_m');
select throws_ok($$ update public.audit_logs set action = 'x' $$,
  '42501', null, '登入的人不能修改異動紀錄');
select throws_ok($$ delete from public.audit_logs $$,
  '42501', null, '登入的人不能刪除異動紀錄');
select throws_ok(
  $$ insert into public.audit_logs (client_code, entity, action) values ('XA', 'cases', 'manual') $$,
  '42501', null, '登入的人不能直接新增異動紀錄');
reset role;

-- ════════════════════════════════════════════════════════════════════
-- 11. 異動紀錄自動寫入（AC-15；R-5；INV-11；STG-03、STG-05）
-- ════════════════════════════════════════════════════════════════════

select is((select count(*)::int from public.audit_logs
           where entity = 'cases' and entity_id = tests.id('case_xa') and action = 'create'
             and case_id = tests.id('case_xa') and client_code = 'XA'), 1,
  '新增案件自動寫一筆 create（STG-03）');
select ok((select login_user_id is null and login_email is null and acting_person_id is null
           from public.audit_logs
           where entity_id = tests.id('case_xa') and action = 'create'),
  '沒有權杖（系統）寫的紀錄，登入帳號與身分都是空的');

insert into public.cases (id, client_code, case_no, customer_name, is_imported)
values (tests.id('case_xa_imp'), 'XA', 'XA-2609-001', '虛構舊案', true);
select is((select count(*)::int from public.audit_logs
           where entity_id = tests.id('case_xa_imp') and action = 'import'), 1,
  '既有案件匯入寫 import（STG-05）');
select is((select count(*)::int from public.audit_logs
           where entity_id = tests.id('case_xa_imp') and action = 'create'), 0,
  '既有案件匯入不另寫 create');

-- 展示帳號切到 XA 業務，再用它的權杖改案件（模擬後端函式用呼叫者的權杖寫入）
select tests.login('demo');
select public.switch_identity(tests.pid('xa_s1'));
reset role;
select tests.claims_only('demo');

update public.cases set stage = '提案' where id = tests.id('case_xa');
update public.cases set status = '待補資料' where id = tests.id('case_xa');
update public.cases set owner_person_id = tests.pid('xa_s2') where id = tests.id('case_xa');
update public.cases set note = '只改備註' where id = tests.id('case_xa');

select results_eq(
  $$ select action, from_value, to_value
     from public.audit_logs
     where entity = 'cases' and entity_id = tests.id('case_xa') and action <> 'create'
     order by id $$,
  $$ values ('stage'::text, '可行性評估'::text, '提案'::text),
            ('status', '進行中', '待補資料'),
            ('owner', '0a000000-0000-0000-0000-000000000001', '0a000000-0000-0000-0000-000000000002') $$,
  '改階段、狀態、負責業務各寫一筆，記舊值與新值；只改備註不寫（AC-15）');
select is((select count(*)::int from public.audit_logs
           where entity_id = tests.id('case_xa') and action in ('stage', 'status', 'owner')
             and login_email = 'tst-demo@example.test'
             and login_user_id = '1d000000-0000-0000-0000-000000000001'
             and acting_person_id = tests.pid('xa_s1')), 3,
  '每筆記登入帳號（展示帳號）與當時身分（切換的人員）（R-5、DEMO-02）');

-- 把負責業務改回 xa_s1，後面的測試要用
update public.cases set owner_person_id = tests.pid('xa_s1') where id = tests.id('case_xa');
select set_config('request.jwt.claims', '', true);

select tests.as_service();
update public.cases set stage = '範圍確認' where id = tests.id('case_xb');
reset role;
select ok((select login_user_id is null and login_email is null and acting_person_id is null
           from public.audit_logs
           where entity_id = tests.id('case_xb') and action = 'stage'),
  '管理金鑰改的，登入帳號是空的（代表系統）');

select is((select count(*)::int from public.audit_logs
           where entity = 'quotes' and action = 'create' and client_code = 'XA'
             and case_id = tests.id('case_xa')), 1,
  '新增報價自動寫一筆 create');
update public.quotes set status = 'submitted' where client_code = 'XA';
update public.quotes set price_net = 200000 where client_code = 'XA';
select is((select count(*)::int from public.audit_logs
           where entity = 'quotes' and action = 'status' and client_code = 'XA'
             and from_value = 'draft' and to_value = 'submitted'), 1,
  '報價狀態改變寫一筆（STG-03）');
select is((select count(*)::int from public.audit_logs where entity = 'quotes' and client_code = 'XA'), 2,
  '只改報價金額不寫紀錄');

select is((select count(*)::int from public.audit_logs
           where entity = 'requirement_versions' and action = 'create' and client_code = 'XA'), 1,
  '新增需求單版本自動寫一筆 create');
update public.requirement_versions set status = 'confirmed' where client_code = 'XA';
update public.requirement_versions set field_values = '{"x": 1}'::jsonb where client_code = 'XA';
select is((select count(*)::int from public.audit_logs
           where entity = 'requirement_versions' and action = 'status' and client_code = 'XA'
             and from_value = 'pending' and to_value = 'confirmed'), 1,
  '需求單狀態改變寫一筆（STG-03）');
select is((select count(*)::int from public.audit_logs
           where entity = 'requirement_versions' and client_code = 'XA'), 2,
  '只改需求單內容不寫紀錄');

-- ════════════════════════════════════════════════════════════════════
-- 12. 人工操作補登（AC-16；STG-06）
-- ════════════════════════════════════════════════════════════════════

select tests.login('xa_s1');
select lives_ok(
  $$ select public.record_manual_action(tests.id('case_xa'), '電話確認客戶需求', '2026-10-13 15:00+08') $$,
  '負責業務補登人工操作（STG-06）');
select tests.login('xa_m');
select lives_ok(
  $$ select public.record_manual_action(tests.id('case_xa'), '主管代為補登', '2026-10-13 16:00+08') $$,
  '同公司業務主管可以補登');
select tests.login('xa_s2');
select throws_ok(
  $$ select public.record_manual_action(tests.id('case_xa'), '不是負責業務', now()) $$,
  '42501', null, '同公司但不是負責業務，不能補登');
select tests.login('xb_s1');
select throws_ok(
  $$ select public.record_manual_action(tests.id('case_xa'), '別家公司', now()) $$,
  '42501', null, '別家公司的案件不能補登');
select tests.login('xa_s1');
select throws_ok(
  $$ select public.record_manual_action(tests.id('case_xa'), '   ', now()) $$,
  '22023', null, '內容空白不能補登');
select tests.login('outsider');
select throws_ok(
  $$ select public.record_manual_action(tests.id('case_xa'), '外人', now()) $$,
  '42501', null, '名單外不能補登');
reset role;

select is((select count(*)::int from public.audit_logs
           where case_id = tests.id('case_xa') and action = 'manual'), 2,
  '兩次成功的補登各寫一筆 manual（AC-16）');
select is((select detail ->> 'content' from public.audit_logs
           where case_id = tests.id('case_xa') and action = 'manual'
             and acting_person_id = tests.pid('xa_s1')), '電話確認客戶需求',
  '補登紀錄記下內容');
select is((select (detail ->> 'done_at')::timestamptz from public.audit_logs
           where case_id = tests.id('case_xa') and action = 'manual'
             and acting_person_id = tests.pid('xa_s1')), '2026-10-13 15:00+08'::timestamptz,
  '補登紀錄記下實際處理時間');

-- ════════════════════════════════════════════════════════════════════
-- 13. 負責業務的判斷只有一個（AC-17；R-13；INV-11；PERM-03）
-- ════════════════════════════════════════════════════════════════════

select tests.login('xa_s1');
select is(app.is_case_owner(tests.id('case_xa')), true, '負責業務 → true（PERM-03）');
select is(app.is_case_owner(tests.id('case_xa2')), false, '沒有負責業務的案件 → false');
select tests.login('xa_s2');
select is(app.is_case_owner(tests.id('case_xa')), false, '同公司其他業務 → false');
select tests.login('xa_m');
select is(app.is_case_owner(tests.id('case_xa')), false, '業務主管 → false');
select tests.login('xa_g');
select is(app.is_case_owner(tests.id('case_xa')), false, '總經理 → false');
select tests.login('xb_s1');
select is(app.is_case_owner(tests.id('case_xa')), false, '別家公司的案件 → false');
select is(app.is_case_owner(tests.id('case_xb')), true, 'XB 業務是 XB 案件的負責業務 → true');
select tests.login('demo');
select public.switch_identity(tests.pid('xa_s1'));
select is(app.is_case_owner(tests.id('case_xa')), true, '展示帳號切到負責業務 → true');
select tests.login('outsider');
select is(app.is_case_owner(tests.id('case_xa')), false, '名單外 → false');

select tests.login('xa_s1');
select throws_ok(
  $$ select app.write_audit('XA', null, 'cases', null, 'manual', null, null, null) $$,
  '42501', null, '登入的人不能直接呼叫 app.write_audit()（AC-17）');
reset role;

-- ════════════════════════════════════════════════════════════════════
-- 14. 資料完整性：公司要對得上、信箱不重複、代碼限定
-- ════════════════════════════════════════════════════════════════════

-- 這一節用系統身分（沒有登入）測資料庫本身的限制，所以先清掉上一節留下的模擬登入
select set_config('request.jwt.claims', '', true);

select throws_ok(
  $$ insert into public.quotes (client_code, case_id, version_no) values ('XB', tests.id('case_xa'), 9) $$,
  '23503', null, '子資料的公司和案件的公司不同會被擋（INV-1）');
select throws_ok(
  $$ insert into public.cases (client_code, case_no, customer_name, owner_person_id)
     values ('XB', 'XB-2610-999', '虛構客戶', tests.pid('xa_s1')) $$,
  '23503', null, '負責業務要是同公司的人');
select throws_ok(
  $$ insert into public.demo_accounts (email) values ('TST-XA-S1@example.test') $$,
  '23505', null, '展示帳號的信箱不能和人員名單重複');
select throws_ok(
  $$ insert into public.people (client_code, name, system_role, email)
     values ('XA', '測試重複', 'sales', 'tst-demo@example.test') $$,
  '23505', null, '人員信箱不能和展示帳號重複');
select throws_ok(
  $$ insert into public.people (client_code, name, system_role, email)
     values ('XA', '測試角色', 'boss', 'tst-role@example.test') $$,
  '23514', null, '系統角色只能是 sales、manager、gm（PERM-01）');
select throws_ok(
  $$ update public.cases set stage = '亂寫的階段' where id = tests.id('case_xa') $$,
  '23514', null, '階段只能是 STG-01 的五個');
select throws_ok(
  $$ update public.cases set status = '亂寫的狀態' where id = tests.id('case_xa') $$,
  '23514', null, '狀態只能是 STG-02 的四個');

-- ════════════════════════════════════════════════════════════════════
-- 15. 檔案儲存區（INT-11；PERM-02）
-- ════════════════════════════════════════════════════════════════════

select ok(exists(select 1 from storage.buckets where id = 'quotes' and not public),
  '報價單儲存區存在，而且不公開');
select ok(exists(select 1 from storage.buckets where id = 'materials' and not public),
  '素材儲存區存在，而且不公開');

insert into storage.objects (bucket_id, name) values
  ('quotes', 'XA/XA-2610-001/1/tst-quote.pdf'),
  ('quotes', 'XB/XB-2610-001/1/tst-quote.pdf'),
  ('materials', 'XA/tst-batch/tst-note.txt');

select tests.login('xa_s1');
select is((select array_agg(name order by name) from storage.objects
           where bucket_id in ('quotes', 'materials')),
  array['XA/XA-2610-001/1/tst-quote.pdf'],
  'XA 只讀得到自己公司的報價單檔，讀不到素材（INT-11）');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('quotes', 'XA/tst-upload.pdf') $$,
  '42501', null, '登入的人不能直接上傳報價單檔（由後端函式寫入）');
reset role;

-- ════════════════════════════════════════════════════════════════════

select * from finish();

rollback;
