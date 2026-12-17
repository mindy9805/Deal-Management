-- CALC-07、CALC-09、CORE-04、PERM-02、REQ-11：試算與報價版本一起存檔。
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

insert into public.clients (code, name, industry, config_file, domain)
values ('CZ', '測試客戶', '測試產業', 'sample', 'cz.example.test');
insert into public.people (id, client_code, name, system_role, email) values
  ('1c000000-0000-0000-0000-000000000001', 'CZ', '測試負責人', 'manager', 'calc-owner@example.test'),
  ('1c000000-0000-0000-0000-000000000002', 'CZ', '測試業務', 'sales', 'calc-other@example.test');
insert into public.cases (id, client_code, case_no, customer_name, owner_person_id)
values ('2c000000-0000-0000-0000-000000000001', 'CZ', 'TEST-CALC-01', '測試案件', '1c000000-0000-0000-0000-000000000001');
insert into public.requirement_versions (id, client_code, case_id, version_no, status, field_values)
values ('3c000000-0000-0000-0000-000000000001', 'CZ', '2c000000-0000-0000-0000-000000000001', 1, 'confirmed', '{"qty":1}');
insert into public.quotes (client_code, case_id, version_no, status, price_net) values
  ('CZ', '2c000000-0000-0000-0000-000000000001', 1, 'sent', 100),
  ('CZ', '2c000000-0000-0000-0000-000000000001', 2, 'approved', 110),
  ('CZ', '2c000000-0000-0000-0000-000000000001', 3, 'submitted', 120);

select ok(not has_function_privilege('anon', 'public.save_calc_run(uuid,uuid,jsonb,jsonb,boolean)', 'execute'), '匿名使用者不能存試算');
select ok(not has_function_privilege('authenticated', 'public.save_calc_run(uuid,uuid,jsonb,jsonb,boolean)', 'execute'), '登入者不能存試算');
select ok(not has_function_privilege('anon', 'public.save_quote_version(uuid,uuid,jsonb)', 'execute'), '匿名使用者不能改價');
select ok(not has_function_privilege('authenticated', 'public.save_quote_version(uuid,uuid,jsonb)', 'execute'), '登入者不能直接改價');

create schema calc_test;
grant usage on schema calc_test to service_role;

create function calc_test.calc_payload(p_status text) returns jsonb
language sql as $$
  select jsonb_build_object(
    'status', p_status, 'requirement_version_id', '3c000000-0000-0000-0000-000000000001',
    'expected_calc_id', (select id from public.calc_results where client_code = 'CZ' order by created_at desc, id desc limit 1),
    'expected_quote_id', (select id from public.quotes where client_code = 'CZ' order by version_no desc limit 1),
    'inputs', '{"field_values":{"qty":1},"manual_items":[{"key":"m1","amount":5}]}'::jsonb,
    'cost', 85, 'mgmt_fee', 0, 'suggested_price', 120, 'floor_price', 100,
    'gross', 126, 'margin', '0.29', 'summary', '{"tax":6}'::jsonb, 'items', '[{"amount":85}]'::jsonb,
    'error', '{"reason":"測試錯誤"}'::jsonb)
$$;
create function calc_test.quote_payload() returns jsonb
language sql as $$
  select jsonb_build_object('price_net', 120, 'tax', 6, 'gross', 126, 'margin', '0.29',
    'summary', '{"floor_price":100}'::jsonb,
    'expected_requirement_id', '3c000000-0000-0000-0000-000000000001',
    'expected_quote_id', (select id from public.quotes where client_code = 'CZ' order by version_no desc limit 1),
    'calc_result_id', (select id from public.calc_results where client_code = 'CZ' order by created_at desc, id desc limit 1))
$$;
create function calc_test.save_run(p_calc jsonb, p_quote jsonb,
  p_actor uuid default '1c000000-0000-0000-0000-000000000001') returns jsonb
language sql as $$
  select public.save_calc_run(p_actor, '2c000000-0000-0000-0000-000000000001', p_calc, p_quote, false)
$$;
create function calc_test.reprice(p_quote jsonb) returns jsonb
language sql as $$
  select public.save_quote_version('1c000000-0000-0000-0000-000000000001',
    '2c000000-0000-0000-0000-000000000001', p_quote)
$$;

set local role service_role;
select throws_ok(
  $$ select calc_test.save_run(calc_test.calc_payload('ok'), calc_test.quote_payload(), '1c000000-0000-0000-0000-000000000002') $$,
  '42501', null, '後端存檔時仍驗證案件負責人');
select lives_ok($$ select calc_test.save_run(calc_test.calc_payload('failed'), null) $$, '失敗照樣留下紀錄');
select is((select array_agg(status order by version_no) from public.quotes where client_code = 'CZ'),
  array['sent','approved','superseded'], '試算失敗保留已核准與已寄出版本');
select ok((select cost is null and mgmt_fee is null and suggested_price is null and floor_price is null
  and gross is null and margin is null and summary is null and items is null
  and (inputs->'manual_items'->0->>'amount')::int = 5
  and inputs->>'run_by_person_id' = '1c000000-0000-0000-0000-000000000001'
  from public.calc_results where client_code = 'CZ'), '失敗不存計算金額，保留手動項目和操作人');
select lives_ok($$ select calc_test.save_run(calc_test.calc_payload('ok'), calc_test.quote_payload()) $$, '成功時試算與報價一起寫入');
select is((select array_agg(status order by version_no) from public.quotes where client_code = 'CZ'),
  array['sent','superseded','superseded','draft'], '成功時作廢未寄出的舊核准版本');

select throws_ok(
  $$ select calc_test.reprice(calc_test.quote_payload() || '{"expected_quote_id":null}') $$,
  '40001', null, '舊畫面基礎已被另一筆寫入取代，拒絕覆蓋');
select throws_ok(
  $$ select calc_test.reprice(calc_test.quote_payload() || '{"price_net":90,"below_floor_reason":" "}') $$,
  '22023', null, '低於底價時資料庫也檢查理由');
select throws_ok(
  $$ select calc_test.save_run(calc_test.calc_payload('ok'), calc_test.quote_payload() || '{"price_net":0}') $$,
  '22023', null, '報價寫入失敗時回滾同筆試算');
select is((select count(*)::int from public.calc_results where client_code = 'CZ'), 2, '失敗交易沒有留下半筆試算');
select is((select count(*)::int from public.quotes where client_code = 'CZ' and status = 'draft'), 1, '失敗交易保留舊草稿');
select lives_ok(
  $$ select calc_test.reprice(calc_test.quote_payload() || '{"price_net":90,"tax":5,"gross":95,"below_floor_reason":"調整範圍"}') $$,
  '底價以下填寫理由就可改價');
select is((select below_floor_reason from public.quotes where client_code = 'CZ' and version_no = 5),
  '調整範圍', '新版本保留人工理由');

reset role;
update public.requirement_versions set status = 'pending' where client_code = 'CZ';
set local role service_role;
select throws_ok(
  $$ select calc_test.save_run(calc_test.calc_payload('ok'), calc_test.quote_payload()) $$,
  '40001', null, '需求單在試算與存檔之間退回待確認，拒絕寫入');
select throws_ok(
  $$ select calc_test.reprice(calc_test.quote_payload()) $$,
  '40001', null, '需求單退回後不能沿用已過期的試算改價');
reset role;

select * from finish();
rollback;
