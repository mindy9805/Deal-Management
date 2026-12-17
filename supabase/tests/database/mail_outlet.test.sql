-- 唯一寄信出口的資料庫測試（m-b，T-4；設計 A-057 AC-11、INV-5）
-- 規則：NFR-04、FUP-08、PERM-02、PERM-03、FLOW-03。跑法：supabase test db
-- 自己準備虛構公司 XM、XN，整個檔案在一個交易裡，最後 rollback。
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.clients (code, name, industry, config_file, domain) values
  ('XM', '測試甲公司', '示範', '示範設定', 'xm.example.test'), ('XN', '測試乙公司', '示範', '示範設定', 'xn.example.test');
insert into public.people (id, client_code, name, system_role, email) values
  ('0a000000-0000-4000-8000-0000000000a1', 'XM', '業務甲', 'sales', 'xm-s1@example.test'),
  ('0a000000-0000-4000-8000-0000000000a2', 'XM', '業務乙', 'sales', 'xm-s2@example.test'),
  ('0a000000-0000-4000-8000-0000000000b1', 'XN', '業務丙', 'sales', 'xn-s1@example.test');
insert into public.cases (id, client_code, case_no, customer_name, owner_person_id) values
  ('2a000000-0000-4000-8000-0000000000a1', 'XM', 'XM-TST-1', '虛構客戶', '0a000000-0000-4000-8000-0000000000a1');

create function pg_temp.login(p_email text, p_role text default 'authenticated') returns void language sql as $$
  select set_config('role', p_role, true), set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'email', p_email, 'role', p_role)::text, true)
$$;
create function pg_temp.log(p_kind text, p_status text, p_ref uuid, p_person uuid default null) returns void language sql as $$
  insert into public.mail_logs (client_code, kind, status, ref_id, actual_to, sent_by_person_id) values ('XM', p_kind, p_status, p_ref, '{}', p_person)
$$;
\set s1 '\'0a000000-0000-4000-8000-0000000000a1\''

-- 新欄位與狀態
select col_type_is('public', 'mail_logs', 'ref_id', 'uuid', '有 ref_id');
select col_type_is('public', 'mail_logs', 'actual_cc', 'text[]', '有實際副本（DEMO-01）');
select col_type_is('public', 'mail_logs', 'sent_on', 'date', '有寄出日＝基準日（CORE-05）');
select col_type_is('public', 'mail_logs', 'error_code', 'text', '有失敗代碼（FUP-08）');
select throws_ok($$ select pg_temp.log('followup', 'unknown', gen_random_uuid()) $$, '23514', null, '狀態只有 sending、sent、failed');

-- 同一封不寄兩次（INV-5）
select lives_ok($$ select pg_temp.log(k, 'sending', ('3a000000-0000-4000-8000-00000000000' || n)::uuid) from (values ('followup', 1), ('overdue', 2), ('quote', 3), ('weekly_report', 4)) v(k, n) $$, '第一次可以寄');
select throws_ok(format('select pg_temp.log(%L, %L, %L)', k, s, '3a000000-0000-4000-8000-00000000000' || n), '23505', null, k || ' 已有寄送中，不能再有 ' || s)
  from (values ('followup', 1), ('overdue', 2), ('quote', 3), ('weekly_report', 4)) v(k, n), (values ('sending'), ('sent')) t(s);
select lives_ok($$ select pg_temp.log('followup', 'failed', '3a000000-0000-4000-8000-000000000001') from generate_series(1, 2) $$, '失敗的紀錄可以有很多筆');
select lives_ok($$ update public.mail_logs set status = 'failed' where ref_id = '3a000000-0000-4000-8000-000000000001' and status = 'sending' $$, '寄送中改成失敗');
select lives_ok($$ select pg_temp.log('followup', 'sending', '3a000000-0000-4000-8000-000000000001') $$, '失敗之後可以再寄');
select lives_ok(format($$ select pg_temp.log('weekly_report', 'sent', '3a000000-0000-4000-8000-000000000004', %L) from generate_series(1, 2) $$, :s1), '業務主管可以重寄週報（FLOW-03）');
select throws_ok(format($$ select pg_temp.log('followup', 'sent', '3a000000-0000-4000-8000-000000000001', %L) $$, :s1), '23505', null, '追問信就算是人按的也不能重複');
select lives_ok($$ select pg_temp.log('test', 'sent', null) from generate_series(1, 2) $$, '測試信可以寄很多次');

-- 登入者不能寫寄信紀錄，只讀得到自己公司的
select pg_temp.login('xm-s1@example.test');
select throws_ok($$ insert into public.mail_logs (client_code, kind, status, actual_to) values ('XM', 'followup', 'sent', '{}') $$, '42501', null, '登入者不能新增寄信紀錄');
with u as (update public.mail_logs set status = 'failed' where client_code = 'XM' returning 1) select is(count(*), 0::bigint, '登入者改不到寄信紀錄') from u;
with d as (delete from public.mail_logs where client_code = 'XM' returning 1) select is(count(*), 0::bigint, '登入者刪不掉寄信紀錄') from d;
select ok((select count(*) from public.mail_logs) > 0, '自己公司的讀得到');

-- 負責業務的判斷和 app.is_case_owner() 一樣（PERM-03）
select is(public.is_case_owner('2a000000-0000-4000-8000-0000000000a1'), true, '負責業務 → true');
select is(public.is_case_owner('2a000000-0000-4000-8000-0000000000a1'), app.is_case_owner('2a000000-0000-4000-8000-0000000000a1'), '和 app.is_case_owner() 一樣');
select pg_temp.login('xm-s2@example.test');
select is(public.is_case_owner('2a000000-0000-4000-8000-0000000000a1'), false, '同公司其他業務 → false');
select pg_temp.login('xn-s1@example.test');
select is(public.is_case_owner('2a000000-0000-4000-8000-0000000000a1'), false, '別家的人 → false');
select is((select count(*) from public.mail_logs where client_code = 'XM'), 0::bigint, '別家讀不到寄信紀錄（PERM-02）');
select pg_temp.login('x@example.test', 'anon');
select throws_ok($$ select public.is_case_owner('2a000000-0000-4000-8000-0000000000a1') $$, '42501', null, '沒登入的人不能呼叫');

reset role;
select * from finish();
rollback;
