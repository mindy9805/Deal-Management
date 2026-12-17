-- 步驟 3 里程碑 3-c：存需求單版本、確認、鎖試算的資料庫測試
-- 規則：REQ-11、FLOW-03、REQ-14、PERM-02、PERM-03、STG-03、DEMO-02、NFR-01；設計 A-071 R-9、AC-8～AC-10、INV-3、INV-6、INV-7
-- 跑法：supabase test db。自己準備虛構公司 RA、RB，整個檔案在一個交易裡，最後 rollback。
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.clients (code, name, industry, config_file, domain) values
  ('RA', '測試需求甲', '示範', '示範設定', 'ra.example.test'), ('RB', '測試需求乙', '示範', '示範設定', 'rb.example.test');
insert into public.people (id, client_code, name, system_role, email, active) values
  ('0c000000-0000-4000-8000-0000000000a1', 'RA', '業務一', 'sales', 'ra-s1@example.test', true),
  ('0c000000-0000-4000-8000-0000000000a2', 'RA', '業務二', 'sales', 'ra-s2@example.test', true),
  ('0c000000-0000-4000-8000-0000000000a3', 'RA', '主管一', 'manager', 'ra-m1@example.test', true),
  ('0c000000-0000-4000-8000-0000000000a4', 'RA', '總經理一', 'gm', 'ra-g1@example.test', true),
  ('0c000000-0000-4000-8000-0000000000b1', 'RB', '別家業務', 'sales', 'rb-s1@example.test', true);
-- c1 業務一負責、進行中；c2 待指派；c3 別家；c4 業務一負責但已成交；c5 業務一負責（測舊版本）；c6 業務一負責（測手動修改）；c7 業務一負責（測壞資料）
insert into public.cases (id, client_code, case_no, customer_name, owner_person_id, status) values
  ('cc000000-0000-4000-8000-0000000000c1', 'RA', 'RA-2610-001', '案一公司', '0c000000-0000-4000-8000-0000000000a1', '進行中'),
  ('cc000000-0000-4000-8000-0000000000c2', 'RA', 'RA-2610-002', '案二公司', null, '進行中'),
  ('cc000000-0000-4000-8000-0000000000c3', 'RB', 'RB-2610-001', '案三公司', '0c000000-0000-4000-8000-0000000000b1', '進行中'),
  ('cc000000-0000-4000-8000-0000000000c4', 'RA', 'RA-2610-004', '案四公司', '0c000000-0000-4000-8000-0000000000a1', '已成交'),
  ('cc000000-0000-4000-8000-0000000000c5', 'RA', 'RA-2610-005', '案五公司', '0c000000-0000-4000-8000-0000000000a1', '進行中'),
  ('cc000000-0000-4000-8000-0000000000c6', 'RA', 'RA-2610-006', '案六公司', '0c000000-0000-4000-8000-0000000000a1', '進行中'),
  ('cc000000-0000-4000-8000-0000000000c7', 'RA', 'RA-2610-007', '案七公司', '0c000000-0000-4000-8000-0000000000a1', '進行中');

create function pg_temp.login(p_email text, p_role text default 'authenticated') returns void language sql as $$
  select set_config('role', p_role, true), set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'email', p_email, 'role', p_role)::text, true)
$$;
create function pg_temp.backend() returns void language sql as $$
  select set_config('role', 'service_role', true), set_config('request.jwt.claims', '{"role":"service_role"}', true)
$$;
-- 需求單內容：lead 或 missing；blockers、conflicts 可以另外帶
create function pg_temp.payload(p_lead text, p_fields jsonb default '{"x":{"value":10}}', p_blockers jsonb default '[]', p_conflicts jsonb default '[]') returns jsonb language sql as $$
  select jsonb_build_object('field_values', p_fields, 'lead_status', p_lead,
    'missing', case when p_lead = 'lead' then '[]'::jsonb else '[{"field_code":"x","name":"X","lead_key":"","reason":"素材沒有提到"}]'::jsonb end,
    'blockers', p_blockers, 'conflicts', p_conflicts)
