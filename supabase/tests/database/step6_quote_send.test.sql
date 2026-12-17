-- 步驟 6-a 資料庫測試：核准鎖定、寄出時帶入報價日、有效期限與單號、改版加 -Rn（pgTAP）
-- 規則：APV-08、QUOTE-03、QUOTE-05、APV-01、PERM-02、PERM-03、CORE-05、NFR-01
-- 設計：A-098 R-5、R-7、P-2、AC-3（資料庫部分）、AC-4、AC-8；鎖定時機照 A-101 決定（核准後才鎖，照 APV-08 字面）
-- 跑法：supabase test db（要先 supabase start）。只用虛構公司 SQ、SR 與 @example.test 信箱，最後 rollback。
begin;
create extension if not exists pgtap with schema extensions;
select * from no_plan();

-- ════════════════════════════════════════════════════════════════════
-- 0. 假資料與小工具
-- ════════════════════════════════════════════════════════════════════
insert into public.clients (code, name, industry, config_file, domain) values
  ('SQ', '寄出測試甲', '測試產業', 'sample', 'sq.example.test'),
  ('SR', '寄出測試乙', '測試產業', 'sample', 'sr.example.test');

create schema snd_test;
grant usage on schema snd_test to anon, authenticated, service_role;

create table snd_test.users (who text primary key, email text not null, sub uuid not null, person_id uuid not null);
insert into snd_test.users values
  ('sales',  'snd-sales@example.test',  '5e000000-0000-0000-0000-000000000001', '4e000000-0000-0000-0000-000000000001'),
  ('sales2', 'snd-sales2@example.test', '5e000000-0000-0000-0000-000000000002', '4e000000-0000-0000-0000-000000000002'),
  ('mgr',    'snd-mgr@example.test',    '5e000000-0000-0000-0000-000000000003', '4e000000-0000-0000-0000-000000000003'),
  ('gm',     'snd-gm@example.test',     '5e000000-0000-0000-0000-000000000004', '4e000000-0000-0000-0000-000000000004'),
  ('r_sales', 'snd-r-sales@example.test', '5f000000-0000-0000-0000-000000000001', '4f000000-0000-0000-0000-000000000001'),
  ('gone',   'snd-gone@example.test',   '5e000000-0000-0000-0000-000000000005', '4e000000-0000-0000-0000-000000000005');
grant select on snd_test.users to anon, authenticated, service_role;

insert into public.people (id, client_code, name, system_role, email, active) values
  ('4e000000-0000-0000-0000-000000000001', 'SQ', '甲業務',   'sales',   'snd-sales@example.test',  true),
  ('4e000000-0000-0000-0000-000000000002', 'SQ', '甲業務二', 'sales',   'snd-sales2@example.test', true),
  ('4e000000-0000-0000-0000-000000000003', 'SQ', '甲主管',   'manager', 'snd-mgr@example.test',    true),
  ('4e000000-0000-0000-0000-000000000004', 'SQ', '甲總經理', 'gm',      'snd-gm@example.test',     true),
  ('4f000000-0000-0000-0000-000000000001', 'SR', '乙業務',   'sales',   'snd-r-sales@example.test', true),
  ('4e000000-0000-0000-0000-000000000005', 'SQ', '甲離職業務', 'sales', 'snd-gone@example.test',   true);

