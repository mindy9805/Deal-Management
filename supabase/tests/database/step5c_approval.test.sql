-- 步驟 5-c 資料庫測試：送核、核准順序、退回、代核、改價後重新送核、自動進到提案（pgTAP）
-- 規則：APV-01～APV-06、CORE-02、STG-01、REQ-11、PERM-02、DEMO-02、TECH-02
-- 設計：A-067 R-11～R-15、AC-12～AC-16、INV-4～INV-6
-- 跑法：supabase test db（要先 supabase start）。只用虛構公司 QA、QB 與 @example.test 信箱，最後 rollback。
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- ════════════════════════════════════════════════════════════════════
-- 0. 假資料與小工具
-- ════════════════════════════════════════════════════════════════════
insert into public.clients (code, name, industry, config_file, domain) values
  ('QA', '核准測試甲', '測試產業', 'sample', 'qa.example.test'),
  ('QB', '核准測試乙', '測試產業', 'sample', 'qb.example.test');

create schema apv_test;
grant usage on schema apv_test to anon, authenticated, service_role;

create table apv_test.users (who text primary key, email text not null, sub uuid not null, person_id uuid);
insert into apv_test.users values
  ('sales',   'apv-sales@example.test',   '5a000000-0000-0000-0000-000000000001', '4a000000-0000-0000-0000-000000000001'),
  ('mgr',     'apv-mgr@example.test',     '5a000000-0000-0000-0000-000000000002', '4a000000-0000-0000-0000-000000000002'),
  ('mgr2',    'apv-mgr2@example.test',    '5a000000-0000-0000-0000-000000000003', '4a000000-0000-0000-0000-000000000003'),
  ('gm',      'apv-gm@example.test',      '5a000000-0000-0000-0000-000000000004', '4a000000-0000-0000-0000-000000000004'),
  ('mgr_off', 'apv-mgr-off@example.test', '5a000000-0000-0000-0000-000000000005', '4a000000-0000-0000-0000-000000000005'),
  ('b_mgr',   'apv-b-mgr@example.test',   '5b000000-0000-0000-0000-000000000001', '4b000000-0000-0000-0000-000000000001'),
  ('b_gm',    'apv-b-gm@example.test',    '5b000000-0000-0000-0000-000000000002', '4b000000-0000-0000-0000-000000000002'),
  ('demo',    'apv-demo@example.test',    '5d000000-0000-0000-0000-000000000001', null);
grant select on apv_test.users to anon, authenticated, service_role;

insert into public.people (id, client_code, name, system_role, email, active) values
  ('4a000000-0000-0000-0000-000000000001', 'QA', '甲業務',     'sales',   'apv-sales@example.test',   true),
  ('4a000000-0000-0000-0000-000000000002', 'QA', '甲主管',     'manager', 'apv-mgr@example.test',     true),
  ('4a000000-0000-0000-0000-000000000003', 'QA', '甲主管二',   'manager', 'apv-mgr2@example.test',    true),
  ('4a000000-0000-0000-0000-000000000004', 'QA', '甲總經理',   'gm',      'apv-gm@example.test',      true),
  ('4a000000-0000-0000-0000-000000000005', 'QA', '甲停用主管', 'manager', 'apv-mgr-off@example.test', false),
  ('4b000000-0000-0000-0000-000000000001', 'QB', '乙主管',     'manager', 'apv-b-mgr@example.test',   true),
  ('4b000000-0000-0000-0000-000000000002', 'QB', '乙總經理',   'gm',      'apv-b-gm@example.test',    true);
insert into public.demo_accounts (email, note) values ('apv-demo@example.test', '5-c 測試用展示帳號');
insert into public.demo_sessions (user_id, person_id) values
  ('5d000000-0000-0000-0000-000000000001', '4a000000-0000-0000-0000-000000000002');

create function apv_test.pid(p_who text) returns uuid
language sql stable as $$ select person_id from apv_test.users where who = p_who $$;

-- 模擬登入：角色改成 authenticated，權杖放 sub 與 email
create function apv_test.login(p_who text) returns void
language plpgsql as $$
declare
  u apv_test.users;
