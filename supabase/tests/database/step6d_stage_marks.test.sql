-- 步驟 6-d 資料庫測試：業務標記階段（範圍確認、議價、成交）與異動紀錄（pgTAP）
-- 規則：STG-01（五階段依序、後三段業務標記、報價寄出後才能標記範圍確認）、STG-02（成交後狀態「已成交」）、
--       STG-03（每次變更寫異動紀錄：誰、什麼時候、從哪一段到哪一段；只能新增）、PERM-02、PERM-03、DEMO-02
-- 設計：A-098 R-11、AC-9
-- 跑法：supabase test db（要先 supabase start）。只用虛構公司 SM、SN 與 @example.test 信箱，最後 rollback。
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- ════════════════════════════════════════════════════════════════════
-- 0. 假資料與小工具
-- ════════════════════════════════════════════════════════════════════
insert into public.clients (code, name, industry, config_file, domain) values
  ('SM', '階段測試甲', '測試產業', 'sample', 'sm.example.test'),
  ('SN', '階段測試乙', '測試產業', 'sample', 'sn.example.test');

create schema sm_test;
grant usage on schema sm_test to anon, authenticated, service_role;

create table sm_test.users (who text primary key, email text not null, sub uuid not null, person_id uuid not null);
insert into sm_test.users values
  ('sales',   'sm-sales@example.test',   '5e000000-0000-0000-0000-000000000001', '4e000000-0000-0000-0000-000000000001'),
  ('sales2',  'sm-sales2@example.test',  '5e000000-0000-0000-0000-000000000002', '4e000000-0000-0000-0000-000000000002'),
  ('manager', 'sm-manager@example.test', '5e000000-0000-0000-0000-000000000003', '4e000000-0000-0000-0000-000000000003'),
  ('gm',      'sm-gm@example.test',      '5e000000-0000-0000-0000-000000000004', '4e000000-0000-0000-0000-000000000004'),
  ('n_sales', 'sn-sales@example.test',   '5f000000-0000-0000-0000-000000000001', '4f000000-0000-0000-0000-000000000001');
grant select on sm_test.users to anon, authenticated, service_role;

insert into public.people (id, client_code, name, system_role, email, active) values
  ('4e000000-0000-0000-0000-000000000001', 'SM', '甲業務',   'sales',   'sm-sales@example.test',   true),
  ('4e000000-0000-0000-0000-000000000002', 'SM', '甲業務二', 'sales',   'sm-sales2@example.test',  true),
  ('4e000000-0000-0000-0000-000000000003', 'SM', '甲主管',   'manager', 'sm-manager@example.test', true),
  ('4e000000-0000-0000-0000-000000000004', 'SM', '甲總經理', 'gm',      'sm-gm@example.test',      true),
  ('4f000000-0000-0000-0000-000000000001', 'SN', '乙業務',   'sales',   'sn-sales@example.test',   true);

create function sm_test.pid(p_who text) returns uuid
language sql stable as $$ select person_id from sm_test.users where who = p_who $$;

create function sm_test.login(p_who text) returns void
language plpgsql as $$
declare
  u sm_test.users;
begin
  select * into strict u from sm_test.users where who = p_who;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', u.sub, 'email', u.email, 'role', 'authenticated')::text, true);
end $$;

create function sm_test.logout() returns void
language plpgsql as $$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
end $$;

-- 一件 SM 的案件：負責業務、階段、狀態可指定；p_quote：none（沒有報價）／approved（核准但沒寄出）／sent（已寄出）
create function sm_test.new_case(p_case_no text, p_owner text, p_stage text, p_status text, p_quote text) returns uuid
language plpgsql as $$
declare
  v_case uuid := gen_random_uuid();