-- 產業設定：有效天數 30、7，另一份沒有 quote_valid_days（QUOTE-03 的天數只從設定檔讀，CORE-01）
insert into public.industry_configs (id, client_code, config_name, version_no, status, content) values
  ('7e000000-0000-0000-0000-000000000030', 'SQ', 'sample', 1, 'active',
   '{"reminders":[{"row":2,"code":"quote_valid_days","name":"報價有效期","value":"30","unit":"天"}]}'),
  ('7e000000-0000-0000-0000-000000000007', 'SQ', 'sample', 2, 'superseded',
   '{"reminders":[{"row":2,"code":"quote_valid_days","name":"報價有效期","value":"7","unit":"天"}]}'),
  ('7e000000-0000-0000-0000-000000000000', 'SQ', 'sample', 3, 'superseded',
   '{"reminders":[{"row":2,"code":"quote_remind_days","name":"提醒天數","value":"3","unit":"天"}]}'),
  ('7e000000-0000-0000-0000-0000000000a1', 'SQ', 'sample', 4, 'superseded',
   '{"reminders":[{"row":2,"code":"quote_valid_days","name":"報價有效期","value":"0","unit":"天"}]}'),
  ('7e000000-0000-0000-0000-0000000000a2', 'SQ', 'sample', 5, 'superseded',
   '{"reminders":[{"row":2,"code":"quote_valid_days","name":"報價有效期","value":"abc","unit":"天"}]}'),
  ('7e000000-0000-0000-0000-0000000000a3', 'SQ', 'sample', 6, 'superseded',
   '{"reminders":[{"row":2,"code":"quote_valid_days","name":"報價有效期","value":"30.5","unit":"天"}]}'),
  ('7f000000-0000-0000-0000-000000000030', 'SR', 'sample', 1, 'active',
   '{"reminders":[{"row":2,"code":"quote_valid_days","name":"報價有效期","value":"30","unit":"天"}]}');

create function snd_test.pid(p_who text) returns uuid
language sql stable as $$ select person_id from snd_test.users where who = p_who $$;

-- 模擬登入：角色改成 authenticated，權杖放 sub 與 email
create function snd_test.login(p_who text) returns void
language plpgsql as $$
declare
  u snd_test.users;
begin
  select * into strict u from snd_test.users where who = p_who;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', u.sub, 'email', u.email, 'role', 'authenticated')::text, true);
end $$;

create function snd_test.logout() returns void
language plpgsql as $$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
end $$;

-- 基準日（CORE-05）：測試裡改系統設定，最後 rollback
create function snd_test.base(p_date date) returns void
language sql as $$ update public.system_settings set base_date = p_date where id = 1 $$;

-- 建一件已確認需求單的案件、一筆成功的試算（記下用哪一版產業設定）與第 1 版草稿報價
create function snd_test.new_case(p_client text, p_case_no text, p_owner text, p_config uuid) returns uuid
language plpgsql as $$
declare
  v_case uuid := gen_random_uuid();
  v_req uuid := gen_random_uuid();
  v_calc uuid := gen_random_uuid();
  v_quote uuid := gen_random_uuid();
begin
  insert into public.cases (id, client_code, case_no, customer_name, owner_person_id, stage)
    values (v_case, p_client, p_case_no, '範例公司', snd_test.pid(p_owner), '提案');
  insert into public.requirement_versions (id, client_code, case_id, version_no, status, field_values, lead_status)
    values (v_req, p_client, v_case, 1, 'confirmed', '{"qty":1}', 'lead');
  insert into public.calc_results (id, client_code, case_id, requirement_version_id, industry_config_id, status, inputs)
    values (v_calc, p_client, v_case, v_req, p_config, 'ok', '{"field_values":{"qty":1},"manual_items":[]}');
  insert into public.quotes (id, client_code, case_id, version_no, calc_result_id, price_net, tax, gross, margin,
      approval_level, status, summary)
    values (v_quote, p_client, v_case, 1, v_calc, 100000, 5000, 105000, 0.30, 'manager', 'draft',
      '{"floor_price":90000}');
  return v_case;
end $$;

-- 這個案件目前最新的一版
create function snd_test.latest(p_case uuid) returns uuid
language sql stable as $$ select id from public.quotes where case_id = p_case order by version_no desc limit 1 $$;

-- 核准：直接把狀態改成 approved（送核與核准的規則在 step5c_approval.test.sql 測），觸發器會寫一筆 status 異動紀錄
create function snd_test.approve(p_case uuid) returns uuid
language plpgsql as $$
declare
  v_quote uuid := snd_test.latest(p_case);
