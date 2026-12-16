-- 步驟 1（1-d，T-9）資料庫測試：產業設定檔匯入與總經理覆核（pgTAP）
-- 規則：CORE-01、CALC-04、PERM-02、PERM-04；設計 R-10、INV-10、AC-10、AC-11
-- 跑法：supabase test db（要先 supabase start）
--
-- 這個檔案自己準備假資料：虛構公司 YA、YB，信箱一律 @example.test，不依賴 seed.sql（TECH-03）。
-- 整個檔案在一個交易裡跑，最後 rollback，不會留下任何資料。

begin;

create extension if not exists pgtap with schema extensions;

select * from no_plan();

-- ════════════════════════════════════════════════════════════════════
-- 0. 小工具與假資料
-- ════════════════════════════════════════════════════════════════════

create schema tests;
grant usage on schema tests to anon, authenticated, service_role;

create table tests.users (who text primary key, email text not null, sub uuid not null, person_id uuid not null, client_code text not null, role text not null);
insert into tests.users values
  ('ya_s', 'tst-ya-s@example.test', '3a000000-0000-0000-0000-000000000001', '4a000000-0000-0000-0000-000000000001', 'YA', 'sales'),
  ('ya_m', 'tst-ya-m@example.test', '3a000000-0000-0000-0000-000000000002', '4a000000-0000-0000-0000-000000000002', 'YA', 'manager'),
  ('ya_g', 'tst-ya-g@example.test', '3a000000-0000-0000-0000-000000000003', '4a000000-0000-0000-0000-000000000003', 'YA', 'gm'),
  ('yb_m', 'tst-yb-m@example.test', '3b000000-0000-0000-0000-000000000002', '4b000000-0000-0000-0000-000000000002', 'YB', 'manager'),
  ('yb_g', 'tst-yb-g@example.test', '3b000000-0000-0000-0000-000000000003', '4b000000-0000-0000-0000-000000000003', 'YB', 'gm');
grant select on tests.users to anon, authenticated, service_role;

create function tests.pid(p_who text) returns uuid
language sql stable as $$ select person_id from tests.users where who = p_who $$;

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

create function tests.as_service() returns void
language plpgsql as $$
begin
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end $$;

-- 範例內容與檢查結果
create function tests.content(p_rate text) returns jsonb
language sql immutable as $$
  select jsonb_build_object('params', jsonb_build_array(jsonb_build_object('row', 2, 'code', 'rate_a', 'value', p_rate)))
$$;
create function tests.ok() returns jsonb
language sql immutable as $$ select '{"errors": []}'::jsonb $$;
create function tests.bad() returns jsonb
language sql immutable as $$
  select '{"errors": [{"sheet": "計價項目", "row": 3, "field": "金額公式", "reason": "不支援的函數「max」"}]}'::jsonb
$$;

-- 後端函式呼叫的樣子（管理金鑰）：匯入人、檔名、內容、檢查結果、參數變動、匯入時的生效版
create function tests.save(p_who text, p_content jsonb, p_check jsonb, p_changes jsonb, p_base uuid) returns jsonb
language plpgsql as $$
begin
  perform tests.as_service();
  return public.save_industry_config(tests.pid(p_who), 'cfg-ya', 'cfg-ya.xlsx', 'sha-test', p_content, p_check, p_changes, p_base);
end $$;

-- 目前 YA 的 cfg-ya 各版本狀態（依版本號）
create function tests.statuses() returns text[]
language sql stable as $$
  select array_agg(status order by version_no) from public.industry_configs
  where client_code = 'YA' and config_name = 'cfg-ya'
$$;
create function tests.version_id(p_no int) returns uuid
language sql stable as $$
  select id from public.industry_configs where client_code = 'YA' and config_name = 'cfg-ya' and version_no = p_no
$$;

grant execute on all functions in schema tests to anon, authenticated, service_role;

insert into public.clients (code, name, industry, config_file, domain) values
  ('YA', '測試匯入甲', '測試產業', 'cfg-ya', 'ya.example.test'),
  ('YB', '測試匯入乙', '測試產業', 'cfg-yb', 'yb.example.test');
