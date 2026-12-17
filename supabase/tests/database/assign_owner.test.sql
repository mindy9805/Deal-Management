-- 業務主管指派與改派負責業務的資料庫測試（步驟 2 里程碑 2-c，併在 2-d 做；Mindy 2026-12-17 決定）
-- 規則：FUP-02（新案先待指派，由業務主管指派）、PERM-03（業務主管改派）、STG-03（指派、改派都留異動紀錄）、PERM-01、PERM-02、DEMO-02。
-- 跑法：supabase test db。自己準備虛構公司 YA、YB，整個檔案在一個交易裡，最後 rollback。
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.clients (code, name, industry, config_file, domain) values
  ('YA', '測試指派甲', '示範', '示範設定', 'ya.example.test'), ('YB', '測試指派乙', '示範', '示範設定', 'yb.example.test');
insert into public.people (id, client_code, name, system_role, email, active) values
  ('0b000000-0000-4000-8000-0000000000a1', 'YA', '業務一', 'sales', 'ya-s1@example.test', true),
  ('0b000000-0000-4000-8000-0000000000a2', 'YA', '業務二', 'sales', 'ya-s2@example.test', true),
  ('0b000000-0000-4000-8000-0000000000a3', 'YA', '主管一', 'manager', 'ya-m1@example.test', true),
  ('0b000000-0000-4000-8000-0000000000a4', 'YA', '總經理一', 'gm', 'ya-g1@example.test', true),
  ('0b000000-0000-4000-8000-0000000000a5', 'YA', '離職業務', 'sales', 'ya-left@example.test', false),
  ('0b000000-0000-4000-8000-0000000000b1', 'YB', '別家業務', 'sales', 'yb-s1@example.test', true),
  ('0b000000-0000-4000-8000-0000000000b3', 'YB', '別家主管', 'manager', 'yb-m1@example.test', true);
-- 新案（待指派）、已結案的新案、別家的新案
insert into public.cases (id, client_code, case_no, customer_name, contact_name, status, is_imported) values
  ('cc000000-0000-4000-8000-0000000000a1', 'YA', 'YA-2610-001', '新案公司', '陳測試', '進行中', false),
  ('cc000000-0000-4000-8000-0000000000a2', 'YA', 'YA-2610-002', '結案公司', '林測試', '未成交結案', false),
  ('cc000000-0000-4000-8000-0000000000b1', 'YB', 'YB-2610-001', '別家新案', '王測試', '進行中', false);

create function pg_temp.login(p_email text, p_role text default 'authenticated') returns void language sql as $$
  select set_config('role', p_role, true), set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'email', p_email, 'role', p_role)::text, true)
$$;
create function pg_temp.owner_logs(p_case uuid) returns bigint language sql security definer as $$
  select count(*) from public.audit_logs where case_id = p_case and action = 'owner'
$$;
create function pg_temp.owner_of(p_case uuid) returns uuid language sql security definer as $$
  select owner_person_id from public.cases where id = p_case
$$;

-- ── 誰能指派（FUP-02、PERM-01） ──
select pg_temp.login('ya-s1@example.test');
select throws_ok($$ select public.assign_case_owner('cc000000-0000-4000-8000-0000000000a1', '0b000000-0000-4000-8000-0000000000a1') $$, '42501', null, '業務不能指派負責業務（FUP-02）');
select pg_temp.login('ya-g1@example.test');
select throws_ok($$ select public.assign_case_owner('cc000000-0000-4000-8000-0000000000a1', '0b000000-0000-4000-8000-0000000000a1') $$, '42501', null, '總經理不能指派，指派是業務主管的事（FUP-02、PERM-03）');
select pg_temp.login('nobody@example.test');
select throws_ok($$ select public.assign_case_owner('cc000000-0000-4000-8000-0000000000a1', '0b000000-0000-4000-8000-0000000000a1') $$, '42501', null, '不是名單上的人不能指派');
select is(pg_temp.owner_of('cc000000-0000-4000-8000-0000000000a1'), null::uuid, '沒有權限的人試過之後，案件仍是待指派');