begin
  update public.quotes set status = 'submitted' where id = v_quote;
  update public.quotes set status = 'approved' where id = v_quote;
  return v_quote;
end $$;

create function snd_test.reject(p_case uuid) returns uuid
language plpgsql as $$
declare
  v_quote uuid := snd_test.latest(p_case);
begin
  update public.quotes set status = 'submitted' where id = v_quote;
  update public.quotes set status = 'rejected' where id = v_quote;
  return v_quote;
end $$;

-- 改價：用步驟 5 真正的函式開新版本（舊版作廢、已寄出的保留；CALC-07、APV-05、APV-08）
create function snd_test.reprice(p_case uuid, p_price bigint) returns uuid
language plpgsql as $$
declare
  v_case public.cases;
  v_calc uuid;
begin
  select * into v_case from public.cases where id = p_case;
  select calc_result_id into v_calc from public.quotes where id = snd_test.latest(p_case);
  return app.insert_calc_quote(v_case, v_case.owner_person_id, v_calc, jsonb_build_object(
    'price_net', p_price, 'tax', p_price / 20, 'gross', p_price + p_price / 20, 'margin', '0.30',
    'approval_level', 'manager', 'summary', jsonb_build_object('floor_price', 90000)));
end $$;

-- 寄出：6-c 才做寄信；這裡只模擬寄成功後的狀態
create function snd_test.mark_sent(p_quote uuid) returns void
language sql as $$
  update public.quotes set status = 'sent', sent_on = quote_date where id = p_quote
$$;

-- 用業務身分按「寄出」的第一步，回傳寫入的單號
create function snd_test.prep(p_who text, p_quote uuid) returns jsonb
language plpgsql as $$
declare
  v jsonb;
begin
  perform snd_test.login(p_who);
  v := public.prepare_quote_send(p_quote);
  perform snd_test.logout();
  return v;
end $$;

create function snd_test.no(p_quote uuid) returns text
language sql stable as $$ select quote_no from public.quotes where id = p_quote $$;

grant execute on all functions in schema snd_test to anon, authenticated, service_role;

create table snd_test.c (name text primary key, id uuid not null);
grant select on snd_test.c to anon, authenticated, service_role;
create function snd_test.c(p_name text) returns uuid
language sql stable as $$ select id from snd_test.c where name = p_name $$;
create function snd_test.q(p_name text) returns uuid
language sql stable as $$ select snd_test.latest(snd_test.c(p_name)) $$;
grant execute on function snd_test.c(text), snd_test.q(text) to anon, authenticated, service_role;

insert into snd_test.c values
  ('first',   snd_test.new_case('SQ', 'SND-01', 'sales', '7e000000-0000-0000-0000-000000000030')),
  ('second',  snd_test.new_case('SQ', 'SND-02', 'sales', '7e000000-0000-0000-0000-000000000030')),
  ('other',   snd_test.new_case('SR', 'SND-R1', 'r_sales', '7f000000-0000-0000-0000-000000000030')),
  ('seven',   snd_test.new_case('SQ', 'SND-03', 'sales', '7e000000-0000-0000-0000-000000000007')),
  ('nodays',  snd_test.new_case('SQ', 'SND-04', 'sales', '7e000000-0000-0000-0000-000000000000')),
  ('resend',  snd_test.new_case('SQ', 'SND-05', 'sales', '7e000000-0000-0000-0000-000000000030')),
  ('twice',   snd_test.new_case('SQ', 'SND-06', 'sales', '7e000000-0000-0000-0000-000000000030')),
  ('rejected', snd_test.new_case('SQ', 'SND-07', 'sales', '7e000000-0000-0000-0000-000000000030')),
  ('draftold', snd_test.new_case('SQ', 'SND-08', 'sales', '7e000000-0000-0000-0000-000000000030')),
  ('nextday', snd_test.new_case('SQ', 'SND-09', 'sales', '7e000000-0000-0000-0000-000000000030')),
  ('mgrown',  snd_test.new_case('SQ', 'SND-10', 'mgr', '7e000000-0000-0000-0000-000000000030')),
  ('gone',    snd_test.new_case('SQ', 'SND-14', 'gone', '7e000000-0000-0000-0000-000000000030')),
  ('rejonly', snd_test.new_case('SQ', 'SND-15', 'sales', '7e000000-0000-0000-0000-000000000030')),
  ('days0',   snd_test.new_case('SQ', 'SND-16', 'sales', '7e000000-0000-0000-0000-0000000000a1')),
  ('daysabc', snd_test.new_case('SQ', 'SND-17', 'sales', '7e000000-0000-0000-0000-0000000000a2')),
  ('days305', snd_test.new_case('SQ', 'SND-18', 'sales', '7e000000-0000-0000-0000-0000000000a3')),
  ('inserted', snd_test.new_case('SQ', 'SND-19', 'sales', '7e000000-0000-0000-0000-000000000030'));