begin
  select * into strict u from apv_test.users where who = p_who;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', u.sub, 'email', u.email, 'role', 'authenticated')::text, true);
end $$;

-- 建一件已確認需求單的案件與一筆成功的試算，再放一版草稿報價（門檻快照＝QA 目前的門檻）
create function apv_test.new_quote(p_case_no text, p_owner text, p_level text, p_gross bigint, p_margin numeric,
  p_lead text default 'lead') returns uuid
language plpgsql as $$
declare
  v_case uuid := gen_random_uuid();
  v_req uuid := gen_random_uuid();
  v_calc uuid := gen_random_uuid();
  v_quote uuid := gen_random_uuid();
begin
  insert into public.cases (id, client_code, case_no, customer_name, owner_person_id)
    values (v_case, 'QA', p_case_no, '範例公司', apv_test.pid(p_owner));
  insert into public.requirement_versions (id, client_code, case_id, version_no, status, field_values, lead_status)
    values (v_req, 'QA', v_case, 1, 'confirmed', '{"qty":1}', p_lead);
  insert into public.calc_results (id, client_code, case_id, requirement_version_id, status, inputs)
    values (v_calc, 'QA', v_case, v_req, 'ok', '{"field_values":{"qty":1},"manual_items":[]}');
  insert into public.quotes (id, client_code, case_id, version_no, calc_result_id, price_net, tax, gross, margin,
      approval_level, status, summary)
    values (v_quote, 'QA', v_case, 1, v_calc, p_gross - p_gross / 21, p_gross / 21, p_gross, p_margin,
      p_level, 'draft', jsonb_build_object('thresholds', jsonb_build_object('margin_min', '0.15', 'gross_limit', 2000000)));
  return v_quote;
end $$;

create function apv_test.status(p_quote uuid) returns text
language sql stable as $$ select status from public.quotes where id = p_quote $$;

-- 這一版的核准紀錄：「關：核准人：決定」依寫入順序
create function apv_test.steps(p_quote uuid) returns text[]
language sql stable as $$
  select coalesce(array_agg(a.step || ':' || u.who || ':' || a.decision order by a.decided_at, a.step desc), '{}')
  from public.approvals a join apv_test.users u on u.person_id = a.approver_person_id
  where a.quote_id = p_quote
$$;
grant execute on all functions in schema apv_test to anon, authenticated, service_role;

create table apv_test.q (name text primary key, id uuid not null);
grant select on apv_test.q to authenticated, service_role;
create function apv_test.q(p_name text) returns uuid
language sql stable as $$ select id from apv_test.q where name = p_name $$;
grant execute on function apv_test.q(text) to authenticated, service_role;

-- 毛利率 0.29、含稅 126：只需主管。毛利率 0.1496：要加總經理。
insert into apv_test.q values
  ('basic',    apv_test.new_quote('APV-01', 'sales', 'manager',    126, 0.29)),
  ('two',      apv_test.new_quote('APV-02', 'sales', 'manager_gm', 10500, 0.1496)),
  ('proxy2',   apv_test.new_quote('APV-03', 'sales', 'manager_gm', 10500, 0.1496)),
  ('proxy1',   apv_test.new_quote('APV-04', 'sales', 'manager',    126, 0.29)),
  ('own2',     apv_test.new_quote('APV-05', 'mgr2',  'manager_gm', 2000000, 0.40)),
  ('own1',     apv_test.new_quote('APV-06', 'mgr2',  'manager',    1999999, 0.40)),
  ('again',    apv_test.new_quote('APV-07', 'sales', 'manager_gm', 10500, 0.1496)),
  ('mgr_rej',  apv_test.new_quote('APV-08', 'sales', 'manager',    126, 0.29)),
  ('req',      apv_test.new_quote('APV-09', 'sales', 'manager',    126, 0.29)),
  ('req_wait', apv_test.new_quote('APV-10', 'sales', 'manager',    126, 0.29)),
  ('fields',   apv_test.new_quote('APV-11', 'sales', 'manager',    126, 0.29)),
  ('thresh',   apv_test.new_quote('APV-12', 'sales', 'manager',    126, 0.29)),
  ('thresh_wait', apv_test.new_quote('APV-18', 'sales', 'manager', 126, 0.29)),
  ('thresh_rej', apv_test.new_quote('APV-19', 'sales', 'manager', 126, 0.29)),
  ('wrong',    apv_test.new_quote('APV-13', 'sales', 'manager',    126, 0.10)),
  ('nolevel',  apv_test.new_quote('APV-14', 'sales', null,         126, 0.29)),
  ('demo',     apv_test.new_quote('APV-15', 'sales', 'manager',    126, 0.29)),
  ('stale',    apv_test.new_quote('APV-16', 'sales', 'manager',    126, 0.29)),
  ('edge',     apv_test.new_quote('APV-17', 'sales', 'manager_gm', 1000, 0.149999999999999999999));