insert into public.people (id, client_code, name, title, system_role, email)
select person_id, client_code, '測試 ' || who, '測試職稱', role, email from tests.users;

-- ════════════════════════════════════════════════════════════════════
-- 1. 存匯入結果的函式只給後端函式（管理金鑰）用
-- ════════════════════════════════════════════════════════════════════

select tests.login('ya_m');
select throws_ok(
  $$ select public.save_industry_config(tests.pid('ya_m'), 'cfg-ya', 'x.xlsx', 's', '{}'::jsonb, '{"errors":[]}'::jsonb, '[]'::jsonb, null) $$,
  '42501', null, '業務主管從前端直接呼叫存檔函式 → 沒有權限（要經過後端函式的檢查，INV-10）');
select throws_ok(
  $$ insert into public.industry_configs (client_code, config_name, version_no, status) values ('YA', 'cfg-ya', 99, 'active') $$,
  '42501', null, '前端不能直接寫產業設定檔版本表');
reset role;

select throws_ok($$ select tests.save('ya_s', tests.content('0.1'), tests.ok(), '[]'::jsonb, null) $$,
  '42501', '只有業務主管能匯入產業設定檔（PERM-04）', '業務匯入 → 擋下');
select throws_ok($$ select tests.save('ya_g', tests.content('0.1'), tests.ok(), '[]'::jsonb, null) $$,
  '42501', '只有業務主管能匯入產業設定檔（PERM-04）', '總經理匯入 → 擋下（R-9：匯入由業務主管做）');
reset role;

-- ════════════════════════════════════════════════════════════════════
-- 2. 匯入：第一次直接生效；檢查沒過不影響生效版；參數變動要等覆核（R-10、INV-10）
-- ════════════════════════════════════════════════════════════════════

select is(tests.save('ya_m', tests.content('0.1'), tests.ok(), '[]'::jsonb, null) ->> 'status', 'active',
  'v1：第一次匯入、檢查通過 → 直接生效（AC-10）');
reset role;
select is((select imported_by_person_id from public.industry_configs where id = tests.version_id(1)), tests.pid('ya_m'),
  'v1 記下匯入的業務主管');

select is(tests.save('ya_m', tests.content('0.2'), tests.bad(), '[]'::jsonb, tests.version_id(1)) ->> 'status', 'failed',
  'v2：公式檢查沒過 → 標檢查沒過');
reset role;
select is(tests.statuses(), array['active', 'failed'], 'v2 沒過，生效版還是 v1（INV-10）');
select is((select content from public.industry_configs where id = tests.version_id(2)), null::jsonb,
  '沒過的版本不存內容（設計：沒過檢查時為空）');
select is((select check_result -> 'errors' -> 0 ->> 'row' from public.industry_configs where id = tests.version_id(2)), '3',
  '錯誤表記下列號');

select throws_ok($$ select tests.save('ya_m', tests.content('0.3'), tests.ok(), '[]'::jsonb, null) $$,
  '40001', null, '匯入時看到的生效版和現在不同 → 擋下，請重新匯入');
reset role;

select is(tests.save('ya_m', tests.content('0.12'), tests.ok(), '[{"code":"rate_a","old":"0.1","new":"0.12"}]'::jsonb, tests.version_id(1)) ->> 'status',
  'pending_review', 'v3：試算參數有變動 → 待總經理覆核（AC-11）');
reset role;
select is(tests.statuses(), array['active', 'failed', 'pending_review'], '覆核前生效版還是 v1（INV-10）');
select is((select param_changes -> 0 ->> 'new' from public.industry_configs where id = tests.version_id(3)), '0.12',
  'v3 記下參數的新值');

-- ════════════════════════════════════════════════════════════════════
-- 3. 覆核：只有同公司總經理（PERM-04）
-- ════════════════════════════════════════════════════════════════════

select tests.login('ya_m');
select throws_ok($$ select public.review_industry_config(tests.version_id(3), true, null) $$,
  '42501', '只有總經理能覆核試算參數變動（PERM-04）', '業務主管覆核 → 擋下');