select snd_test.base('2026-10-14');

-- ════════════════════════════════════════════════════════════════════
-- 1. 只有已核准的版本、只有負責業務能帶入（APV-01、PERM-02、PERM-03；AC-3 的資料庫部分）
-- ════════════════════════════════════════════════════════════════════
select throws_ok($$ select snd_test.prep('sales', snd_test.q('first')) $$, '55000', null,
  '草稿不能寄出（APV-01）');
update public.quotes set status = 'submitted' where id = snd_test.q('first');
select throws_ok($$ select snd_test.prep('sales', snd_test.q('first')) $$, '55000', null,
  '送核中不能寄出（APV-01）');
update public.quotes set status = 'approved' where id = snd_test.q('first');
select snd_test.logout();

select throws_ok($$ select snd_test.prep('sales2', snd_test.q('first')) $$, '42501', null,
  '同公司的其他業務不能寄（PERM-03）');
select throws_ok($$ select snd_test.prep('mgr', snd_test.q('first')) $$, '42501', null,
  '業務主管不是負責業務也不能寄（PERM-03）');
select throws_ok($$ select snd_test.prep('gm', snd_test.q('first')) $$, '42501', null,
  '總經理不能寄（PERM-03）');
select throws_ok($$ select snd_test.prep('r_sales', snd_test.q('first')) $$, '42501', null,
  '別家的人碰不到這一版（PERM-02）');
select snd_test.reject(snd_test.c('rejonly'));
select throws_ok($$ select snd_test.prep('sales', snd_test.q('rejonly')) $$, '55000', null,
  '被退回的版本不能寄出（APV-01）');
select snd_test.approve(snd_test.c('gone'));
update public.people set active = false where id = snd_test.pid('gone');
select throws_ok($$ select snd_test.prep('gone', snd_test.q('gone')) $$, '42501', null,
  '負責業務已停用：不能寄（PERM-03、CORE-07）');
select snd_test.logout();
set local role anon;
select throws_ok($$ select public.prepare_quote_send(snd_test.q('first')) $$, '42501', null,
  '沒登入不能呼叫');
reset role;
select is(snd_test.no(snd_test.q('first')), null, '被擋下的呼叫都沒有寫入單號');

-- ════════════════════════════════════════════════════════════════════
-- 2. 報價日＝基準日、有效期限＝報價日＋有效天數、單號 Q-代碼-YYMMDD-流水（QUOTE-03、QUOTE-05；AC-4、AC-8）
-- ════════════════════════════════════════════════════════════════════
select is(snd_test.prep('sales', snd_test.q('first')) - 'quote_id',
  '{"quote_no":"Q-SQ-261014-01","quote_date":"2026-10-14","valid_until":"2026-11-13","valid_days":30,"reused":false}'::jsonb,
  '第一份：Q-SQ-261014-01，有效期限 2026-10-14＋30 天＝2026-11-13（AC-8）');