-- ════════════════════════════════════════════════════════════════════
-- 1. 誰能呼叫（AC-16、TECH-02）
-- ════════════════════════════════════════════════════════════════════
select ok(not has_function_privilege('anon', 'public.submit_quote(uuid)', 'execute'), '匿名使用者不能送核');
select ok(not has_function_privilege('anon', 'public.decide_quote(uuid,text,text)', 'execute'), '匿名使用者不能核准');
select ok(has_function_privilege('authenticated', 'public.submit_quote(uuid)', 'execute'), '登入者可以呼叫送核（資格由函式檢查）');
select ok(has_function_privilege('authenticated', 'public.decide_quote(uuid,text,text)', 'execute'), '登入者可以呼叫核准（資格由函式檢查）');
select is_empty($$
  select p.proname from pg_proc p
  where p.pronamespace = 'app'::regnamespace and p.proname in ('check_quote_ready', 'lock_quote')
    and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute')) $$,
  '送核與核准的內部檢查函式不能直接呼叫');

-- ════════════════════════════════════════════════════════════════════
-- 2. 送核：只有負責業務、草稿或退回、需求單仍是最新且已確認、門檻沒變（APV-01、APV-02、REQ-11）
-- ════════════════════════════════════════════════════════════════════
select apv_test.login('mgr');
select throws_ok($$ select public.submit_quote(apv_test.q('basic')) $$, '42501', null, '不是負責業務不能送核（主管也不行）');
select apv_test.login('b_mgr');
select throws_ok($$ select public.submit_quote(apv_test.q('basic')) $$, '42501', null, '別家的人送不了核（PERM-02）');
select throws_ok($$ select public.submit_quote('00000000-0000-0000-0000-000000000000') $$, '42501', null, '不存在的報價一樣拒絕');
select apv_test.login('sales');
select lives_ok($$ select public.submit_quote(apv_test.q('basic')) $$, '負責業務送核');
select is(apv_test.status(apv_test.q('basic')), 'submitted', '送核後狀態是送核中');
select ok((select submitted_at is not null and submitted_by_person_id = apv_test.pid('sales')
  from public.quotes where id = apv_test.q('basic')), '記下送核時間與送核人');
select is(apv_test.steps(apv_test.q('basic')), '{}'::text[], '送核時不先建核准紀錄');
select throws_ok($$ select public.submit_quote(apv_test.q('basic')) $$, '55000', null, '已在送核中，不能再送一次');

