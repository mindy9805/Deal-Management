-- 步驟 6-b 資料庫測試：報價單檔案存檔（記下 PDF 與 docx 的路徑與雜湊值）、已寄出的檔案與寄出紀錄鎖住、鎖定的版本不能刪（pgTAP）
-- 規則：QUOTE-06、APV-08、TECH-02、APV-01、PERM-02、PERM-03、CORE-05
-- 設計：A-098 R-8、INV-1；tracker T-5（A-101 審查留下的兩項保護）
-- 跑法：supabase test db（要先 supabase start）。只用虛構公司 SQ、SR 與 @example.test 信箱，最後 rollback。
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- ════════════════════════════════════════════════════════════════════
-- 0. 假資料與小工具
-- ════════════════════════════════════════════════════════════════════
insert into public.clients (code, name, industry, config_file, domain) values
  ('SQ', '存檔測試甲', '測試產業', 'sample', 'sq.example.test'),
  ('SR', '存檔測試乙', '測試產業', 'sample', 'sr.example.test');

create schema qf_test;
grant usage on schema qf_test to anon, authenticated, service_role;

create table qf_test.users (who text primary key, email text not null, sub uuid not null, person_id uuid not null);
insert into qf_test.users values
  ('sales',   'qf-sales@example.test',   '5a000000-0000-0000-0000-000000000001', '4a000000-0000-0000-0000-000000000001'),
  ('sales2',  'qf-sales2@example.test',  '5a000000-0000-0000-0000-000000000002', '4a000000-0000-0000-0000-000000000002'),
  ('gm',      'qf-gm@example.test',      '5a000000-0000-0000-0000-000000000003', '4a000000-0000-0000-0000-000000000003'),
  ('gone',    'qf-gone@example.test',    '5a000000-0000-0000-0000-000000000004', '4a000000-0000-0000-0000-000000000004'),
  ('r_sales', 'qf-r-sales@example.test', '5b000000-0000-0000-0000-000000000001', '4b000000-0000-0000-0000-000000000001');
grant select on qf_test.users to anon, authenticated, service_role;

insert into public.people (id, client_code, name, system_role, email, active) values
  ('4a000000-0000-0000-0000-000000000001', 'SQ', '甲業務',     'sales', 'qf-sales@example.test',   true),
  ('4a000000-0000-0000-0000-000000000002', 'SQ', '甲業務二',   'sales', 'qf-sales2@example.test',  true),
  ('4a000000-0000-0000-0000-000000000003', 'SQ', '甲總經理',   'gm',    'qf-gm@example.test',      true),
  ('4a000000-0000-0000-0000-000000000004', 'SQ', '甲離職業務', 'sales', 'qf-gone@example.test',    true),
  ('4b000000-0000-0000-0000-000000000001', 'SR', '乙業務',     'sales', 'qf-r-sales@example.test', true);

insert into public.industry_configs (id, client_code, config_name, version_no, status, content) values
  ('7a000000-0000-0000-0000-000000000030', 'SQ', 'sample', 1, 'active',
   '{"reminders":[{"row":2,"code":"quote_valid_days","name":"報價有效期","value":"30","unit":"天"}]}');

create function qf_test.pid(p_who text) returns uuid
language sql stable as $$ select person_id from qf_test.users where who = p_who $$;

create function qf_test.login(p_who text) returns void
language plpgsql as $$
declare
  u qf_test.users;
begin
  select * into strict u from qf_test.users where who = p_who;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', u.sub, 'email', u.email, 'role', 'authenticated')::text, true);
end $$;

create function qf_test.logout() returns void
language plpgsql as $$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
end $$;

-- 後端函式用管理金鑰呼叫（service_role）
create function qf_test.as_backend() returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'service_role', true);
end $$;

create function qf_test.base(p_date date) returns void
language sql as $$ update public.system_settings set base_date = p_date where id = 1 $$;

-- 一件案件＋試算＋第 1 版報價，核准後由負責業務按「寄出」第一步帶入單號（6-a 的 prepare_quote_send）
create function qf_test.approved_case(p_case_no text, p_owner text) returns uuid
language plpgsql as $$
declare
  v_case uuid := gen_random_uuid();
  v_calc uuid := gen_random_uuid();
  v_quote uuid := gen_random_uuid();