$$;
create function pg_temp.save(p_case uuid, p_payload jsonb, p_hash text, p_expected int default null, p_actor uuid default null, p_login jsonb default null, p_changes jsonb default null) returns jsonb language sql as $$
  select public.save_requirement_version(p_case, p_payload, p_hash, p_expected, p_actor, p_login, p_changes)
$$;
create function pg_temp.versions(p_case uuid) returns bigint language sql security definer as $$
  select count(*) from public.requirement_versions where case_id = p_case
$$;
create function pg_temp.version(p_case uuid, p_no int) returns uuid language sql security definer as $$
  select id from public.requirement_versions where case_id = p_case and version_no = p_no
$$;
create function pg_temp.status_of(p_id uuid) returns text language sql security definer as $$
  select status from public.requirement_versions where id = p_id
$$;
create function pg_temp.audit_count(p_entity_id uuid, p_action text) returns bigint language sql security definer as $$
  select count(*) from public.audit_logs where entity_id = p_entity_id and action = p_action
$$;
create function pg_temp.case_status(p_case uuid) returns text language sql security definer as $$
  select status from public.cases where id = p_case
$$;
create function pg_temp.case_email(p_case uuid) returns text language sql security definer as $$
  select contact_email from public.cases where id = p_case
$$;

-- ── AC-8：存、確認、解鎖、改了就鎖回去、同樣內容不多一版 ──
select pg_temp.backend();
select is((pg_temp.save('cc000000-0000-4000-8000-0000000000c1', pg_temp.payload('lead'), 'h1') ->> 'created')::boolean, true, '後端存第一版需求單');
select is((pg_temp.save('cc000000-0000-4000-8000-0000000000c1', pg_temp.payload('lead'), 'h1') ->> 'created')::boolean, false, '同樣內容再存一次，不產生新版本（NFR-01）');
select is(pg_temp.versions('cc000000-0000-4000-8000-0000000000c1'), 1::bigint, '只有一版');
select is(pg_temp.status_of(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 1)), 'pending', '新版本一律是待確認（REQ-11）');

select pg_temp.login('ra-s1@example.test');
select is(public.calc_ready('cc000000-0000-4000-8000-0000000000c1') -> 'reasons', '["not_confirmed"]'::jsonb, '還沒確認：不能試算，原因是還沒確認（INV-3）');
select is((public.calc_ready('cc000000-0000-4000-8000-0000000000c1') ->> 'ready')::boolean, false, 'ready 是 false');
select is(public.confirm_requirement(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 1)) ->> 'status', 'confirmed', '負責業務確認');
select is((public.calc_ready('cc000000-0000-4000-8000-0000000000c1') ->> 'ready')::boolean, true, '確認過、是線索、沒有擋試算的原因：可以試算');
select is(public.calc_ready('cc000000-0000-4000-8000-0000000000c1') -> 'reasons', '[]'::jsonb, '沒有擋住的原因');
select is(public.calc_ready('cc000000-0000-4000-8000-0000000000c1') ->> 'version_id', pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 1)::text, '回的是這一版');

-- 確認兩次：不報錯、不多一筆紀錄
select is(public.confirm_requirement(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 1)) ->> 'status', 'confirmed', '重複按確認不會壞');
select is(pg_temp.audit_count(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 1), 'status'), 1::bigint, '確認只留一筆狀態異動紀錄');

-- 同樣內容重跑：仍是已確認、仍可試算（排程重跑不能把已確認的案子鎖回去）
select pg_temp.backend();
select is((pg_temp.save('cc000000-0000-4000-8000-0000000000c1', pg_temp.payload('lead'), 'h1') ->> 'created')::boolean, false, '確認之後同樣內容重跑，不產生新版本');
select pg_temp.login('ra-s1@example.test');
select is((public.calc_ready('cc000000-0000-4000-8000-0000000000c1') ->> 'ready')::boolean, true, '重跑之後仍可試算（AC-8）');

