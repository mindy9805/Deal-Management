-- 步驟 6-c 資料庫測試：報價信寄出後記下「已寄出」、寄出日與寄信紀錄（pgTAP）
-- 規則：QUOTE-06、APV-01、APV-08、STG-01、FUP-08、PERM-02、PERM-03、CORE-05
-- 設計：A-098 R-9、R-10、INV-1、INV-4；A-104 的變更（finish_quote_send）
-- 跑法：supabase test db（要先 supabase start）。只用虛構公司 SX、SY 與 @example.test 信箱，最後 rollback。
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- ════════════════════════════════════════════════════════════════════
-- 0. 假資料與小工具
-- ════════════════════════════════════════════════════════════════════
insert into public.clients (code, name, industry, config_file, domain) values
  ('SX', '寄出測試甲', '測試產業', 'sample', 'sx.example.test'),
  ('SY', '寄出測試乙', '測試產業', 'sample', 'sy.example.test');

create schema qs_test;
grant usage on schema qs_test to anon, authenticated, service_role;

create table qs_test.users (who text primary key, email text not null, sub uuid not null, person_id uuid not null);
insert into qs_test.users values
  ('sales',   'qs-sales@example.test',   '5c000000-0000-0000-0000-000000000001', '4c000000-0000-0000-0000-000000000001'),
  ('sales2',  'qs-sales2@example.test',  '5c000000-0000-0000-0000-000000000002', '4c000000-0000-0000-0000-000000000002'),
  ('gm',      'qs-gm@example.test',      '5c000000-0000-0000-0000-000000000003', '4c000000-0000-0000-0000-000000000003'),
  ('y_sales', 'qs-y-sales@example.test', '5d000000-0000-0000-0000-000000000001', '4d000000-0000-0000-0000-000000000001');
grant select on qs_test.users to anon, authenticated, service_role;

insert into public.people (id, client_code, name, system_role, email, active) values
  ('4c000000-0000-0000-0000-000000000001', 'SX', '甲業務',   'sales', 'qs-sales@example.test',   true),
  ('4c000000-0000-0000-0000-000000000002', 'SX', '甲業務二', 'sales', 'qs-sales2@example.test',  true),
  ('4c000000-0000-0000-0000-000000000003', 'SX', '甲總經理', 'gm',    'qs-gm@example.test',      true),
  ('4d000000-0000-0000-0000-000000000001', 'SY', '乙業務',   'sales', 'qs-y-sales@example.test', true);

insert into public.industry_configs (id, client_code, config_name, version_no, status, content) values
  ('7c000000-0000-0000-0000-000000000030', 'SX', 'sample', 1, 'active',
   '{"reminders":[{"row":2,"code":"quote_valid_days","name":"報價有效期","value":"30","unit":"天"}]}');

create function qs_test.pid(p_who text) returns uuid
language sql stable as $$ select person_id from qs_test.users where who = p_who $$;

create function qs_test.login(p_who text) returns void
language plpgsql as $$
declare
  u qs_test.users;
begin
  select * into strict u from qs_test.users where who = p_who;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', u.sub, 'email', u.email, 'role', 'authenticated')::text, true);
end $$;

create function qs_test.logout() returns void
language plpgsql as $$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
end $$;

create function qs_test.as_backend() returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'service_role', true);
end $$;

create function qs_test.base(p_date date) returns void
language sql as $$ update public.system_settings set base_date = p_date where id = 1 $$;

-- 一件案件＋試算＋第 1 版報價：核准 → 負責業務按寄出第一步帶入單號 → 存檔（6-a、6-b 的流程）
create function qs_test.ready_case(p_case_no text, p_owner text) returns uuid
language plpgsql as $$
declare
  v_case uuid := gen_random_uuid();
  v_calc uuid := gen_random_uuid();
  v_quote uuid := gen_random_uuid();
begin
  insert into public.cases (id, client_code, case_no, customer_name, owner_person_id, stage)
    values (v_case, 'SX', p_case_no, '範例公司', qs_test.pid(p_owner), '提案');
  insert into public.calc_results (id, client_code, case_id, industry_config_id, status, inputs)
    values (v_calc, 'SX', v_case, '7c000000-0000-0000-0000-000000000030', 'ok', '{"field_values":{},"manual_items":[]}');
  insert into public.quotes (id, client_code, case_id, version_no, calc_result_id, price_net, tax, gross, margin,
      approval_level, status, summary)
    values (v_quote, 'SX', v_case, 1, v_calc, 100000, 5000, 105000, 0.30, 'manager', 'draft', '{"floor_price":90000}');
  update public.quotes set status = 'submitted' where id = v_quote;
  update public.quotes set status = 'approved' where id = v_quote;
  perform qs_test.login(p_owner);
  perform public.prepare_quote_send(v_quote);
  perform qs_test.logout();
  update public.quotes q set files = jsonb_build_object(
      'pdf',  jsonb_build_object('path', 'SX/' || p_case_no || '/v1/' || q.quote_no || '.pdf',  'sha256', repeat('a', 64)),
      'docx', jsonb_build_object('path', 'SX/' || p_case_no || '/v1/' || q.quote_no || '.docx', 'sha256', repeat('b', 64)))
    where q.id = v_quote;
  return v_quote;