begin
  insert into public.cases (id, client_code, case_no, customer_name, owner_person_id, stage, status)
    values (v_case, 'SM', p_case_no, '範例公司', sm_test.pid(p_owner), p_stage, p_status);
  if p_quote in ('approved', 'sent') then
    -- 直接放一版報價（流程在 6-a～6-c 測過；這裡只要「有沒有寄出」）
    insert into public.quotes (client_code, case_id, version_no, price_net, tax, gross, status, quote_no, sent_on)
      values ('SM', v_case, 1, 100000, 5000, 105000, p_quote,
              case when p_quote = 'sent' then 'Q-' || p_case_no end,
              case when p_quote = 'sent' then date '2026-10-14' end);
  end if;
  return v_case;
end $$;

create function sm_test.case_id(p_case_no text) returns uuid
language sql stable as $$ select id from public.cases where case_no = p_case_no $$;

-- 這件案件的階段異動紀錄，依先後排成「從→到」
create function sm_test.stage_trail(p_case_no text) returns text
language sql stable as $$
  select coalesce(string_agg(a.from_value || '→' || a.to_value, '、' order by a.id), '')
  from public.audit_logs a
  where a.case_id = sm_test.case_id(p_case_no) and a.entity = 'cases' and a.action = 'stage'
$$;

select sm_test.new_case('SM-NONE',   'sales', '提案',       '進行中',   'none');
select sm_test.new_case('SM-APPR',   'sales', '提案',       '進行中',   'approved');
select sm_test.new_case('SM-FLOW',   'sales', '提案',       '進行中',   'sent');
select sm_test.new_case('SM-FEAS',   'sales', '可行性評估', '進行中',   'none');
select sm_test.new_case('SM-WAIT',   'sales', '提案',       '待補資料', 'sent');
select sm_test.new_case('SM-LOST',   'sales', '範圍確認',   '未成交結案', 'sent');
select sm_test.new_case('SM-NOOWN',  null,    '提案',       '進行中',   'sent');

-- 匯入的案件：追蹤表上已寄出的報價（STG-05）也算「已寄出」
insert into public.cases (id, client_code, case_no, customer_name, owner_person_id, stage, status, is_imported)
  values ('6e000000-0000-0000-0000-000000000001', 'SM', 'SM-IMP', '範例公司', sm_test.pid('sales'), '提案', '進行中', true);
insert into public.quotes (client_code, case_id, version_no, status, quote_no, quote_date, sent_on, price_net, is_imported, imported_approval_text)
  values ('SM', '6e000000-0000-0000-0000-000000000001', 1, 'sent', 'Q-SM-IMP', date '2026-10-01', date '2026-10-01', 50000, true, '全部核准');

-- ════════════════════════════════════════════════════════════════════
-- 1. 權限：只有登入、而且是這件案件的負責業務才能標記（PERM-02、PERM-03）
-- ════════════════════════════════════════════════════════════════════
select has_function('public', 'mark_case_stage', array['uuid', 'text'], '有 mark_case_stage(案件, 要標記的階段)');

select ok(not has_function_privilege('anon', 'public.mark_case_stage(uuid, text)', 'execute'),
  '沒登入的人不能呼叫 mark_case_stage');
select ok(has_function_privilege('authenticated', 'public.mark_case_stage(uuid, text)', 'execute'),
  '登入者可以呼叫 mark_case_stage（資格由函式自己檢查）');

select sm_test.login('sales2');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-FLOW'), '範圍確認') $$,
  '42501', '只有這個案件的負責業務能標記階段',
  '同公司的其他業務不能標記（PERM-03）');

select sm_test.login('manager');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-FLOW'), '範圍確認') $$,
  '42501', '只有這個案件的負責業務能標記階段',
  '業務主管不是負責業務，也不能標記（PERM-03：標記跟著負責業務走）');

select sm_test.login('gm');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-FLOW'), '範圍確認') $$,
  '42501', '只有這個案件的負責業務能標記階段',
  '總經理不能標記（PERM-03）');

select sm_test.login('n_sales');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-FLOW'), '範圍確認') $$,
  '42501', '找不到這個案件',
  '別家的人看不到、也標記不了這件案件（PERM-02）');