-- ── 指派給誰（PERM-02） ──
select pg_temp.login('ya-m1@example.test');
select throws_ok($$ select public.assign_case_owner('cc000000-0000-4000-8000-0000000000a1', '0b000000-0000-4000-8000-0000000000b1') $$, '22023', null, '不能指派別家公司的人（PERM-02）');
select throws_ok($$ select public.assign_case_owner('cc000000-0000-4000-8000-0000000000a1', '0b000000-0000-4000-8000-0000000000a5') $$, '22023', null, '不能指派已停用的人');
select throws_ok($$ select public.assign_case_owner('cc000000-0000-4000-8000-0000000000a1', '0b000000-0000-4000-8000-0000000000a4') $$, '22023', null, '負責業務要是業務或業務主管，不能是總經理');
select throws_ok($$ select public.assign_case_owner('cc000000-0000-4000-8000-0000000000b1', '0b000000-0000-4000-8000-0000000000a1') $$, '42501', null, '不能指派別家公司的案件（PERM-02）');
select throws_ok($$ select public.assign_case_owner('cc000000-0000-4000-8000-0000000000a2', '0b000000-0000-4000-8000-0000000000a1') $$, '22023', null, '已結案的案件不再指派');
select is(pg_temp.owner_logs('cc000000-0000-4000-8000-0000000000a1'), 0::bigint, '被擋下的都沒有留指派紀錄');

-- ── 指派：負責業務出現，並有一筆指派紀錄（FUP-02、STG-03） ──
select is(public.assign_case_owner('cc000000-0000-4000-8000-0000000000a1', '0b000000-0000-4000-8000-0000000000a1') ->> 'owner_name', '業務一', '業務主管指派成功，回傳負責業務的姓名');
select is(pg_temp.owner_of('cc000000-0000-4000-8000-0000000000a1'), '0b000000-0000-4000-8000-0000000000a1'::uuid, '案件出現負責業務');
reset role;
select results_eq(
  $$ select from_value, to_value, acting_person_id, login_email from public.audit_logs where case_id = 'cc000000-0000-4000-8000-0000000000a1' and action = 'owner' $$,
  $$ values (null::text, '0b000000-0000-4000-8000-0000000000a1'::text, '0b000000-0000-4000-8000-0000000000a3'::uuid, 'ya-m1@example.test'::text) $$,
  '一筆指派紀錄：從待指派到業務一，記下是主管一做的（STG-03）');

-- ── 同一個人再指派一次：不改、不多留紀錄 ──
select pg_temp.login('ya-m1@example.test');
select throws_ok($$ select public.assign_case_owner('cc000000-0000-4000-8000-0000000000a1', '0b000000-0000-4000-8000-0000000000a1') $$, '22023', null, '已經是這位負責業務就說清楚');
select is(pg_temp.owner_logs('cc000000-0000-4000-8000-0000000000a1'), 1::bigint, '沒有多一筆紀錄');

-- ── 改派（PERM-03、STG-03） ──
select is(public.assign_case_owner('cc000000-0000-4000-8000-0000000000a1', '0b000000-0000-4000-8000-0000000000a2') ->> 'owner_name', '業務二', '業務主管可以改派');
reset role;
select results_eq(
  $$ select from_value, to_value from public.audit_logs where case_id = 'cc000000-0000-4000-8000-0000000000a1' and action = 'owner' order by id $$,
  $$ values (null::text, '0b000000-0000-4000-8000-0000000000a1'::text), ('0b000000-0000-4000-8000-0000000000a1'::text, '0b000000-0000-4000-8000-0000000000a2'::text) $$,
  '改派又留一筆紀錄，從業務一到業務二；舊紀錄不變（STG-03）');

-- ── 前端只能透過這個函式改負責業務，不能直接改案件 ──
select pg_temp.login('ya-m1@example.test');
update public.cases set owner_person_id = '0b000000-0000-4000-8000-0000000000a1' where id = 'cc000000-0000-4000-8000-0000000000a1';
select is(pg_temp.owner_of('cc000000-0000-4000-8000-0000000000a1'), '0b000000-0000-4000-8000-0000000000a2'::uuid, '直接改案件表沒有效果（沒有更新權限）');

-- ── 沒登入不能呼叫 ──
reset role;
set local role anon;
select throws_ok($$ select public.assign_case_owner('cc000000-0000-4000-8000-0000000000a1', '0b000000-0000-4000-8000-0000000000a1') $$, '42501', null, '沒登入不能指派');

select * from finish();
rollback;