-- ════════════════════════════════════════════════════════════════════
-- 3. 只需主管：主管核准一次就完成；業務、別家、停用的人都不行（APV-01、APV-06、CORE-02、PERM-02）
-- ════════════════════════════════════════════════════════════════════
select throws_ok($$ select public.decide_quote(apv_test.q('basic'), 'approved', null) $$, '42501', null, '業務不能核准自己的報價');
select apv_test.login('b_mgr');
select throws_ok($$ select public.decide_quote(apv_test.q('basic'), 'approved', null) $$, '42501', null, '別家的主管不能核准');
select apv_test.login('b_gm');
select throws_ok($$ select public.decide_quote(apv_test.q('basic'), 'approved', null) $$, '42501', null, '別家的總經理不能核准');
select apv_test.login('mgr_off');
select throws_ok($$ select public.decide_quote(apv_test.q('basic'), 'approved', null) $$, '42501', null, '停用的主管不能核准');
select apv_test.login('mgr');
select throws_ok($$ select public.decide_quote(apv_test.q('basic'), 'maybe', null) $$, '22023', null, '只能選核准或退回');
select throws_ok($$ select public.decide_quote(apv_test.q('basic'), 'rejected', '  ') $$, '22023', null, '退回沒寫原因被拒');
select throws_ok($$ select public.decide_quote(apv_test.q('basic'), 'rejected', null) $$, '22023', null, '退回原因是空的被拒');
select is(apv_test.status(apv_test.q('basic')), 'submitted', '被拒的操作不改狀態');
select lives_ok($$ select public.decide_quote(apv_test.q('basic'), 'approved', null) $$, '主管核准');
select is(apv_test.status(apv_test.q('basic')), 'approved', '只需主管：主管核准一次就完成');
select is(apv_test.steps(apv_test.q('basic')), array['manager:mgr:approved'], '寫入一筆主管關的核准紀錄');
select ok((select login_user_id = '5a000000-0000-0000-0000-000000000002' and login_email = 'apv-mgr@example.test'
  and decided_at is not null and not is_imported
  from public.approvals where quote_id = apv_test.q('basic')), '核准紀錄記下登入帳號與信箱（APV-06）');
select throws_ok($$ select public.decide_quote(apv_test.q('basic'), 'approved', null) $$, '55000', null, '已核准的版本不能再核准');

-- ════════════════════════════════════════════════════════════════════
-- 4. 要加總經理：主管先、總經理後；主管關已核後主管再按被拒（APV-01、APV-02）
-- ════════════════════════════════════════════════════════════════════
select apv_test.login('sales');
select lives_ok($$ select public.submit_quote(apv_test.q('two')) $$, '（準備）送核');
select apv_test.login('mgr');
select lives_ok($$ select public.decide_quote(apv_test.q('two'), 'approved', '同意') $$, '主管核准主管關');
select is(apv_test.status(apv_test.q('two')), 'submitted', '要總經理時，主管核准後仍在送核中');
select throws_ok($$ select public.decide_quote(apv_test.q('two'), 'approved', null) $$, '55000', null, '主管關已核，主管再按被拒（等總經理）');
select apv_test.login('mgr2');
select throws_ok($$ select public.decide_quote(apv_test.q('two'), 'approved', null) $$, '55000', null, '另一位主管也不能代替總經理');
select apv_test.login('gm');
select lives_ok($$ select public.decide_quote(apv_test.q('two'), 'approved', null) $$, '總經理加核');
select is(apv_test.status(apv_test.q('two')), 'approved', '兩關都核准才變已核准');
select is(apv_test.steps(apv_test.q('two')), array['manager:mgr:approved', 'gm:gm:approved'], '紀錄依序是主管、總經理');
select is((select reason from public.approvals where quote_id = apv_test.q('two') and step = 'manager'), '同意', '核准時可留一句話');

-- ════════════════════════════════════════════════════════════════════
-- 5. 總經理代核：主管關未決時總經理直接處理；要總經理的一次完成兩關、紀錄兩筆（APV-01、CORE-02）
-- ════════════════════════════════════════════════════════════════════
select apv_test.login('sales');
select lives_ok($$ select public.submit_quote(apv_test.q('proxy2')) $$, '（準備）送核');
select lives_ok($$ select public.submit_quote(apv_test.q('proxy1')) $$, '（準備）送核');
select apv_test.login('gm');
select lives_ok($$ select public.decide_quote(apv_test.q('proxy2'), 'approved', null) $$, '總經理代核要加總經理的報價');
select is(apv_test.status(apv_test.q('proxy2')), 'approved', '代核一次完成兩關');
select is(apv_test.steps(apv_test.q('proxy2')), array['manager:gm:approved', 'gm:gm:approved'], '代核寫兩筆：主管關與總經理關的核准人都是總經理');
select is((select count(distinct decided_at)::int from public.approvals where quote_id = apv_test.q('proxy2')), 1, '兩筆是同一個時間');
select lives_ok($$ select public.decide_quote(apv_test.q('proxy1'), 'approved', null) $$, '總經理代核只需主管的報價');
select is(apv_test.steps(apv_test.q('proxy1')), array['manager:gm:approved'], '只需主管的代核只寫主管關一筆');
select is(apv_test.status(apv_test.q('proxy1')), 'approved', '代核後已核准');