end $$;

-- 寄信出口寫的寄信紀錄（只有寄信出口能寫 mail_logs；這裡用資料庫管理者模擬它寫好的那一筆）
create function qs_test.mail_log(p_quote uuid, p_status text default 'sent', p_kind text default 'quote',
  p_client text default 'SX', p_sent_on date default '2026-10-14') returns uuid
language plpgsql as $$
declare
  v_id uuid := gen_random_uuid();
begin
  insert into public.mail_logs (id, client_code, case_id, kind, ref_id, actual_to, status, sent_on, subject)
    select v_id, p_client, case when p_client = 'SX' then q.case_id end, p_kind, p_quote, array['box@example.test'], p_status, p_sent_on, '[測試] 報價單'
    from public.quotes q where q.id = p_quote;
  return v_id;
end $$;

create function qs_test.finish(p_who text, p_quote uuid, p_log uuid, p_sent_on date default '2026-10-14') returns jsonb
language plpgsql as $$
declare
  v jsonb;
begin
  perform qs_test.as_backend();
  v := public.finish_quote_send(qs_test.pid(p_who), p_quote, p_log, p_sent_on);
  perform qs_test.logout();
  return v;
end $$;

grant execute on all functions in schema qs_test to authenticated, service_role;
select qs_test.base('2026-10-14');

create temp table qs_ids (name text primary key, id uuid);
grant all on qs_ids to authenticated, service_role;
create function qs_test.id(p_name text) returns uuid
language sql stable as $$ select id from qs_ids where name = p_name $$;
grant execute on function qs_test.id(text) to authenticated, service_role;

-- ════════════════════════════════════════════════════════════════════
-- 1. 誰能呼叫：只有後端（管理金鑰）；登入者不能自己把報價改成已寄出（TECH-03、INV-1）
-- ════════════════════════════════════════════════════════════════════
select ok(not has_function_privilege('authenticated', 'public.finish_quote_send(uuid, uuid, uuid, date)', 'execute'), '登入者不能直接記寄出');
select ok(not has_function_privilege('anon', 'public.finish_quote_send(uuid, uuid, uuid, date)', 'execute'), '沒登入的人不能記寄出');
select ok(has_function_privilege('service_role', 'public.finish_quote_send(uuid, uuid, uuid, date)', 'execute'), '後端函式可以記寄出');

-- ════════════════════════════════════════════════════════════════════
-- 2. 正常寄出：已核准、帶入今天的單號、存好檔、寄信紀錄是這一版的報價信而且已寄出（QUOTE-06、R-9）
-- ════════════════════════════════════════════════════════════════════
insert into qs_ids select 'q1', qs_test.ready_case('QS-001', 'sales');
insert into qs_ids select 'log1', qs_test.mail_log(qs_test.id('q1'));

select is(qs_test.finish('sales', qs_test.id('q1'), qs_test.id('log1')) ->> 'status', 'sent', '回傳已寄出');
select is((select status from public.quotes where id = qs_test.id('q1')), 'sent', '這一版改成已寄出');
select is((select sent_on from public.quotes where id = qs_test.id('q1')), '2026-10-14'::date, '寄出日＝基準日（CORE-05）');
select is((select mail_log_id from public.quotes where id = qs_test.id('q1')), qs_test.id('log1'), '記下寄信紀錄');
select is((select quote_no from public.quotes where id = qs_test.id('q1')), 'Q-SX-261014-01', '單號不變');
select is((select stage from public.cases c join public.quotes q on q.case_id = c.id where q.id = qs_test.id('q1')), '提案', '寄出後案子仍在提案（STG-01、R-10）');
select ok(exists (select 1 from public.audit_logs a where a.entity = 'quotes' and a.entity_id = qs_test.id('q1') and a.action = 'status' and a.to_value = 'sent'),
  '異動紀錄記下已核准 → 已寄出（STG-03）');

-- 重按（上次記錄成功、畫面沒收到回應）：同一筆寄信紀錄直接回傳，不出錯也不重寫
select is(qs_test.finish('sales', qs_test.id('q1'), qs_test.id('log1')) ->> 'status', 'sent', '同一筆重記不出錯');
select throws_ok($$ select qs_test.finish('sales', qs_test.id('q1'), qs_test.mail_log(qs_test.id('q1'), 'failed')) $$,
  '55000', null, '已寄出的版本不能換成別筆寄信紀錄');