select is((select (quote_no, quote_date, valid_until, status)::text from public.quotes where id = snd_test.q('first')),
  '(Q-SQ-261014-01,2026-10-14,2026-11-13,approved)', '三個欄位寫進這一版，狀態仍是已核准（寄信在 6-c）');

select is(snd_test.prep('sales', snd_test.q('first')) - 'quote_id',
  '{"quote_no":"Q-SQ-261014-01","quote_date":"2026-10-14","valid_until":"2026-11-13","valid_days":30,"reused":true}'::jsonb,
  '同一天重按：沿用同一個單號與日期（R-7）');

select snd_test.approve(snd_test.c('second'));
select is(snd_test.prep('sales', snd_test.q('second'))->>'quote_no', 'Q-SQ-261014-02',
  '同一家、同一天的另一個案子：流水號 02（AC-4）');

select snd_test.approve(snd_test.c('other'));
select is(snd_test.prep('r_sales', snd_test.q('other'))->>'quote_no', 'Q-SR-261014-01',
  '流水號各家分開算：乙公司同一天從 01 開始');

select snd_test.approve(snd_test.c('seven'));
select is(snd_test.prep('sales', snd_test.q('seven')) - 'quote_id' - 'quote_no',
  '{"quote_date":"2026-10-14","valid_until":"2026-10-21","valid_days":7,"reused":false}'::jsonb,
  '有效天數讀這一版試算用的產業設定：7 天 → 2026-10-21（AC-8、APV-08）');

select snd_test.approve(snd_test.c('nodays'));
select throws_ok($$ select snd_test.prep('sales', snd_test.q('nodays')) $$, '22023', null,
  '產業設定沒有 quote_valid_days：擋下，不自己補天數（CORE-01）');
select snd_test.logout();

select snd_test.approve(snd_test.c('days0'));
select snd_test.approve(snd_test.c('daysabc'));
select snd_test.approve(snd_test.c('days305'));
select throws_ok($$ select snd_test.prep('sales', snd_test.q('days0')) $$, '22023', null, '有效天數是 0：擋下');
select throws_ok($$ select snd_test.prep('sales', snd_test.q('daysabc')) $$, '22023', null, '有效天數不是數字：擋下');
select throws_ok($$ select snd_test.prep('sales', snd_test.q('days305')) $$, '22023', null, '有效天數有小數：擋下');
select snd_test.logout();

select snd_test.approve(snd_test.c('mgrown'));
select is(snd_test.prep('mgr', snd_test.q('mgrown'))->>'quote_no', 'Q-SQ-261014-04',
  '業務主管是負責業務時可以寄（PERM-03、CORE-02）；流水號接著 03 之後');

-- ════════════════════════════════════════════════════════════════════
-- 3. 改版加 -Rn：看「這一版以前曾經核准完成的版本數」（QUOTE-05、APV-08；Q-098-2；AC-4）
-- ════════════════════════════════════════════════════════════════════
-- 3-1. 第 1 版寄出 → 改價 → 核准 → 寄出：沿用原單號（日期碼是原單號的）加 -R1；再一次 -R2
select snd_test.base('2026-10-08');
select snd_test.approve(snd_test.c('resend'));
select is(snd_test.prep('sales', snd_test.q('resend'))->>'quote_no', 'Q-SQ-261008-01', '10/8 寄出第 1 版');
select snd_test.mark_sent(snd_test.q('resend'));
select snd_test.base('2026-10-14');
select snd_test.reprice(snd_test.c('resend'), 95000);
select is((select status from public.quotes where case_id = snd_test.c('resend') and version_no = 1), 'sent',
  '改價不會動到已寄出的版本');
select snd_test.approve(snd_test.c('resend'));
select is(snd_test.prep('sales', snd_test.q('resend')) - 'quote_id' - 'valid_days' - 'reused',
  '{"quote_no":"Q-SQ-261008-01-R1","quote_date":"2026-10-14","valid_until":"2026-11-13"}'::jsonb,
  '第 2 版：Q-SQ-261008-01-R1，報價日與有效期限用這次寄出的基準日（QUOTE-03、QUOTE-05）');