-- 加了一份素材（輸入指紋不同）：新版本待確認，不能試算；已確認的舊版本原樣保留
select pg_temp.backend();
select is((pg_temp.save('cc000000-0000-4000-8000-0000000000c1', pg_temp.payload('lead', '{"x":{"value":12}}'), 'h2') ->> 'version_no')::int, 2, '內容變了，產生第 2 版');
select pg_temp.login('ra-s1@example.test');
select is(public.calc_ready('cc000000-0000-4000-8000-0000000000c1') -> 'reasons', '["not_confirmed"]'::jsonb, '新版本還沒確認：不能試算（INV-3）');
select is(public.calc_ready('cc000000-0000-4000-8000-0000000000c1') ->> 'version_id', pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 2)::text, '看的是最新一版');
select is(pg_temp.status_of(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 1)), 'confirmed', '舊版本仍是已確認，內容不被改');
select is((select field_values from public.requirement_versions where id = pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 1)), '{"x":{"value":10}}'::jsonb, '舊版本的內容沒被動到');

-- 缺項的需求單可以確認（Q-071-4 A、AC-07），但試算繼續鎖著
select pg_temp.backend();
select pg_temp.save('cc000000-0000-4000-8000-0000000000c1', pg_temp.payload('missing'), 'h3');
select pg_temp.login('ra-s1@example.test');
select is(public.confirm_requirement(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 3)) ->> 'status', 'confirmed', '還有缺項也能按確認');
select is(public.calc_ready('cc000000-0000-4000-8000-0000000000c1') -> 'reasons', '["not_lead"]'::jsonb, '確認了但是待補資料：試算繼續鎖著，原因是不是線索（INV-3）');

-- 選項外的值被公式用到（blockers 不是空的）：確認了也不能試算（AC-7）
select pg_temp.backend();
select pg_temp.save('cc000000-0000-4000-8000-0000000000c1', pg_temp.payload('lead', '{"x":{"value":10}}', '[{"field_code":"x","name":"X","reason":"選項外"}]'), 'h4');
select pg_temp.login('ra-s1@example.test');
select public.confirm_requirement(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 4));
select is(public.calc_ready('cc000000-0000-4000-8000-0000000000c1') -> 'reasons', '["blocked"]'::jsonb, '有擋試算的原因：確認了也不能試算（INV-3）');

-- 三個條件都成立才放行
select pg_temp.backend();
select pg_temp.save('cc000000-0000-4000-8000-0000000000c1', pg_temp.payload('lead', '{"x":{"value":11}}'), 'h5');
select pg_temp.login('ra-s1@example.test');
select public.confirm_requirement(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 5));
select is((public.calc_ready('cc000000-0000-4000-8000-0000000000c1') ->> 'ready')::boolean, true, '第 5 版：確認、線索、沒有擋住的原因，可以試算');

-- 還沒有任何需求單的案件
select is(public.calc_ready('cc000000-0000-4000-8000-0000000000c2') -> 'reasons', '["no_requirement"]'::jsonb, '沒有需求單：不能試算');

-- ── AC-9：誰不能確認 ──
select pg_temp.backend();
select pg_temp.save('cc000000-0000-4000-8000-0000000000c1', pg_temp.payload('lead', '{"x":{"value":99}}'), 'h6');
select pg_temp.save('cc000000-0000-4000-8000-0000000000c2', pg_temp.payload('lead'), 'p1');
select pg_temp.save('cc000000-0000-4000-8000-0000000000c3', pg_temp.payload('lead'), 'b1');

select pg_temp.login('ra-s2@example.test');
select throws_ok($$ select public.confirm_requirement(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 6)) $$, '42501', null, '同公司但不是負責業務的業務不能確認（PERM-03、INV-7）');
select pg_temp.login('ra-m1@example.test');
select throws_ok($$ select public.confirm_requirement(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 6)) $$, '42501', null, '業務主管不是負責業務，也不能確認（W04 唯讀）');
select pg_temp.login('ra-g1@example.test');
select throws_ok($$ select public.confirm_requirement(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 6)) $$, '42501', null, '總經理不能確認');
select pg_temp.login('rb-s1@example.test');
select throws_ok($$ select public.confirm_requirement(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 6)) $$, '42501', null, '別家公司的人不能確認（PERM-02、INV-7）');
select is(public.calc_ready('cc000000-0000-4000-8000-0000000000c1') -> 'reasons', '["no_requirement"]'::jsonb, '別家公司的人問試算：看不到這個案件的需求單，當作沒有（PERM-02）');
select pg_temp.login('ra-s1@example.test');
select throws_ok($$ select public.confirm_requirement(pg_temp.version('cc000000-0000-4000-8000-0000000000c2', 1)) $$, '42501', null, '待指派的案件沒有人能確認');
select throws_ok($$ select public.confirm_requirement(pg_temp.version('cc000000-0000-4000-8000-0000000000c3', 1)) $$, '42501', null, '業務一不能確認別家的案件');
select throws_ok($$ select public.confirm_requirement('00000000-0000-4000-8000-000000000000') $$, '42501', null, '不存在的版本編號：說找不到');
select is(pg_temp.status_of(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 6)), 'pending', '被擋下的都沒有改動需求單');
select is(pg_temp.audit_count(pg_temp.version('cc000000-0000-4000-8000-0000000000c1', 6), 'status'), 0::bigint, '被擋下的沒有留確認紀錄');

