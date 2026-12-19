-- 步驟 9 補做：結案（未成交）的資料庫測試（pgTAP）
-- 規則：STG-02（任何階段都可以結案，寫「未成交」與原因）、STG-03（狀態變更寫異動紀錄：誰、什麼時候、從哪個到哪個；只能新增）、
--       PERM-02（只能動自己公司的案件）、PERM-03（權限跟著案件的負責業務走；PRD 角色表把「結案」列在業務）、DEMO-02
-- 跑法：supabase test db（要先 supabase start）。只用虛構公司 CA、CB 與 @example.test 信箱，最後 rollback。
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- ════════════════════════════════════════════════════════════════════
-- 0. 假資料與小工具
-- ════════════════════════════════════════════════════════════════════
insert into public.clients (code, name, industry, config_file, domain) values
  ('CA', '結案測試甲', '測試產業', 'sample', 'ca.example.test'),
  ('CB', '結案測試乙', '測試產業', 'sample', 'cb.example.test');

create schema ca_test;
grant usage on schema ca_test to anon, authenticated, service_role;

create table ca_test.users (who text primary key, email text not null, sub uuid not null, person_id uuid not null);
insert into ca_test.users values
  ('sales',   'ca-sales@example.test',   '5c000000-0000-0000-0000-000000000001', '4c000000-0000-0000-0000-000000000001'),
  ('sales2',  'ca-sales2@example.test',  '5c000000-0000-0000-0000-000000000002', '4c000000-0000-0000-0000-000000000002'),
  ('manager', 'ca-manager@example.test', '5c000000-0000-0000-0000-000000000003', '4c000000-0000-0000-0000-000000000003'),
  ('gm',      'ca-gm@example.test',      '5c000000-0000-0000-0000-000000000004', '4c000000-0000-0000-0000-000000000004'),
  ('b_sales', 'cb-sales@example.test',   '5d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000001');
grant select on ca_test.users to anon, authenticated, service_role;

insert into public.people (id, client_code, name, system_role, email, active) values
  ('4c000000-0000-0000-0000-000000000001', 'CA', '甲業務',   'sales',   'ca-sales@example.test',   true),
  ('4c000000-0000-0000-0000-000000000002', 'CA', '甲業務二', 'sales',   'ca-sales2@example.test',  true),
  ('4c000000-0000-0000-0000-000000000003', 'CA', '甲主管',   'manager', 'ca-manager@example.test', true),
  ('4c000000-0000-0000-0000-000000000004', 'CA', '甲總經理', 'gm',      'ca-gm@example.test',      true),
  ('4d000000-0000-0000-0000-000000000001', 'CB', '乙業務',   'sales',   'cb-sales@example.test',   true);

create function ca_test.pid(p_who text) returns uuid
language sql stable as $$ select person_id from ca_test.users where who = p_who $$;

create function ca_test.login(p_who text) returns void
language plpgsql as $$
declare
  u ca_test.users;
begin
  select * into strict u from ca_test.users where who = p_who;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', u.sub, 'email', u.email, 'role', 'authenticated')::text, true);
end $$;

create function ca_test.logout() returns void
language plpgsql as $$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
end $$;

create function ca_test.new_case(p_client text, p_case_no text, p_owner text, p_stage text, p_status text) returns uuid
language plpgsql as $$
declare
  v_case uuid := gen_random_uuid();
begin
  insert into public.cases (id, client_code, case_no, customer_name, owner_person_id, stage, status)
    values (v_case, p_client, p_case_no, '範例公司', ca_test.pid(p_owner), p_stage, p_status);
  return v_case;
end $$;

create function ca_test.case_id(p_case_no text) returns uuid
language sql stable as $$ select id from public.cases where case_no = p_case_no $$;

select ca_test.new_case('CA', 'CA-001', 'sales', '提案',       '進行中');     -- 驗證案例：提案階段結案，原因「預算不足」
select ca_test.new_case('CA', 'CA-002', 'sales', '可行性評估', '待補資料');   -- 待補資料也能結案
select ca_test.new_case('CA', 'CA-003', 'sales', '議價',       '進行中');
select ca_test.new_case('CA', 'CA-004', 'sales', '簽約',       '已成交');     -- 已成交不能再結案
select ca_test.new_case('CA', 'CA-005', null,    '可行性評估', '待補資料');   -- 還沒指派負責業務
select ca_test.new_case('CB', 'CB-001', 'b_sales', '提案',     '進行中');     -- 別家

-- 前端不能直接改案件表（6-d 說明）：只有函式能結案
select ok(has_function_privilege('authenticated', 'public.close_case(uuid, text)', 'execute'), '登入者可以呼叫 close_case');
select ok(not has_function_privilege('anon', 'public.close_case(uuid, text)', 'execute'), '沒登入不能呼叫 close_case');