-- ════════════════════════════════════════════════════════════════════
-- 6. 業務主管自己負責的案子：可以自己核准主管關，達門檻仍要總經理（CORE-02、APV-01）
-- ════════════════════════════════════════════════════════════════════
select apv_test.login('mgr2');
select lives_ok($$ select public.submit_quote(apv_test.q('own2')) $$, '主管是負責業務時可以送核');
select lives_ok($$ select public.decide_quote(apv_test.q('own2'), 'approved', null) $$, '主管核准自己負責的案子');
select is(apv_test.status(apv_test.q('own2')), 'submitted', '含稅 2,000,000 達門檻，仍等總經理');
select lives_ok($$ select public.submit_quote(apv_test.q('own1')) $$, '（準備）送核');
select lives_ok($$ select public.decide_quote(apv_test.q('own1'), 'approved', null) $$, '（準備）核准');
select is(apv_test.status(apv_test.q('own1')), 'approved', '含稅 1,999,999 只需主管：自己核准即完成');
select apv_test.login('gm');
select lives_ok($$ select public.decide_quote(apv_test.q('own2'), 'approved', null) $$, '（準備）核准');
select is(apv_test.steps(apv_test.q('own2')), array['manager:mgr2:approved', 'gm:gm:approved'], '總經理加核後完成');

-- ════════════════════════════════════════════════════════════════════
-- 7. 退回要原因；退回後原版重新送核，上一輪的核准不算（APV-01、設計 R-12）
-- ════════════════════════════════════════════════════════════════════
select apv_test.login('sales');
select lives_ok($$ select public.submit_quote(apv_test.q('again')) $$, '（準備）送核');
select apv_test.login('mgr');
select lives_ok($$ select public.decide_quote(apv_test.q('again'), 'approved', null) $$, '（準備）核准');
select apv_test.login('gm');
select lives_ok($$ select public.decide_quote(apv_test.q('again'), 'rejected', ' 請先確認範圍 ') $$, '總經理退回');
select is(apv_test.status(apv_test.q('again')), 'rejected', '任一人退回就回到業務');
select is((select reason from public.approvals where quote_id = apv_test.q('again') and step = 'gm'), '請先確認範圍', '退回原因存下來（去掉前後空白）');
select apv_test.login('sales');
select lives_ok($$ select public.submit_quote(apv_test.q('again')) $$, '退回後原版可以重新送核');
select apv_test.login('mgr');
select lives_ok($$ select public.decide_quote(apv_test.q('again'), 'approved', null) $$,
  '重新送核後主管要重新核（上一輪的主管核准不算，否則這裡會被拒「等總經理」）');
select is(apv_test.status(apv_test.q('again')), 'submitted', '重新核了主管關，仍等總經理');
select apv_test.login('gm');
select lives_ok($$ select public.decide_quote(apv_test.q('again'), 'approved', null) $$, '（準備）核准');
select is(apv_test.status(apv_test.q('again')), 'approved', '這一輪兩關都核准才完成');

select apv_test.login('sales');
select lives_ok($$ select public.submit_quote(apv_test.q('mgr_rej')) $$, '（準備）送核');
select apv_test.login('mgr');
select lives_ok($$ select public.decide_quote(apv_test.q('mgr_rej'), 'rejected', '價格要再談') $$, '主管退回');
select is(apv_test.steps(apv_test.q('mgr_rej')), array['manager:mgr:rejected'], '退回紀錄寫在主管關');
select throws_ok($$ select public.decide_quote(apv_test.q('mgr_rej'), 'approved', null) $$, '55000', null, '退回後不能再核准，要先重新送核');

-- ════════════════════════════════════════════════════════════════════
-- 8. 需求單改回待確認或內容變了：送核與核准都被拒（REQ-11、設計 R-7）
-- ════════════════════════════════════════════════════════════════════
select apv_test.login('sales');
select lives_ok($$ select public.submit_quote(apv_test.q('req_wait')) $$, '（準備）送核');
reset role;
update public.requirement_versions set status = 'pending'
  where case_id in (select case_id from public.quotes where id in (apv_test.q('req'), apv_test.q('req_wait')));