begin
  insert into public.cases (id, client_code, case_no, customer_name, owner_person_id, stage)
    values (v_case, 'SQ', p_case_no, '範例公司', qf_test.pid(p_owner), '提案');
  insert into public.calc_results (id, client_code, case_id, industry_config_id, status, inputs)
    values (v_calc, 'SQ', v_case, '7a000000-0000-0000-0000-000000000030', 'ok', '{"field_values":{},"manual_items":[]}');
  insert into public.quotes (id, client_code, case_id, version_no, calc_result_id, price_net, tax, gross, margin,
      approval_level, status, summary)
    values (v_quote, 'SQ', v_case, 1, v_calc, 100000, 5000, 105000, 0.30, 'manager', 'draft', '{"floor_price":90000}');
  update public.quotes set status = 'submitted' where id = v_quote;
  update public.quotes set status = 'approved' where id = v_quote;
  return v_quote;
end $$;

create function qf_test.prepare(p_quote uuid, p_who text) returns jsonb
language plpgsql as $$
declare
  v jsonb;
begin
  perform qf_test.login(p_who);
  v := public.prepare_quote_send(p_quote);
  perform qf_test.logout();
  return v;
end $$;

-- 照規定的路徑組出 files：<代碼>/<案件編號>/v<版本>/<單號>.pdf、.docx（設計 R-8）
create function qf_test.files(p_quote uuid, p_pdf_sha text default repeat('a', 64), p_docx_sha text default repeat('b', 64))
returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'pdf',  jsonb_build_object('path', q.client_code || '/' || c.case_no || '/v' || q.version_no || '/' || q.quote_no || '.pdf',  'sha256', p_pdf_sha),
    'docx', jsonb_build_object('path', q.client_code || '/' || c.case_no || '/v' || q.version_no || '/' || q.quote_no || '.docx', 'sha256', p_docx_sha))
  from public.quotes q join public.cases c on c.id = q.case_id where q.id = p_quote
$$;

create function qf_test.record(p_who text, p_quote uuid, p_files jsonb) returns jsonb
language plpgsql as $$
declare
  v jsonb;
begin
  perform qf_test.as_backend();
  v := public.record_quote_files(qf_test.pid(p_who), p_quote, p_files);
  perform qf_test.logout();
  return v;
end $$;

grant execute on all functions in schema qf_test to authenticated, service_role;
select qf_test.base('2026-10-14');

-- ════════════════════════════════════════════════════════════════════
-- 1. 誰能呼叫：只有後端（管理金鑰）；登入者不能直接寫檔案紀錄（TECH-03、INV-10）
-- ════════════════════════════════════════════════════════════════════
select ok(not has_function_privilege('authenticated', 'public.record_quote_files(uuid, uuid, jsonb)', 'execute'), '登入者不能直接記檔案');
select ok(not has_function_privilege('anon', 'public.record_quote_files(uuid, uuid, jsonb)', 'execute'), '沒登入的人不能記檔案');
select ok(has_function_privilege('service_role', 'public.record_quote_files(uuid, uuid, jsonb)', 'execute'), '後端函式可以記檔案');

-- ════════════════════════════════════════════════════════════════════
-- 2. 正常存檔：已核准、已帶入今天的單號 → 記下兩個檔的路徑與雜湊值（QUOTE-06、APV-08、R-8）
-- ════════════════════════════════════════════════════════════════════
create temp table qf_ids (name text primary key, id uuid);
grant all on qf_ids to authenticated, service_role;
insert into qf_ids select 'q1', qf_test.approved_case('QF-001', 'sales');
select qf_test.prepare((select id from qf_ids where name = 'q1'), 'sales');

select is((select quote_no from public.quotes where id = (select id from qf_ids where name = 'q1')), 'Q-SQ-261014-01', '前提：6-a 已帶入單號');
select is(
  qf_test.record('sales', (select id from qf_ids where name = 'q1'), qf_test.files((select id from qf_ids where name = 'q1')))->'files',
  '{"pdf":{"path":"SQ/QF-001/v1/Q-SQ-261014-01.pdf","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},"docx":{"path":"SQ/QF-001/v1/Q-SQ-261014-01.docx","sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}}'::jsonb,
  '回傳記下的路徑與雜湊值');
select is((select files from public.quotes where id = (select id from qf_ids where name = 'q1')),
  qf_test.files((select id from qf_ids where name = 'q1')), 'quotes.files 存的是同一份');
select is((select status from public.quotes where id = (select id from qf_ids where name = 'q1')), 'approved', '存檔不改狀態（寄出在 6-c）');