-- ════════════════════════════════════════════════════════════════════
-- 3. 誰能記：只有這個案件的在職負責業務（APV-01、PERM-03）；別家的人更不行（PERM-02）
-- ════════════════════════════════════════════════════════════════════
insert into qs_ids select 'q2', qs_test.ready_case('QS-002', 'sales');
insert into qs_ids select 'log2', qs_test.mail_log(qs_test.id('q2'));
select throws_ok($$ select qs_test.finish('sales2', qs_test.id('q2'), qs_test.id('log2')) $$, '42501', null, '不是負責業務不能記');
select throws_ok($$ select qs_test.finish('gm', qs_test.id('q2'), qs_test.id('log2')) $$, '42501', null, '總經理不能記');
select throws_ok($$ select qs_test.finish('y_sales', qs_test.id('q2'), qs_test.id('log2')) $$, '42501', null, '別家的業務不能記');
select is((select status from public.quotes where id = qs_test.id('q2')), 'approved', '擋下後狀態不變');

-- ════════════════════════════════════════════════════════════════════
-- 4. 寄信紀錄要對得上：這一版的報價信、已寄出、同一家、寄出日＝報價日（INV-1、FUP-08、CORE-05）
-- ════════════════════════════════════════════════════════════════════
select throws_ok($$ select qs_test.finish('sales', qs_test.id('q2'), qs_test.mail_log(qs_test.id('q2'), 'failed')) $$,
  '55000', null, '寄送失敗的紀錄不能記成已寄出（FUP-08）');
insert into qs_ids select 'q5', qs_test.ready_case('QS-005', 'sales');
select throws_ok($$ select qs_test.finish('sales', qs_test.id('q5'), qs_test.mail_log(qs_test.id('q5'), 'sending')) $$,
  '55000', null, '結果不明（寄送中）的紀錄不能記成已寄出');
select throws_ok($$ select qs_test.finish('sales', qs_test.id('q2'), qs_test.id('log1')) $$,
  '22023', null, '別一版的寄信紀錄不能拿來用');
select throws_ok($$ select qs_test.finish('sales', qs_test.id('q2'), qs_test.mail_log(qs_test.id('q2'), 'failed', 'followup')) $$,
  '22023', null, '不是報價信的寄信紀錄不能拿來用');
select throws_ok($$ select qs_test.finish('sales', qs_test.id('q2'), gen_random_uuid()) $$,
  '22023', null, '找不到的寄信紀錄擋下');
insert into qs_ids select 'q6', qs_test.ready_case('QS-006', 'sales');
select throws_ok($$ select qs_test.finish('sales', qs_test.id('q6'), qs_test.mail_log(qs_test.id('q6'), 'sent', 'quote', 'SY')) $$,
  '22023', null, '別家公司的寄信紀錄不能拿來用，即使指到這一版報價（PERM-02；A-104 審查 #5）');
select is((select status from public.quotes where id = qs_test.id('q6')), 'approved', '別家紀錄被擋下後，這一版還是已核准、沒有記成已寄出');
select throws_ok($$ select qs_test.finish('sales', qs_test.id('q2'), qs_test.id('log2'), '2026-10-15') $$,
  '55000', null, '寄出日和報價日不同擋下');

-- ════════════════════════════════════════════════════════════════════
-- 5. 什麼時候能記：已核准、帶入了單號、存好 PDF（APV-01、APV-08、QUOTE-06）
-- ════════════════════════════════════════════════════════════════════
insert into qs_ids select 'nofile', qs_test.ready_case('QS-003', 'sales');
update public.quotes set files = null where id = qs_test.id('nofile');
select throws_ok($$ select qs_test.finish('sales', qs_test.id('nofile'), qs_test.mail_log(qs_test.id('nofile'))) $$,
  '55000', null, '沒有存檔不能記寄出');

insert into qs_ids select 'draft', gen_random_uuid();
insert into public.cases (id, client_code, case_no, customer_name, owner_person_id, stage)
  values ('6c000000-0000-0000-0000-000000000001', 'SX', 'QS-004', '範例公司', qs_test.pid('sales'), '提案');
insert into public.quotes (id, client_code, case_id, version_no, price_net, tax, gross, approval_level, status)
  values (qs_test.id('draft'), 'SX', '6c000000-0000-0000-0000-000000000001', 1, 100, 5, 105, 'manager', 'draft');
select throws_ok($$ select qs_test.finish('sales', qs_test.id('draft'), qs_test.mail_log(qs_test.id('draft'))) $$,
  '55000', null, '草稿不能記成已寄出（沒核准不能寄，APV-01）');

update public.quotes set status = 'submitted' where id = qs_test.id('draft');
select throws_ok($$ select qs_test.finish('sales', qs_test.id('draft'), qs_test.mail_log(qs_test.id('draft'))) $$,
  '55000', null, '送核中不能記成已寄出');

select * from finish();
rollback;