update public.requirement_versions set field_values = '{"qty":2}'
  where case_id = (select case_id from public.quotes where id = apv_test.q('fields'));
select apv_test.login('sales');
select throws_ok($$ select public.submit_quote(apv_test.q('req')) $$, '40001', null, '需求單待確認時不能送核');
select throws_ok($$ select public.submit_quote(apv_test.q('fields')) $$, '40001', null, '需求單內容和試算時不同，不能送核');
select apv_test.login('mgr');
select throws_ok($$ select public.decide_quote(apv_test.q('req_wait'), 'approved', null) $$, '40001', null, '送核後需求單改回待確認，不能核准');
select is(apv_test.status(apv_test.q('req_wait')), 'submitted', '被拒時狀態不變');
select lives_ok($$ select public.decide_quote(apv_test.q('req_wait'), 'rejected', '需求單要重新確認') $$,
  '需求單改回待確認後仍可退回，不會卡在送核中');
select is(apv_test.status(apv_test.q('req_wait')), 'rejected', '退回後回到業務');

-- ════════════════════════════════════════════════════════════════════
-- 9. 門檻改了、層級和金額對不上、沒有層級：不能送核（APV-02、INV-4）
--    送核後才改門檻：照送核當時的層級核准（設計 R-11、submit_quote；Q-090-1 選 B，devlog A-092）
-- ════════════════════════════════════════════════════════════════════
select apv_test.login('sales');
select lives_ok($$ select public.submit_quote(apv_test.q('thresh_wait')) $$, '（準備）送核');
select lives_ok($$ select public.submit_quote(apv_test.q('thresh_rej')) $$, '（準備）送核');
reset role;
-- 毛利率 29% 在新門檻 30% 下會要總經理；送核時（門檻 15%）只需主管
update public.approval_thresholds set margin_min = 0.3 where client_code = 'QA';
select apv_test.login('sales');
select throws_ok($$ select public.submit_quote(apv_test.q('thresh')) $$, '40001', null, '門檻和試算時不同，要重新試算');
select apv_test.login('mgr');
select lives_ok($$ select public.decide_quote(apv_test.q('thresh_wait'), 'approved', null) $$,
  '送核後門檻改了，仍照送核時的層級核准');
select is(apv_test.status(apv_test.q('thresh_wait')), 'approved', '送核時只需主管：主管核准就完成，不因新門檻多加總經理');
select lives_ok($$ select public.decide_quote(apv_test.q('thresh_rej'), 'rejected', '門檻已調整，請重新試算') $$,
  '門檻改了也可以退回');
reset role;
update public.approval_thresholds set margin_min = 0.15 where client_code = 'QA';
select apv_test.login('sales');
select throws_ok($$ select public.submit_quote(apv_test.q('wrong')) $$, '22023', null, '毛利率 10% 卻標只需主管：層級和金額對不上，拒絕');
select throws_ok($$ select public.submit_quote(apv_test.q('nolevel')) $$, '22023', null, '沒有核准層級的版本不能送核');
select lives_ok($$ select public.submit_quote(apv_test.q('edge')) $$, '毛利率 0.1499…（未四捨五入）標要加總經理，和資料庫判斷一致');

-- ════════════════════════════════════════════════════════════════════
-- 10. 展示帳號切換成業務主管後核准，記到那位主管（APV-06、DEMO-02）
-- ════════════════════════════════════════════════════════════════════
select lives_ok($$ select public.submit_quote(apv_test.q('demo')) $$, '（準備）送核');
select apv_test.login('demo');
select lives_ok($$ select public.decide_quote(apv_test.q('demo'), 'approved', null) $$, '展示帳號以業務主管身分核准');
select ok((select approver_person_id = apv_test.pid('mgr') and login_email = 'apv-demo@example.test'
  and login_user_id = '5d000000-0000-0000-0000-000000000001'
  from public.approvals where quote_id = apv_test.q('demo')), '核准人是切換後的主管，同時記下展示帳號');