-- 同一天重按（上次沒寄成）：還沒寄出，可以換成新的檔案（設計「重複按與回復」）
select lives_ok($$ select qf_test.record('sales', (select id from qf_ids where name = 'q1'),
  qf_test.files((select id from qf_ids where name = 'q1'), repeat('c', 64), repeat('d', 64))) $$, '還沒寄出，同一天可以重存');
select is((select files->'pdf'->>'sha256' from public.quotes where id = (select id from qf_ids where name = 'q1')), repeat('c', 64), '換成新的雜湊值');

-- ════════════════════════════════════════════════════════════════════
-- 3. 誰能存：只有這個案件的在職負責業務（APV-01、PERM-03）；別家的人更不行（PERM-02）
-- ════════════════════════════════════════════════════════════════════
select throws_ok($$ select qf_test.record('sales2', (select id from qf_ids where name = 'q1'), qf_test.files((select id from qf_ids where name = 'q1'))) $$,
  '42501', null, '不是負責業務不能存');
select throws_ok($$ select qf_test.record('gm', (select id from qf_ids where name = 'q1'), qf_test.files((select id from qf_ids where name = 'q1'))) $$,
  '42501', null, '總經理不能存（只有負責業務能寄出）');
select throws_ok($$ select qf_test.record('r_sales', (select id from qf_ids where name = 'q1'), qf_test.files((select id from qf_ids where name = 'q1'))) $$,
  '42501', null, '別家的業務不能存');
insert into qf_ids select 'gone', qf_test.approved_case('QF-002', 'gone');
select qf_test.prepare((select id from qf_ids where name = 'gone'), 'gone');
update public.people set active = false where id = qf_test.pid('gone');
select throws_ok($$ select qf_test.record('gone', (select id from qf_ids where name = 'gone'), qf_test.files((select id from qf_ids where name = 'gone'))) $$,
  '42501', null, '已停用的負責業務不能存');

-- ════════════════════════════════════════════════════════════════════
-- 4. 檔案資料要對：兩個檔都要有、路徑照規定、雜湊值是 64 碼小寫十六進位（R-8）
-- ════════════════════════════════════════════════════════════════════
select throws_ok($$ select qf_test.record('sales', (select id from qf_ids where name = 'q1'),
  qf_test.files((select id from qf_ids where name = 'q1')) - 'docx') $$, '22023', null, '少了 docx 擋下');
select throws_ok($$ select qf_test.record('sales', (select id from qf_ids where name = 'q1'),
  qf_test.files((select id from qf_ids where name = 'q1')) || '{"xlsx":{"path":"x","sha256":"x"}}') $$, '22023', null, '多了別的檔擋下');
select throws_ok($$ select qf_test.record('sales', (select id from qf_ids where name = 'q1'),
  jsonb_set(qf_test.files((select id from qf_ids where name = 'q1')), '{pdf,path}', '"SR/QF-001/v1/Q-SQ-261014-01.pdf"')) $$,
  '22023', null, '路徑放到別家的資料夾擋下');
select throws_ok($$ select qf_test.record('sales', (select id from qf_ids where name = 'q1'),
  jsonb_set(qf_test.files((select id from qf_ids where name = 'q1')), '{pdf,path}', '"SQ/QF-001/v1/../v2/Q-SQ-261014-01.pdf"')) $$,
  '22023', null, '路徑不照規定擋下');
select throws_ok($$ select qf_test.record('sales', (select id from qf_ids where name = 'q1'),
  jsonb_set(qf_test.files((select id from qf_ids where name = 'q1')), '{pdf,path}', '"SQ/QF-001/v1/Q-SQ-261014-02.pdf"')) $$,
  '22023', null, '檔名不是這一版的單號擋下');
select throws_ok($$ select qf_test.record('sales', (select id from qf_ids where name = 'q1'),
  qf_test.files((select id from qf_ids where name = 'q1'), repeat('A', 64))) $$, '22023', null, '雜湊值要小寫十六進位');
select throws_ok($$ select qf_test.record('sales', (select id from qf_ids where name = 'q1'),
  qf_test.files((select id from qf_ids where name = 'q1'), repeat('a', 63))) $$, '22023', null, '雜湊值要 64 碼');