select tests.login('yb_g');
select throws_ok($$ select public.review_industry_config(tests.version_id(3), true, null) $$,
  'P0002', null, '別家總經理覆核 → 找不到這個版本（PERM-02）');
select tests.login('ya_g');
select is(public.review_industry_config(tests.version_id(3), true, '確認調整') ->> 'status', 'active',
  '同公司總經理覆核通過 → 新版生效（AC-11）');
reset role;
select is(tests.statuses(), array['superseded', 'failed', 'active'], '舊的生效版變成已被取代（AC-11）');
select is((select reviewed_by_person_id from public.industry_configs where id = tests.version_id(3)), tests.pid('ya_g'),
  '記下覆核的總經理');
select is((select review_note from public.industry_configs where id = tests.version_id(3)), '確認調整', '記下覆核備註');

select tests.login('ya_g');
select throws_ok($$ select public.review_industry_config(tests.version_id(3), true, null) $$,
  '22023', null, '已經生效的版本不能再覆核');
reset role;

-- 新的匯入取代還在等的舊匯入；退回後生效版不變
select is(tests.save('ya_m', tests.content('0.15'), tests.ok(), '[{"code":"rate_a","old":"0.12","new":"0.15"}]'::jsonb, tests.version_id(3)) ->> 'status',
  'pending_review', 'v4：參數變動 → 待覆核');
select is(tests.save('ya_m', tests.content('0.16'), tests.ok(), '[{"code":"rate_a","old":"0.12","new":"0.16"}]'::jsonb, tests.version_id(3)) ->> 'status',
  'pending_review', 'v5：又匯入一次 → 待覆核');
reset role;
select is(tests.statuses(), array['superseded', 'failed', 'active', 'superseded', 'pending_review'],
  'v5 取代還在等覆核的 v4');

select tests.login('ya_g');
select is(public.review_industry_config(tests.version_id(5), false, '數字不對') ->> 'status', 'rejected',
  '總經理退回 → 被退回');
reset role;
select is(tests.statuses(), array['superseded', 'failed', 'active', 'superseded', 'rejected'], '退回後生效版還是 v3');

select tests.login('ya_g');
select throws_ok($$ select public.review_industry_config(tests.version_id(1), true, null) $$,
  '22023', null, '已被取代的版本不能覆核');
reset role;

-- 參數沒變動 → 直接生效，舊生效版被取代
select is(tests.save('ya_m', tests.content('0.12'), tests.ok(), '[]'::jsonb, tests.version_id(3)) ->> 'status', 'active',
  'v6：參數沒變動 → 直接生效');
reset role;
select is(tests.statuses(), array['superseded', 'failed', 'superseded', 'superseded', 'rejected', 'active'],
  'v6 生效、v3 被取代；版本號依序 1～6');
select is((select count(*)::int from public.industry_configs where client_code = 'YA' and status = 'active'), 1,
  '同一家同一份設定只有一個生效版（NFR-01）');

-- ════════════════════════════════════════════════════════════════════
-- 4. 三家分開：別家看不到、匯入只寫自己公司（PERM-02）
-- ════════════════════════════════════════════════════════════════════

select tests.as_service();
select is(public.save_industry_config(tests.pid('yb_m'), 'cfg-ya', 'cfg-ya.xlsx', 's', tests.content('9'), tests.ok(), '[]'::jsonb, null) ->> 'status',
  'active', 'YB 業務主管匯入同名檔案 → 存在 YB 自己名下，不影響 YA');
reset role;
select is((select client_code from public.industry_configs where imported_by_person_id = tests.pid('yb_m')), 'YB',
  '版本記在匯入人自己的公司');
select is(tests.statuses(), array['superseded', 'failed', 'superseded', 'superseded', 'rejected', 'active'], 'YA 的版本不變');

select tests.login('yb_g');
select is((select count(*)::int from public.industry_configs where client_code = 'YA'), 0, 'YB 看不到 YA 的版本');
reset role;

-- ════════════════════════════════════════════════════════════════════

select * from finish();

rollback;