-- ════════════════════════════════════════════════════════════════════
-- 11. 改價開新版本：已核准、送核中的舊版作廢，作廢的版本不能送核或核准（APV-05、AC-13）
-- ════════════════════════════════════════════════════════════════════
reset role;
select set_config('request.jwt.claims', '', true);
set local role service_role;
select lives_ok($$
  select public.save_quote_version(apv_test.pid('sales'), (select case_id from public.quotes where id = apv_test.q('basic')),
    jsonb_build_object('price_net', 110, 'tax', 6, 'gross', 116, 'margin', '0.2', 'approval_level', 'manager',
      'summary', jsonb_build_object('floor_price', 100, 'thresholds', jsonb_build_object('margin_min', '0.15', 'gross_limit', 2000000)),
      'expected_quote_id', apv_test.q('basic'),
      'expected_requirement_id', (select id from public.requirement_versions r where r.case_id = (select case_id from public.quotes where id = apv_test.q('basic'))),
      'calc_result_id', (select calc_result_id from public.quotes where id = apv_test.q('basic')))) $$,
  '已核准（未寄出）的版本改價');
reset role;
select is(apv_test.status(apv_test.q('basic')), 'superseded', '舊的已核准版本作廢');
select is((select status || ':' || approval_level from public.quotes
  where case_id = (select case_id from public.quotes where id = apv_test.q('basic')) and version_no = 2),
  'draft:manager', '新版本是草稿，層級一樣也要重新送核');
select apv_test.login('mgr');
select throws_ok($$ select public.decide_quote(apv_test.q('basic'), 'approved', null) $$, '40001', null, '作廢的版本不能核准');
select apv_test.login('sales');
select throws_ok($$ select public.submit_quote(apv_test.q('basic')) $$, '40001', null, '作廢的版本不能送核');

select apv_test.login('sales');
select lives_ok($$ select public.submit_quote(apv_test.q('stale')) $$, '（準備）送核');
reset role;
select set_config('request.jwt.claims', '', true);
set local role service_role;
select throws_ok($$
  select public.save_quote_version(apv_test.pid('sales'), (select case_id from public.quotes where id = apv_test.q('stale')),
    jsonb_build_object('price_net', 110, 'tax', 6, 'gross', 116, 'margin', '0.2', 'approval_level', 'boss',
      'summary', jsonb_build_object('floor_price', 100),
      'expected_quote_id', apv_test.q('stale'),
      'expected_requirement_id', (select id from public.requirement_versions r where r.case_id = (select case_id from public.quotes where id = apv_test.q('stale'))),
      'calc_result_id', (select calc_result_id from public.quotes where id = apv_test.q('stale')))) $$,
  '22023', null, '核准層級只能是 manager 或 manager_gm');
reset role;
select is(apv_test.status(apv_test.q('stale')), 'submitted', '存檔失敗時送核中的版本不動');

-- ════════════════════════════════════════════════════════════════════
-- 12. 自動進到提案（STG-01、REQ-11、設計 R-15、AC-15）
-- ════════════════════════════════════════════════════════════════════
insert into public.cases (id, client_code, case_no, customer_name, owner_person_id, stage) values
  ('6a000000-0000-0000-0000-000000000001', 'QA', 'STG-01', '範例公司', '4a000000-0000-0000-0000-000000000001', '可行性評估'),
  ('6a000000-0000-0000-0000-000000000002', 'QA', 'STG-02', '範例公司', '4a000000-0000-0000-0000-000000000001', '可行性評估'),
  ('6a000000-0000-0000-0000-000000000003', 'QA', 'STG-03', '範例公司', '4a000000-0000-0000-0000-000000000001', '可行性評估'),
  ('6a000000-0000-0000-0000-000000000004', 'QA', 'STG-04', '範例公司', '4a000000-0000-0000-0000-000000000001', '範圍確認'),
  ('6a000000-0000-0000-0000-000000000005', 'QA', 'STG-05', '範例公司', '4a000000-0000-0000-0000-000000000001', '可行性評估');