-- ════════════════════════════════════════════════════════════════════
-- 1. 權限（PERM-02、PERM-03）
-- ════════════════════════════════════════════════════════════════════
select ca_test.login('sales2');
select throws_ok($$ select public.close_case(ca_test.case_id('CA-001'), '預算不足') $$, '42501',
  '只有這個案件的負責業務能結案', '同公司其他業務不能結案（PERM-03）');
select ca_test.login('manager');
select throws_ok($$ select public.close_case(ca_test.case_id('CA-001'), '預算不足') $$, '42501',
  '只有這個案件的負責業務能結案', '業務主管不能結案（PRD 角色表：結案是業務的工作）');
select ca_test.login('gm');
select throws_ok($$ select public.close_case(ca_test.case_id('CA-001'), '預算不足') $$, '42501',
  '只有這個案件的負責業務能結案', '總經理不能結案');
select ca_test.login('sales');
select throws_ok($$ select public.close_case(ca_test.case_id('CA-005'), '預算不足') $$, '42501',
  '只有這個案件的負責業務能結案', '還沒指派負責業務的案件誰都不能結案');
select ca_test.login('b_sales');
select throws_ok($$ select public.close_case((select id from public.cases where case_no = 'CA-001'), '預算不足') $$, '42501',
  '找不到這個案件', '別家業務碰不到這家的案件（PERM-02）');
select ca_test.logout();
select is((select status from public.cases where case_no = 'CA-001'), '進行中', '被擋下的都沒有改到狀態');

-- ════════════════════════════════════════════════════════════════════
-- 2. 原因必填、已結案不能再結（STG-02）
-- ════════════════════════════════════════════════════════════════════
select ca_test.login('sales');
select throws_ok($$ select public.close_case(ca_test.case_id('CA-001'), '   ') $$, '22023',
  '請寫未成交原因', '原因空白擋下');
select throws_ok($$ select public.close_case(ca_test.case_id('CA-001'), null) $$, '22023',
  '請寫未成交原因', '原因沒填擋下');
select throws_ok($$ select public.close_case(ca_test.case_id('CA-001'), repeat('長', 501)) $$, '22023',
  '未成交原因最多 500 字', '原因太長擋下');
select throws_ok($$ select public.close_case(ca_test.case_id('CA-004'), '預算不足') $$, '22023',
  '案件已經是「已成交」，不能再結案', '已成交的不能結案');

-- ════════════════════════════════════════════════════════════════════
-- 3. 結案：任何階段、進行中或待補資料都可以（STG-02）
-- ════════════════════════════════════════════════════════════════════
select is(public.close_case(ca_test.case_id('CA-001'), '  預算不足 ')->>'status', '未成交結案', '提案階段結案（STG-02 驗證案例）');
select ca_test.logout();
select results_eq($$ select stage, status, close_reason from public.cases where case_no = 'CA-001' $$,
  $$ values ('提案'::text, '未成交結案'::text, '預算不足'::text) $$, '階段不動，狀態改成未成交結案，原因去掉前後空白');

select ca_test.login('sales');
select is(public.close_case(ca_test.case_id('CA-002'), '客戶改用自家人力')->>'status', '未成交結案', '待補資料的案件也能結案');
select is(public.close_case(ca_test.case_id('CA-003'), '價格談不攏')->>'status', '未成交結案', '議價階段也能結案');
select throws_ok($$ select public.close_case(ca_test.case_id('CA-001'), '預算不足') $$, '22023',
  '案件已經是「未成交結案」，不能再結案', '已結案的不能再結一次');
select throws_ok($$ select public.mark_case_stage(ca_test.case_id('CA-003'), '簽約') $$, '22023',
  '案件狀態是「未成交結案」，不能再標記階段', '結案後不能再標記階段（mark_case_stage 原本的檢查）');
select ca_test.logout();

-- ════════════════════════════════════════════════════════════════════
-- 4. 異動紀錄（STG-03、DEMO-02）
-- ════════════════════════════════════════════════════════════════════
select results_eq($$
  select a.action, a.from_value, a.to_value, a.acting_person_id, a.login_email
  from public.audit_logs a where a.case_id = ca_test.case_id('CA-001') and a.entity = 'cases' and a.action <> 'create' order by a.id $$,
  $$ values ('status'::text, '進行中'::text, '未成交結案'::text, '4c000000-0000-0000-0000-000000000001'::uuid, 'ca-sales@example.test'::text) $$,
  '結案寫一筆狀態異動紀錄：從進行中到未成交結案，記下是誰');
select results_eq($$
  select a.detail->>'close_reason' from public.audit_logs a
  where a.case_id = ca_test.case_id('CA-001') and a.entity = 'cases' and a.action = 'status' $$,
  $$ values ('預算不足'::text) $$, '異動紀錄也記下原因');
select results_eq($$
  select a.action, a.from_value, a.to_value from public.audit_logs a
  where a.case_id = ca_test.case_id('CA-002') and a.entity = 'cases' and a.action <> 'create' order by a.id $$,
  $$ values ('status'::text, '待補資料'::text, '未成交結案'::text) $$, '待補資料結案的紀錄從待補資料開始');

select * from finish();
rollback;