-- 拿舊版本按確認：擋下，請重新整理
select pg_temp.backend();
select pg_temp.save('cc000000-0000-4000-8000-0000000000c5', pg_temp.payload('lead', '{"x":{"value":1}}'), 'o1');
select pg_temp.save('cc000000-0000-4000-8000-0000000000c5', pg_temp.payload('lead', '{"x":{"value":2}}'), 'o2');
select pg_temp.login('ra-s1@example.test');
select throws_ok($$ select public.confirm_requirement(pg_temp.version('cc000000-0000-4000-8000-0000000000c5', 1)) $$, '40001', null, '有新版本時，拿舊版本按確認會被擋下（R-9）');
select is(pg_temp.status_of(pg_temp.version('cc000000-0000-4000-8000-0000000000c5', 1)), 'pending', '舊版本沒有被確認');
select is(public.confirm_requirement(pg_temp.version('cc000000-0000-4000-8000-0000000000c5', 2)) ->> 'status', 'confirmed', '重新整理後確認最新版就可以');

-- 後端存版本也要檢查身分：不是負責業務、別家公司、沒有權限的人都不行
select pg_temp.backend();
select throws_ok($$ select pg_temp.save('cc000000-0000-4000-8000-0000000000c1', pg_temp.payload('lead'), 'n1', null, '0c000000-0000-4000-8000-0000000000a2', '{"user_id":"0c000000-0000-4000-8000-0000000000f1","email":"ra-s2@example.test"}', '[{"field_code":"x","from":1,"to":2}]') $$, '42501', null, '傳入的操作人不是負責業務：後端函式也擋下');
select throws_ok($$ select pg_temp.save('cc000000-0000-4000-8000-0000000000c1', pg_temp.payload('lead'), 'n2', null, '0c000000-0000-4000-8000-0000000000b1', null, null) $$, '42501', null, '別家公司的人傳進來：擋下（PERM-02）');
select throws_ok($$ select pg_temp.save('cc000000-0000-4000-8000-0000000000c1', pg_temp.payload('lead'), 'n3', null, null, null, '[{"field_code":"x","from":1,"to":2}]') $$, '22023', null, '手動修改一定要有操作人');
select throws_ok($$ select pg_temp.save('cc000000-0000-4000-8000-0000000000c9', pg_temp.payload('lead'), 'n4') $$, '42501', null, '案件不存在：說找不到');
select throws_ok($$ select pg_temp.save('cc000000-0000-4000-8000-0000000000c1', pg_temp.payload('lead'), 'n5', null, '0c000000-0000-4000-8000-0000000000a1', '{"user_id":"0c000000-0000-4000-8000-0000000000f1","email":"ra-s1@example.test"}', '[1]') $$, '22023', null, '修改清單的項目不是物件：整筆不寫（不留空白的修改紀錄）');
select throws_ok($$ select pg_temp.save('cc000000-0000-4000-8000-0000000000c1', pg_temp.payload('lead'), 'n6', null, '0c000000-0000-4000-8000-0000000000a1', '{"user_id":"0c000000-0000-4000-8000-0000000000f1","email":"ra-s1@example.test"}', '[{"from":1,"to":2}]') $$, '22023', null, '修改清單的項目少了欄位代碼：整筆不寫');