select sm_test.login('sales');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-NOOWN'), '範圍確認') $$,
  '42501', '只有這個案件的負責業務能標記階段',
  '還沒指派負責業務的案件，誰都不能標記（FUP-02、PERM-03）');

select sm_test.logout();
select is(sm_test.stage_trail('SM-FLOW'), '', '被擋下的標記都沒有留下階段異動紀錄');
select is((select stage from public.cases where case_no = 'SM-FLOW'), '提案', '被擋下後案件仍停在提案');

-- ════════════════════════════════════════════════════════════════════
-- 2. 提案 → 範圍確認：要有一版報價已寄出（STG-01；設計 R-11）
-- ════════════════════════════════════════════════════════════════════
select sm_test.login('sales');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-NONE'), '範圍確認') $$,
  '22023', '報價還沒寄出，不能標記客戶確認範圍',
  '沒有報價時不能標記範圍確認');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-APPR'), '範圍確認') $$,
  '22023', '報價還沒寄出，不能標記客戶確認範圍',
  '報價核准了但還沒寄出，也不能標記範圍確認（寄出後案子仍停在提案等客戶回覆）');

select is((public.mark_case_stage(sm_test.case_id('SM-IMP'), '範圍確認')) ->> 'stage', '範圍確認',
  '匯入的案件，追蹤表上已寄出的報價也算已寄出（STG-05）');

-- ════════════════════════════════════════════════════════════════════
-- 3. 依序、不跳級、不倒退（STG-01）
-- ════════════════════════════════════════════════════════════════════
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-FLOW'), '議價') $$,
  '22023', '階段要依序標記：目前是「提案」，下一步是「範圍確認」',
  '提案不能直接跳到議價');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-FLOW'), '簽約') $$,
  '22023', '階段要依序標記：目前是「提案」，下一步是「範圍確認」',
  '提案不能直接跳到簽約');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-FLOW'), '提案') $$,
  '22023', '業務只能標記範圍確認、議價、簽約（可行性評估→提案由系統自動轉）',
  '業務不能自己標記提案');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-FLOW'), '已成交') $$,
  '22023', '業務只能標記範圍確認、議價、簽約（可行性評估→提案由系統自動轉）',
  '不是階段名稱的值擋下');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-FEAS'), '範圍確認') $$,
  '22023', '案子還在可行性評估，要等需求單確認、試算成功後由系統轉到提案',
  '還在可行性評估的案子不能標記（第一段由系統自動轉）');

-- 正常流程：提案 → 範圍確認 → 議價 → 簽約
select is(public.mark_case_stage(sm_test.case_id('SM-FLOW'), '範圍確認'),
  jsonb_build_object('case_no', 'SM-FLOW', 'stage', '範圍確認', 'status', '進行中'),
  '報價寄出後，負責業務標記客戶確認範圍');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-FLOW'), '範圍確認') $$,
  '22023', '階段要依序標記：目前是「範圍確認」，下一步是「議價」',
  '同一段不能重複標記');
select is(public.mark_case_stage(sm_test.case_id('SM-FLOW'), '議價') ->> 'stage', '議價', '標記進入議價');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-FLOW'), '範圍確認') $$,
  '22023', '階段要依序標記：目前是「議價」，下一步是「簽約」',
  '不能倒退回範圍確認');
select is(public.mark_case_stage(sm_test.case_id('SM-FLOW'), '簽約'),
  jsonb_build_object('case_no', 'SM-FLOW', 'stage', '簽約', 'status', '已成交'),
  '標記成交：階段到簽約，狀態一起改成「已成交」（STG-02、設計 A-3）');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-FLOW'), '簽約') $$,
  '22023', '案件狀態是「已成交」，不能再標記階段',
  '成交後不能再標記');

-- 狀態不是「進行中」的案件不能標記（設計 R-11）
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-WAIT'), '範圍確認') $$,
  '22023', '案件狀態是「待補資料」，不能再標記階段',
  '待補資料的案件不能標記');
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-LOST'), '議價') $$,
  '22023', '案件狀態是「未成交結案」，不能再標記階段',
  '已結案的案件不能標記');