-- ════════════════════════════════════════════════════════════════════
-- 5. 什麼時候能存：已核准、而且今天按過「寄出」第一步（APV-08、QUOTE-03、CORE-05）
-- ════════════════════════════════════════════════════════════════════
insert into qf_ids select 'unprepared', qf_test.approved_case('QF-003', 'sales');
select throws_ok($$ select qf_test.record('sales', (select id from qf_ids where name = 'unprepared'),
  '{"pdf":{"path":"SQ/QF-003/v1/.pdf","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},"docx":{"path":"SQ/QF-003/v1/.docx","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}') $$,
  '55000', null, '還沒帶入單號不能存');

insert into qf_ids select 'draft', gen_random_uuid();
insert into public.cases (id, client_code, case_no, customer_name, owner_person_id, stage)
  values ('6a000000-0000-0000-0000-000000000001', 'SQ', 'QF-004', '範例公司', qf_test.pid('sales'), '提案');
insert into public.quotes (id, client_code, case_id, version_no, price_net, tax, gross, approval_level, status, quote_no, quote_date, valid_until)
  values ((select id from qf_ids where name = 'draft'), 'SQ', '6a000000-0000-0000-0000-000000000001', 1, 100, 5, 105, 'manager', 'draft',
          'Q-SQ-261014-09', '2026-10-14', '2026-11-13');
select throws_ok($$ select qf_test.record('sales', (select id from qf_ids where name = 'draft'), qf_test.files((select id from qf_ids where name = 'draft'))) $$,
  '55000', null, '草稿不能存（沒核准不能寄，APV-01）');

-- 隔天才存：報價日不是今天，要重新按寄出（單號與日期重新產生，設計 R-7）
select qf_test.base('2026-10-15');
select throws_ok($$ select qf_test.record('sales', (select id from qf_ids where name = 'q1'), qf_test.files((select id from qf_ids where name = 'q1'))) $$,
  '55000', null, '報價日不是今天，不能存');
select qf_test.base('2026-10-14');

-- ════════════════════════════════════════════════════════════════════
-- 6. 已寄出：檔案、寄出日、寄信紀錄都鎖住，管理金鑰也改不了（INV-1、APV-08）
-- ════════════════════════════════════════════════════════════════════
update public.quotes set status = 'sent', sent_on = '2026-10-14' where id = (select id from qf_ids where name = 'q1');
select throws_ok($$ select qf_test.record('sales', (select id from qf_ids where name = 'q1'), qf_test.files((select id from qf_ids where name = 'q1'), repeat('e', 64))) $$,
  '55000', null, '已寄出的版本不能再存檔');
select throws_ok($$ update public.quotes set files = '{}' where id = (select id from qf_ids where name = 'q1') $$,
  '55000', null, '已寄出的檔案紀錄不能改');
select throws_ok($$ update public.quotes set sent_on = '2026-10-15' where id = (select id from qf_ids where name = 'q1') $$,
  '55000', null, '已寄出的寄出日不能改');
select throws_ok($$ update public.quotes set mail_log_id = null, files = null where id = (select id from qf_ids where name = 'q1') $$,
  '55000', null, '已寄出的檔案紀錄不能清掉');
select is((select files->'pdf'->>'sha256' from public.quotes where id = (select id from qf_ids where name = 'q1')), repeat('c', 64), '檔案紀錄沒被換掉');

-- 寄出那一刻（已核准 → 已寄出）可以同時寫寄出日（6-c 的 finish_quote_send 會這樣做）
update public.quotes set status = 'sent', sent_on = '2026-10-14' where id = (select id from qf_ids where name = 'gone');
select is((select sent_on from public.quotes where id = (select id from qf_ids where name = 'gone')), '2026-10-14'::date, '已核准改成已寄出時可以寫寄出日');

-- ════════════════════════════════════════════════════════════════════
-- 7. 已核准、已寄出、已作廢的版本不能刪（APV-08：保存寄出的檔案作為依據）
-- ════════════════════════════════════════════════════════════════════
select throws_ok($$ delete from public.quotes where id = (select id from qf_ids where name = 'q1') $$, '55000', null, '已寄出的版本不能刪');
select throws_ok($$ delete from public.quotes where id = (select id from qf_ids where name = 'unprepared') $$, '55000', null, '已核准的版本不能刪');
update public.quotes set status = 'superseded' where id = (select id from qf_ids where name = 'unprepared');
select throws_ok($$ delete from public.quotes where id = (select id from qf_ids where name = 'unprepared') $$, '55000', null, '已作廢的版本不能刪');
select lives_ok($$ delete from public.quotes where id = (select id from qf_ids where name = 'draft') $$, '草稿沒有鎖，可以刪');

select * from finish();
rollback;