select snd_test.mark_sent(snd_test.q('resend'));
select snd_test.reprice(snd_test.c('resend'), 93000);
select snd_test.approve(snd_test.c('resend'));
select is(snd_test.prep('sales', snd_test.q('resend'))->>'quote_no', 'Q-SQ-261008-01-R2', '第 3 版：-R2');

-- 3-2. SOP 第 3 條檢查：第 1 版核准（沒寄）→ 改價 → 第 2 版核准 → 寄出 → 新的原單號加 -R1
select snd_test.approve(snd_test.c('twice'));
select snd_test.reprice(snd_test.c('twice'), 98000);
select is((select status from public.quotes where case_id = snd_test.c('twice') and version_no = 1), 'superseded',
  '核准後改價：第 1 版作廢');
select snd_test.approve(snd_test.c('twice'));
select is(snd_test.prep('sales', snd_test.q('twice'))->>'quote_no', 'Q-SQ-261014-05-R1',
  '核准 → 改價 → 核准 → 寄出：Q-SQ-261014-05-R1（流水號跳過已用的 01～04，-R 版不占流水號）');

-- 3-3. 退回、或沒核准就改價的版本不算次數
select snd_test.reject(snd_test.c('rejected'));
select snd_test.reprice(snd_test.c('rejected'), 97000);
select snd_test.approve(snd_test.c('rejected'));
select is(snd_test.prep('sales', snd_test.q('rejected'))->>'quote_no', 'Q-SQ-261014-06',
  '第 1 版被退回 → 改價 → 核准 → 寄出：不加 R');

select snd_test.reprice(snd_test.c('draftold'), 96000);
select snd_test.approve(snd_test.c('draftold'));
select is(snd_test.prep('sales', snd_test.q('draftold'))->>'quote_no', 'Q-SQ-261014-07',
  '草稿沒送核就改價：不加 R');

-- 3-4. 匯入的已寄出報價（STG-05）：算一次核准完成，原單號用匯入的；同一天的流水號也把匯入的算進去
insert into snd_test.c values ('imported', gen_random_uuid());
-- 真的匯入（e-2）不會填案件的設定版本；W06 改價時把用的設定版本記在這一版的摘要裡（APV-08、A-101）
insert into public.cases (id, client_code, case_no, customer_name, owner_person_id, stage, is_imported)
  values (snd_test.c('imported'), 'SQ', 'SND-11', '範例公司', snd_test.pid('sales'), '提案', true);
insert into public.quotes (client_code, case_id, version_no, status, quote_no, quote_date, sent_on, price_net, is_imported)
  values ('SQ', snd_test.c('imported'), 1, 'sent', 'Q-SQ-261001-01', '2026-10-01', '2026-10-01', 120000, true);
insert into public.quotes (client_code, case_id, version_no, price_net, tax, gross, margin, approval_level, status, summary)
  values ('SQ', snd_test.c('imported'), 2, 110000, 5500, 115500, 0.30, 'manager', 'draft',
          '{"floor_price":90000,"base":"imported","industry_config_id":"7f000000-0000-0000-0000-000000000030"}');
select snd_test.approve(snd_test.c('imported'));
select throws_ok($$ select snd_test.prep('sales', snd_test.q('imported')) $$, '22023', null,
  '摘要記的是別家的設定版本：不採用，擋下（PERM-02）');
select snd_test.logout();
select snd_test.reprice(snd_test.c('imported'), 110000);
update public.quotes set calc_result_id = null,
    summary = '{"floor_price":90000,"base":"imported","industry_config_id":"7e000000-0000-0000-0000-000000000030"}'
  where id = snd_test.q('imported');