-- ════════════════════════════════════════════════════════════════════
-- 4. 異動紀錄：每一段一筆，記下誰、什麼時候、從哪一段到哪一段（STG-03、DEMO-02）
-- ════════════════════════════════════════════════════════════════════
select sm_test.logout();
select is(sm_test.stage_trail('SM-FLOW'), '提案→範圍確認、範圍確認→議價、議價→簽約',
  '三次標記各留一筆階段異動紀錄，從哪一段到哪一段都對');
select is(
  (select count(*)::int from public.audit_logs a
   where a.case_id = sm_test.case_id('SM-FLOW') and a.action = 'stage'
     and a.login_email = 'sm-sales@example.test' and a.acting_person_id = sm_test.pid('sales')
     and a.login_user_id = '5e000000-0000-0000-0000-000000000001' and a.at is not null),
  3, '每筆都記下登入帳號、當時的身分與時間（STG-03、DEMO-02）');
select is(
  (select string_agg(a.from_value || '→' || a.to_value, '、' order by a.id) from public.audit_logs a
   where a.case_id = sm_test.case_id('SM-FLOW') and a.action = 'status'),
  '進行中→已成交', '成交時狀態改變也留一筆紀錄');
select is(sm_test.stage_trail('SM-IMP'), '提案→範圍確認', '匯入的案件標記後也照 STG-03 記錄');

-- DEMO-02：展示帳號切換身分後，權限照切換後的身分判斷；紀錄同時記下登入帳號與切換後的身分
select sm_test.new_case('SM-DEMO', 'sales', '提案', '進行中', 'sent');
insert into sm_test.users values
  ('demo', 'sm-demo@example.test', '5e000000-0000-0000-0000-0000000000d0', '00000000-0000-0000-0000-000000000000');
insert into public.demo_accounts (email, note) values ('sm-demo@example.test', '測試用展示帳號');
update public.system_settings set identity_switch_enabled = true where id = 1;

select sm_test.login('demo');
select public.switch_identity(sm_test.pid('manager'));
select throws_ok($$ select public.mark_case_stage(sm_test.case_id('SM-DEMO'), '範圍確認') $$,
  '42501', '只有這個案件的負責業務能標記階段',
  '展示帳號切成業務主管時不能標記（PERM-03、DEMO-02）');
select public.switch_identity(sm_test.pid('sales'));
select is(public.mark_case_stage(sm_test.case_id('SM-DEMO'), '範圍確認') ->> 'stage', '範圍確認',
  '展示帳號切成負責業務時可以標記（DEMO-02）');
select sm_test.logout();
select is(
  (select count(*)::int from public.audit_logs a
   where a.case_id = sm_test.case_id('SM-DEMO') and a.action = 'stage'
     and a.from_value = '提案' and a.to_value = '範圍確認'
     and a.login_email = 'sm-demo@example.test' and a.login_user_id = '5e000000-0000-0000-0000-0000000000d0'
     and a.acting_person_id = sm_test.pid('sales')),
  1, '切換身分後的標記，異動紀錄記下登入帳號（展示帳號）與當時的身分（負責業務）（STG-03、DEMO-02）');

-- 紀錄只能新增（既有觸發器；這裡確認標記留下的紀錄也改不了）
select throws_ok($$ update public.audit_logs set to_value = '提案' where case_id = sm_test.case_id('SM-FLOW') $$,
  'P0001', '異動紀錄只能新增，不能修改或刪除（STG-03）',
  '階段異動紀錄不能修改');

-- 登入者不能繞過函式直接改案件階段（案件表沒有「更新」的列級權限規則，直接改不會改到任何一列）
select sm_test.login('sales');
select is_empty($$ update public.cases set stage = '議價' where case_no = 'SM-IMP' returning id $$,
  '負責業務也不能直接改案件表的階段，只能經過 mark_case_stage');
select sm_test.logout();
select is((select stage from public.cases where case_no = 'SM-IMP'), '範圍確認', '直接改沒有生效');

select * from finish();
rollback;