-- 登入的人不能直接呼叫存版本函式、也不能直接寫表（只有後端）
select pg_temp.login('ra-s1@example.test');
select throws_ok($$ select public.save_requirement_version('cc000000-0000-4000-8000-0000000000c1', '{}'::jsonb, 'x', null, null, null, null) $$, '42501', null, '登入的人不能直接呼叫存版本函式（INV-10 同類）');
select throws_ok($$ insert into public.requirement_versions (client_code, case_id, version_no, status, field_values) values ('RA', 'cc000000-0000-4000-8000-0000000000c1', 99, 'confirmed', '{}') $$, '42501', null, '登入的人不能直接新增需求單（PERM-02）');
update public.requirement_versions set status = 'confirmed' where case_id = 'cc000000-0000-4000-8000-0000000000c5' and version_no = 1;
select is(pg_temp.status_of(pg_temp.version('cc000000-0000-4000-8000-0000000000c5', 1)), 'pending', '登入的人直接改需求單沒有效果（沒有更新權限）');

-- 沒登入
reset role;
set local role anon;
select throws_ok($$ select public.confirm_requirement('00000000-0000-4000-8000-000000000000') $$, '42501', null, '沒登入不能確認');
select throws_ok($$ select public.calc_ready('cc000000-0000-4000-8000-0000000000c1') $$, '42501', null, '沒登入不能問能不能試算');

-- ── AC-10：確認人、時間、版本；手動修改留前後值與登入帳號 ──
reset role;
select results_eq(
  $$ select from_value, to_value, acting_person_id, login_email from public.audit_logs where entity_id = pg_temp.version('cc000000-0000-4000-8000-0000000000c5', 2) and action = 'status' $$,
  $$ values ('pending'::text, 'confirmed'::text, '0c000000-0000-4000-8000-0000000000a1'::uuid, 'ra-s1@example.test'::text) $$,
  '確認留一筆異動紀錄：待確認 → 已確認，記下是業務一、登入帳號（STG-03、DEMO-02）');
select results_eq(
  $$ select confirmed_by_person_id, confirmed_at is not null, version_no from public.requirement_versions where id = pg_temp.version('cc000000-0000-4000-8000-0000000000c5', 2) $$,
  $$ values ('0c000000-0000-4000-8000-0000000000a1'::uuid, true, 2) $$,
  '已確認的需求單有確認人、確認時間和版本號（AC-10）');

select pg_temp.backend();
select pg_temp.save('cc000000-0000-4000-8000-0000000000c6', pg_temp.payload('lead', '{"x":{"value":10}}'), 'm1');
select is((pg_temp.save('cc000000-0000-4000-8000-0000000000c6', pg_temp.payload('lead', '{"x":{"value":12,"basis":"manual"}}'), 'm2', 1,
  '0c000000-0000-4000-8000-0000000000a1', '{"user_id":"0c000000-0000-4000-8000-0000000000f1","email":"ra-s1@example.test"}',
  '[{"field_code":"x","from":10,"to":12}]') ->> 'version_no')::int, 2, '業務手動修改一欄：產生第 2 版');
reset role;
select results_eq(
  $$ select entity, action, from_value, to_value, detail ->> 'field_code', login_user_id, login_email, acting_person_id
     from public.audit_logs where entity_id = pg_temp.version('cc000000-0000-4000-8000-0000000000c6', 2) and action = 'edit' $$,
  $$ values ('requirement_versions'::text, 'edit'::text, '10'::text, '12'::text, 'x'::text, '0c000000-0000-4000-8000-0000000000f1'::uuid, 'ra-s1@example.test'::text, '0c000000-0000-4000-8000-0000000000a1'::uuid) $$,
  '手動修改的異動紀錄：哪一欄、從 10 改成 12、登入帳號與當時身分（AC-10、DEMO-02）');
select pg_temp.backend();
select throws_ok($$ select pg_temp.save('cc000000-0000-4000-8000-0000000000c6', pg_temp.payload('lead', '{"x":{"value":13}}'), 'm3', 1, '0c000000-0000-4000-8000-0000000000a1', '{"user_id":"0c000000-0000-4000-8000-0000000000f1","email":"ra-s1@example.test"}', '[{"field_code":"x","from":10,"to":13}]') $$, '40001', null, '業務看的是第 1 版、但已經有第 2 版：擋下，請重新整理（R-9）');
select is(pg_temp.versions('cc000000-0000-4000-8000-0000000000c6'), 2::bigint, '被擋下的沒有多一版');
select is((select count(*) from public.audit_logs where case_id = 'cc000000-0000-4000-8000-0000000000c6' and action = 'edit'), 1::bigint, '被擋下的沒有留修改紀錄');