select snd_test.approve(snd_test.c('imported'));
select is(snd_test.prep('sales', snd_test.q('imported')) - 'quote_id' - 'reused',
  '{"quote_no":"Q-SQ-261001-01-R2","quote_date":"2026-10-14","valid_until":"2026-11-13","valid_days":30}'::jsonb,
  '匯入案件改價後寄出：沿用匯入的單號；第 2 版也核准過所以 -R2；沒有試算時，有效天數讀這一版記下的產業設定');

select snd_test.base('2026-10-01');
insert into snd_test.c values ('oct1', snd_test.new_case('SQ', 'SND-12', 'sales', '7e000000-0000-0000-0000-000000000030'));
select snd_test.approve(snd_test.c('oct1'));
select is(snd_test.prep('sales', snd_test.q('oct1'))->>'quote_no', 'Q-SQ-261001-02',
  '同一天已有匯入的 01：新的從 02 開始');

-- 3-5. 直接新增成「已核准」的版本（只會有一筆 create 紀錄）也算核准過
select snd_test.base('2026-10-14');
update public.quotes set status = 'superseded' where case_id = snd_test.c('inserted');
insert into public.quotes (client_code, case_id, version_no, calc_result_id, price_net, tax, gross, margin, approval_level, status, summary)
  select 'SQ', case_id, 2, calc_result_id, 100000, 5000, 105000, 0.30, 'manager', 'approved', '{"floor_price":90000}'
  from public.quotes where case_id = snd_test.c('inserted') and version_no = 1;
select snd_test.reprice(snd_test.c('inserted'), 99000);
select snd_test.approve(snd_test.c('inserted'));
select is(snd_test.prep('sales', snd_test.q('inserted'))->>'quote_no', 'Q-SQ-261014-08-R1',
  '前一版是直接新增成已核准的：照樣算一次，加 -R1');

-- ════════════════════════════════════════════════════════════════════
-- 4. 換了一天才重按：三個欄位重新產生；已寄出、已作廢的不能再帶入（R-7）
-- ════════════════════════════════════════════════════════════════════
select snd_test.base('2026-10-14');
select snd_test.approve(snd_test.c('nextday'));
select is(snd_test.prep('sales', snd_test.q('nextday'))->>'quote_no', 'Q-SQ-261014-09', '10/14 帶入，但沒寄出');
select snd_test.base('2026-10-15');
select is(snd_test.prep('sales', snd_test.q('nextday')) - 'quote_id' - 'valid_days',
  '{"quote_no":"Q-SQ-261015-01","quote_date":"2026-10-15","valid_until":"2026-11-14","reused":false}'::jsonb,
  '隔天才按：單號、報價日、有效期限都用新的基準日重新產生');
select snd_test.base('2026-10-14');

select snd_test.mark_sent(snd_test.q('resend'));
select throws_ok($$ select snd_test.prep('sales', snd_test.q('resend')) $$, '55000', null,
  '已寄出的版本不能再帶入');
select snd_test.logout();
select throws_ok($$ select snd_test.prep('sales', (select id from public.quotes where case_id = snd_test.c('twice') and version_no = 1)) $$,
  '40001', null, '已被新版本取代的不能帶入');
select snd_test.logout();

-- ════════════════════════════════════════════════════════════════════
-- 5. 單號在同一家公司內不重複（QUOTE-05）
-- ════════════════════════════════════════════════════════════════════
select throws_ok($$ update public.quotes set quote_no = 'Q-SQ-261014-02' where id = snd_test.q('first') $$,
  '23505', null, '同一家公司不能有兩個相同的單號');
select lives_ok($$ insert into public.quotes (client_code, case_id, version_no, status, price_net)
  values ('SR', snd_test.c('other'), 9, 'draft', 1) $$, '沒有單號的版本不受限制');

-- ════════════════════════════════════════════════════════════════════
-- 6. 核准鎖定（APV-08，設計 P-2）：核准後金額與內容不能改，資料庫直接擋，管理金鑰也一樣
-- ════════════════════════════════════════════════════════════════════
select throws_ok($$ update public.quotes set price_net = 1 where id = snd_test.q('first') $$, '55000', null,
  '已核准：金額不能改（APV-08）');