insert into public.requirement_versions (id, client_code, case_id, version_no, status, field_values, lead_status) values
  ('7a000000-0000-0000-0000-000000000001', 'QA', '6a000000-0000-0000-0000-000000000001', 1, 'confirmed', '{"qty":1}', 'lead'),
  ('7a000000-0000-0000-0000-000000000002', 'QA', '6a000000-0000-0000-0000-000000000002', 1, 'confirmed', '{"qty":1}', 'missing'),
  ('7a000000-0000-0000-0000-000000000003', 'QA', '6a000000-0000-0000-0000-000000000003', 1, 'confirmed', '{"qty":1}', 'lead'),
  ('7a000000-0000-0000-0000-000000000004', 'QA', '6a000000-0000-0000-0000-000000000004', 1, 'confirmed', '{"qty":1}', 'lead'),
  ('7a000000-0000-0000-0000-000000000005', 'QA', '6a000000-0000-0000-0000-000000000005', 1, 'confirmed', '{"qty":1}', 'lead');

create function apv_test.run(p_case uuid, p_status text, p_advance boolean default true) returns jsonb
language sql as $$
  select public.save_calc_run('4a000000-0000-0000-0000-000000000001', p_case,
    jsonb_build_object('status', p_status,
      'requirement_version_id', (select id from public.requirement_versions where case_id = p_case),
      'expected_calc_id', (select id from public.calc_results where case_id = p_case order by created_at desc, id desc limit 1),
      'expected_quote_id', (select id from public.quotes where case_id = p_case order by version_no desc limit 1),
      'inputs', '{"field_values":{"qty":1},"manual_items":[]}'::jsonb,
      'cost', 85, 'mgmt_fee', 0, 'suggested_price', 120, 'floor_price', 100, 'gross', 126, 'margin', '0.29',
      'summary', '{"tax":6}'::jsonb, 'items', '[{"amount":85}]'::jsonb, 'error', '{"reason":"測試錯誤"}'::jsonb),
    case when p_status = 'ok' then jsonb_build_object('price_net', 120, 'tax', 6, 'gross', 126, 'margin', '0.29',
      'approval_level', 'manager',
      'summary', jsonb_build_object('floor_price', 100, 'thresholds', jsonb_build_object('margin_min', '0.15', 'gross_limit', 2000000)))
    end,
    p_advance)
$$;
grant execute on function apv_test.run(uuid, text, boolean) to service_role;

select set_config('request.jwt.claims', '', true);
set local role service_role;
select is((apv_test.run('6a000000-0000-0000-0000-000000000001', 'ok'))->>'stage_changed', 'true', '線索＋試算成功 → 回覆已進到提案');
select is((apv_test.run('6a000000-0000-0000-0000-000000000002', 'ok'))->>'stage_changed', 'false', '待補資料：試算照算，不進提案');
select is((apv_test.run('6a000000-0000-0000-0000-000000000003', 'failed'))->>'stage_changed', 'false', '試算失敗：不進提案');
select is((apv_test.run('6a000000-0000-0000-0000-000000000004', 'ok'))->>'stage_changed', 'false', '已在提案以後：不動');
select is((apv_test.run('6a000000-0000-0000-0000-000000000005', 'ok', false))->>'stage_changed', 'false', '沒要求轉換時不動');
reset role;
select is((select array_agg(stage order by case_no) from public.cases where case_no like 'STG-0%'),
  array['提案', '可行性評估', '可行性評估', '範圍確認', '可行性評估'], '只有第一件從可行性評估變成提案');
select is((select approval_level from public.quotes where case_id = '6a000000-0000-0000-0000-000000000001'), 'manager',
  '試算存下的新版本帶著核准層級');
select ok((select count(*) = 1 and bool_and(from_value = '可行性評估' and to_value = '提案'
    and acting_person_id is null and login_user_id is null)
  from public.audit_logs where case_id = '6a000000-0000-0000-0000-000000000001' and action = 'stage'),
  '異動紀錄有一筆階段轉換，操作人是系統（STG-03）');
set local role service_role;
select is((apv_test.run('6a000000-0000-0000-0000-000000000001', 'ok'))->>'stage_changed', 'false', '已是提案再試算：不重複轉換');
reset role;
select is((select count(*)::int from public.audit_logs
  where case_id = '6a000000-0000-0000-0000-000000000001' and action = 'stage'), 1, '不會多寫階段紀錄');

select * from finish();
rollback;