-- ── 案件狀態、窗口信箱 ──
select pg_temp.backend();
select pg_temp.save('cc000000-0000-4000-8000-0000000000c7', pg_temp.payload('missing', '{"contact_email":{"value":"first@example.test"}}'), 's1');
select is(pg_temp.case_status('cc000000-0000-4000-8000-0000000000c7'), '待補資料', '判定是待補：案件狀態變「待補資料」');
select is(pg_temp.case_email('cc000000-0000-4000-8000-0000000000c7'), 'first@example.test', '案件沒有窗口信箱時，補上需求單的信箱');
select pg_temp.save('cc000000-0000-4000-8000-0000000000c7', pg_temp.payload('lead', '{"contact_email":{"value":"other@example.test"}}'), 's2');
select is(pg_temp.case_status('cc000000-0000-4000-8000-0000000000c7'), '進行中', '判定是線索：案件狀態變「進行中」');
select is(pg_temp.case_email('cc000000-0000-4000-8000-0000000000c7'), 'first@example.test', '已經有窗口信箱就不改：換窗口要先查證（SEC-03）');
select pg_temp.save('cc000000-0000-4000-8000-0000000000c4', pg_temp.payload('missing'), 's3');
select is(pg_temp.case_status('cc000000-0000-4000-8000-0000000000c4'), '已成交', '已成交的案件，狀態不動');

-- ── 衝突清單跟著版本；壞資料整筆不寫 ──
select pg_temp.save('cc000000-0000-4000-8000-0000000000c7', pg_temp.payload('lead', '{"x":{"value":7}}', '[]',
  '[{"field_code":"x","candidates":[{"value":5,"raw":"五個"}],"adopted":{"value":7,"raw":"七個"},"rule_text":"來信優先"}]'), 's4');
select results_eq(
  $$ select field_code, rule_text, requirement_version_id = pg_temp.version('cc000000-0000-4000-8000-0000000000c7', 3) from public.conflicts where case_id = 'cc000000-0000-4000-8000-0000000000c7' $$,
  $$ values ('x'::text, '來信優先'::text, true) $$,
  '衝突存在這一版底下，記下兩邊的值和用了哪條規則（REQ-02）');
select throws_ok($$ select pg_temp.save('cc000000-0000-4000-8000-0000000000c7', jsonb_build_object('field_values', '{}'::jsonb, 'lead_status', 'maybe', 'missing', '[]'::jsonb, 'blockers', '[]'::jsonb, 'conflicts', '[]'::jsonb), 'bad1') $$, '22023', null, '判定不是 lead 或 missing：整筆不寫');
select throws_ok($$ select pg_temp.save('cc000000-0000-4000-8000-0000000000c7', jsonb_build_object('field_values', '{}'::jsonb, 'lead_status', 'lead', 'missing', '[]'::jsonb, 'blockers', '[]'::jsonb, 'conflicts', '[{"candidates":[]}]'::jsonb), 'bad2') $$, '22023', null, '衝突少了欄位代碼：整筆不寫');
select throws_ok($$ select pg_temp.save('cc000000-0000-4000-8000-0000000000c7', pg_temp.payload('lead'), '') $$, '22023', null, '沒有輸入指紋：不寫');
select is(pg_temp.versions('cc000000-0000-4000-8000-0000000000c7'), 3::bigint, '壞資料沒有留下半筆版本');

-- ── 同公司的人讀得到，別家讀不到（PERM-02） ──
select pg_temp.login('ra-s2@example.test');
select is((select count(*) from public.requirement_versions where case_id = 'cc000000-0000-4000-8000-0000000000c1'), 6::bigint, '同公司的其他業務讀得到需求單（唯讀）');
select pg_temp.login('rb-s1@example.test');
select is((select count(*) from public.requirement_versions where case_id = 'cc000000-0000-4000-8000-0000000000c1'), 0::bigint, '別家公司讀不到');

select * from finish();
rollback;