select throws_ok($$ update public.quotes set calc_result_id = null where id = snd_test.q('first') $$, '55000', null,
  '已核准：不能換試算結果（項目與範圍跟著試算結果走）');
select throws_ok($$ update public.quotes set approval_level = 'manager_gm' where id = snd_test.q('first') $$, '55000', null,
  '已核准：核准層級不能改');
select throws_ok($$ update public.quotes set summary = '{}' where id = snd_test.q('first') $$, '55000', null,
  '已核准：試算摘要不能改');
select throws_ok($$ update public.quotes set gross = 1 where case_id = snd_test.c('resend') and version_no = 1 $$, '55000', null,
  '已寄出：金額不能改');
select throws_ok($$ update public.quotes set tax = 1 where case_id = snd_test.c('twice') and version_no = 1 $$, '55000', null,
  '核准後被作廢的舊版：金額也不能改');
set local role service_role;
select throws_ok($$ update public.quotes set price_net = 1 where id = snd_test.q('first') $$, '55000', null,
  '管理金鑰也改不了已核准的金額');
reset role;
select throws_ok($$ update public.quotes set price_net = 99999 where case_id = snd_test.c('draftold') and version_no = 1 $$,
  '55000', null, '作廢的版本是歷史紀錄：沒核准過的也不能改金額');
insert into snd_test.c values ('draft', snd_test.new_case('SQ', 'SND-13', 'sales', '7e000000-0000-0000-0000-000000000030'));
select lives_ok($$ update public.quotes set price_net = 100001 where id = snd_test.q('draft') $$,
  '草稿還沒核准，不鎖');
select lives_ok($$ update public.quotes set status = 'superseded' where id = snd_test.q('mgrown') $$,
  '已核准的版本仍可以被作廢（改價開新版本）');

-- 先改狀態再改金額也不行：鎖住的版本只能「已核准 → 作廢」或「已核准 → 已寄出」（APV-08、SYS-INV-003）
set local role service_role;
select throws_ok($$ update public.quotes set status = 'draft' where id = snd_test.q('first') $$, '55000', null,
  '已核准不能改回草稿（否則就能繞過鎖定改金額）');
select throws_ok($$ update public.quotes set status = 'approved' where id = snd_test.q('mgrown') $$, '55000', null,
  '作廢的版本不能復活成已核准（沒有核准紀錄就變已核准）');
select throws_ok($$ update public.quotes set status = 'approved' where case_id = snd_test.c('resend') and version_no = 1 $$,
  '55000', null, '已寄出不能改回已核准（否則就能改單號）');
reset role;

-- 已寄出：單號、報價日、有效期限不能再改（R-7）；原本空的可以補一次（既有案件匯入後補有效期限，e-2f）
select throws_ok($$ update public.quotes set quote_no = 'Q-SQ-261008-09' where case_id = snd_test.c('resend') and version_no = 1 $$,
  '55000', null, '已寄出：單號不能改');
select throws_ok($$ update public.quotes set quote_date = '2026-10-09' where case_id = snd_test.c('resend') and version_no = 1 $$,
  '55000', null, '已寄出：報價日不能改');
select throws_ok($$ update public.quotes set valid_until = '2026-12-31' where case_id = snd_test.c('resend') and version_no = 1 $$,
  '55000', null, '已寄出：有效期限不能改');
select lives_ok($$ update public.quotes set valid_until = '2026-10-31' where case_id = snd_test.c('imported') and version_no = 1 $$,
  '匯入的已寄出報價沒有有效期限：可以補上');
select throws_ok($$ update public.quotes set valid_until = '2026-11-30' where case_id = snd_test.c('imported') and version_no = 1 $$,
  '55000', null, '補上之後就不能再改');

select * from finish();
rollback;
