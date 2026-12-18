-- 歸戶、開新案、業務指定歸戶的資料庫測試（步驟 2 里程碑 2-b；設計 AC-9、AC-11、AC-13、INV-1～INV-4、INV-6）
-- 規則：INT-02～INT-06、STG-01、STG-03、FUP-02、SEC-03、PERM-02、PERM-03、NFR-01、DEMO-02。跑法：supabase test db
-- 自己準備虛構公司 XM、XN，整個檔案在一個交易裡，最後 rollback。
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.clients (code, name, industry, config_file, domain) values
  ('XM', '測試甲公司', '示範', '示範設定.xlsx', 'xm.example.test'), ('XN', '測試乙公司', '示範', '示範設定', 'xn.example.test'),
  ('XO', '測試丙公司', '示範', '示範設定', 'xo.example.test'); -- 還沒匯入既有案件
insert into public.people (id, client_code, name, system_role, email) values
  ('0a000000-0000-4000-8000-0000000000a1', 'XM', '業務甲', 'sales', 'xm-s1@example.test'),
  ('0a000000-0000-4000-8000-0000000000a2', 'XM', '主管甲', 'manager', 'xm-m1@example.test'),
  ('0a000000-0000-4000-8000-0000000000a3', 'XM', '總經理甲', 'gm', 'xm-g1@example.test'),
  ('0a000000-0000-4000-8000-0000000000b1', 'XN', '業務丙', 'sales', 'xn-s1@example.test');
insert into public.people (client_code, name, system_role, email, active) values ('XM', '離職甲', 'sales', 'xm-left@example.test', false);
insert into public.industry_configs (id, client_code, config_name, version_no, status, content) values
  ('1c000000-0000-4000-8000-0000000000a1', 'XM', '示範設定', 1, 'superseded', '{}'), ('1c000000-0000-4000-8000-0000000000a2', 'XM', '示範設定', 2, 'active', '{}');
insert into public.company_aliases (client_code, canonical_name, alias) values ('XM', '範例食品股份有限公司', '範例食品');
insert into public.material_batches (id, client_code) values
  ('4a000000-0000-4000-8000-0000000000a1', 'XM'), ('4a000000-0000-4000-8000-0000000000b1', 'XN');
-- 既有案件：編號已經用到 003；別的月份、別家的編號不影響流水
insert into public.cases (id, client_code, case_no, customer_name, contact_name, contact_email, status, note, is_imported, last_updated_on) values
  ('ca000000-0000-4000-8000-0000000000a1', 'XM', 'XM-2610-003', '既有公司', '潘測試', 'pan@old.example.test', '待補資料', '缺預算', true, '2026-10-06'),
  ('ca000000-0000-4000-8000-0000000000a2', 'XM', 'XM-2609-008', '九月公司', '林測試', null, '進行中', null, true, null),
  ('ca000000-0000-4000-8000-0000000000a3', 'XM', 'XM-2609-009', '結案公司', '何測試', null, '已成交', null, true, null),
  ('ca000000-0000-4000-8000-0000000000b1', 'XN', 'XN-2610-001', '別家客戶', '王測試', null, '進行中', null, true, null);
insert into public.followups (client_code, case_id, status, sent_on, is_imported) values ('XM', 'ca000000-0000-4000-8000-0000000000a1', 'sent', '2026-10-06', true);

create function pg_temp.login(p_email text, p_role text default 'authenticated') returns void language sql as $$
  select set_config('role', p_role, true), set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'email', p_email, 'role', p_role)::text, true)
$$;
create function pg_temp.mid(p_n int) returns uuid language sql immutable as $$ select ('3a000000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.add(p_n int, p_status text default 'identified', p_assign text default null, p_client text default 'XM', p_skip text default null) returns void language sql as $$
  insert into public.materials (id, client_code, batch_id, kind, file_name, sha256, status, assign_status, skip_reason, material_date, identity, content)
  values (pg_temp.mid(p_n), p_client, case p_client when 'XM' then '4a000000-0000-4000-8000-0000000000a1' else '4a000000-0000-4000-8000-0000000000b1' end::uuid,
    'note', '素材' || p_n, 'sha-' || p_n, p_status, p_assign, p_skip, '2026-10-07', '{"companies":["範例食品"],"contact":"陳小姐","email":"chen@food.example.test"}', '{"text":"原文"}')
$$;
create function pg_temp.seen(p_client text) returns int language sql security definer as $$ select count(*)::int from public.cases where client_code = p_client $$;
create function pg_temp.done(p_n int, p_case text) returns jsonb language sql as $$
  select jsonb_build_object('id', pg_temp.mid(p_n), 'status', 'done', 'assign_status', 'auto', 'case_id', p_case, 'assign_reason', null, 'skip_reason', null, 'duplicate_of', null)
$$;
create function pg_temp.plan(p_materials jsonb, p_cases jsonb default '[]', p_emails jsonb default '[]', p_notes jsonb default '[]') returns jsonb language sql as $$
  select jsonb_build_object('materials', p_materials, 'cases', p_cases, 'emails', p_emails, 'notes', p_notes)
$$;
create function pg_temp.new_case(p_id text, p_name text, p_date text, p_note text default null) returns jsonb language sql as $$
  select jsonb_build_object('id', p_id, 'customer_name', p_name, 'contact_name', '陳測試', 'contact_email', 'chen@food.example.test', 'first_date', p_date, 'note', p_note)
$$;

-- ── 後端寫入歸戶結果 save_intake_matches ──
select pg_temp.add(n) from generate_series(1, 12) n;
select pg_temp.add(20, 'skipped', null, 'XM', 'auto_reply');
select pg_temp.add(30, 'identified', null, 'XN');
select pg_temp.add(90, 'failed'); -- 讀不進來的素材（INT-08）
set local role service_role;

-- 案件數對不上（讀完之後有人開了新案）：什麼都不寫
select is(public.save_intake_matches('XM', 2, pg_temp.plan(jsonb_build_array(pg_temp.done(1, 'cb000000-0000-4000-8000-000000000001')), jsonb_build_array(pg_temp.new_case('cb000000-0000-4000-8000-000000000001', '新公司一', '2026-10-05')))), false, '案件數變了就不寫，請後端重讀（INV-6）');
select is((select count(*) from public.cases where client_code = 'XM'), 3::bigint, '沒有多出案件');

select is(public.save_intake_matches('XM', 3, pg_temp.plan(
  jsonb_build_array(pg_temp.done(1, 'cb000000-0000-4000-8000-000000000001'), pg_temp.done(2, 'cb000000-0000-4000-8000-000000000002'), pg_temp.done(3, 'cb000000-0000-4000-8000-000000000003'),
    jsonb_build_object('id', pg_temp.mid(4), 'status', 'skipped', 'skip_reason', 'duplicate', 'duplicate_of', pg_temp.mid(1)),
    jsonb_build_object('id', pg_temp.mid(5), 'status', 'identified', 'assign_status', 'pending', 'assign_reason', '{"code":"no_company"}'::jsonb)),
  jsonb_build_array(pg_temp.new_case('cb000000-0000-4000-8000-000000000001', '新公司一', '2026-10-05', '客戶名稱待確認'), pg_temp.new_case('cb000000-0000-4000-8000-000000000002', '新公司二', '2026-10-06'), pg_temp.new_case('cb000000-0000-4000-8000-000000000003', '新公司三', '2026-11-01')))),
  true, '歸戶與開新案一次寫完');
select is((select array_agg(case_no order by case_no) from public.cases where id::text like 'cb%'), array['XM-2610-004', 'XM-2610-005', 'XM-2611-001'], '編號接在同月最大號之後（R-9）');
select results_eq($$ select stage, status, owner_person_id is null, is_imported, industry_config_id, created_on, note from public.cases where id = 'cb000000-0000-4000-8000-000000000001' $$,
  $$ values ('可行性評估', '進行中', true, false, '1c000000-0000-4000-8000-0000000000a2'::uuid, (select base_date from public.system_settings), '客戶名稱待確認') $$,
  '新案：可行性評估、進行中、待指派、建立日是基準日、記下生效中的設定版本（INT-05、STG-01、FUP-02、NFR-01）');
select is((select count(*) from public.audit_logs where action = 'create' and case_id::text like 'cb%'), 3::bigint, '每件新案都有一筆建立紀錄（STG-03）');
select results_eq($$ select status, skip_reason, duplicate_of from public.materials where id = pg_temp.mid(4) $$, $$ values ('skipped', 'duplicate', pg_temp.mid(1)) $$, '重複的註明和哪一份相同（INT-02）');
select results_eq($$ select status, assign_status, assign_reason ->> 'code' from public.materials where id = pg_temp.mid(5) $$, $$ values ('identified', 'pending', 'no_company') $$, '待指定的記下原因（INT-04）');

-- 已經定案的素材不會被改
select is(public.save_intake_matches('XM', pg_temp.seen('XM'), pg_temp.plan(jsonb_build_array(pg_temp.done(1, 'cb000000-0000-4000-8000-000000000002'), pg_temp.done(6, 'cb000000-0000-4000-8000-000000000002')))), false, '其中一份已經定案，整批不寫');
-- INT-08：讀不進來的素材不建案、不參與歸戶
select is(public.save_intake_matches('XM', pg_temp.seen('XM'), pg_temp.plan(jsonb_build_array(pg_temp.done(90, 'cb000000-0000-4000-8000-0000000000d1')), jsonb_build_array(pg_temp.new_case('cb000000-0000-4000-8000-0000000000d1', '讀不進來', '2026-10-05')))), false, 'INT-08：讀取失敗的素材不歸戶，整批不寫');
select is((select count(*)::int from public.cases where id = 'cb000000-0000-4000-8000-0000000000d1'), 0, 'INT-08：也沒有因為它開新案');
select is((select status from public.materials where id = pg_temp.mid(6)), 'identified', '同一批的其他份也沒寫');

-- 寫到一半失敗：全部不寫
select throws_ok($$ select public.save_intake_matches('XM', pg_temp.seen('XM'), pg_temp.plan(jsonb_build_array(pg_temp.done(6, 'ca000000-0000-4000-8000-0000000000b1')), jsonb_build_array(pg_temp.new_case('cb000000-0000-4000-8000-000000000009', '不該留下', '2026-10-05')))) $$, '23503', null, '不能歸到別家的案件（PERM-02）');
select is((select count(*) from public.cases where customer_name = '不該留下'), 0::bigint, '失敗時新案也沒有留下');
select is(public.save_intake_matches('XM', pg_temp.seen('XM'), pg_temp.plan(jsonb_build_array(pg_temp.done(30, 'cb000000-0000-4000-8000-000000000002')))), false, '別家的素材動不到（PERM-02）');

-- 比對之後案件剛好結案：不寫，請後端重讀（INT-09）
select is(public.save_intake_matches('XM', pg_temp.seen('XM'), pg_temp.plan(jsonb_build_array(pg_temp.done(6, 'ca000000-0000-4000-8000-0000000000a3')))), false, '不會歸到已結案的案件');

-- 還沒匯入既有案件：不開新案，才不會搶走追蹤表的編號（INT-05、STG-05）
select throws_ok($$ select public.save_intake_matches('XO', 0, pg_temp.plan('[]', jsonb_build_array(pg_temp.new_case('cb000000-0000-4000-8000-0000000000c1', '新公司', '2026-10-05')))) $$, '55000', null, '還沒匯入既有案件，不能開新案');
reset role;
update public.clients set has_legacy_cases = false where code = 'XO';
set local role service_role;
select is(public.save_intake_matches('XO', 0, pg_temp.plan('[]', jsonb_build_array(pg_temp.new_case('cb000000-0000-4000-8000-0000000000c1', '新公司', '2026-10-05')))), true, '設定成沒有既有案件的公司，可以直接開');
select is((select case_no from public.cases where client_code = 'XO'), 'XO-2610-001', '從 001 開始');
select throws_ok($$ select public.save_intake_matches('XO', 1, pg_temp.plan('[]', jsonb_build_array(pg_temp.new_case('cb000000-0000-4000-8000-0000000000c2', '沒有日期', null)))) $$, '22023', null, '沒有日期就說清楚，不是資料庫的原始錯誤');

-- 補信箱：只在空白時（SEC-03）
select is(public.save_intake_matches('XM', pg_temp.seen('XM'), pg_temp.plan('[]', '[]', '[{"case_id":"ca000000-0000-4000-8000-0000000000a2","email":"lin@new.example.test"},{"case_id":"ca000000-0000-4000-8000-0000000000a1","email":"hacker@bad.example.test"}]')), true, '寫入信箱');
select is((select array_agg(contact_email order by case_no) from public.cases where id::text like 'ca%a1' or id::text like 'ca%a2'), array['lin@new.example.test', 'pan@old.example.test'], '空白的補上，已經有的不覆蓋');

-- 自動回覆：只加備註（INT-03、AC-11）
select is(public.save_intake_matches('XM', pg_temp.seen('XM'), pg_temp.plan('[]', '[]', '[]', jsonb_build_array(jsonb_build_object('material_id', pg_temp.mid(20), 'case_id', 'ca000000-0000-4000-8000-0000000000a1', 'text', '【自動回覆 10/7】休假')))), true, '自動回覆記到案件');
select results_eq($$ select note, status, stage, last_updated_on from public.cases where id = 'ca000000-0000-4000-8000-0000000000a1' $$, $$ values (E'缺預算\n\n【自動回覆 10/7】休假', '待補資料', '可行性評估', '2026-10-06'::date) $$, '備註多一段，原本的備註、狀態、階段、更新日都不變');
select results_eq($$ select status, replied_on from public.followups where case_id = 'ca000000-0000-4000-8000-0000000000a1' $$, $$ values ('sent', null::date) $$, '追問不算已回覆，逾期照算（INT-03）');
select is(public.save_intake_matches('XM', pg_temp.seen('XM'), pg_temp.plan('[]', '[]', '[]', jsonb_build_array(jsonb_build_object('material_id', pg_temp.mid(20), 'case_id', 'ca000000-0000-4000-8000-0000000000a1', 'text', '【自動回覆 10/7】休假')))), false, '同一份不會記第二次');
select is((select note from public.cases where id = 'ca000000-0000-4000-8000-0000000000a1'), E'缺預算\n\n【自動回覆 10/7】休假', '備註沒有重複');

-- ── 業務指定歸戶 resolve_material（INT-04、FLOW-01） ──
reset role;
update public.materials set assign_status = 'pending' where id in (select pg_temp.mid(n) from generate_series(6, 12) n) or id = pg_temp.mid(30);
select pg_temp.add(40);

select pg_temp.login('xm-g1@example.test');
select throws_ok($$ select public.resolve_material(pg_temp.mid(6), 'case', 'ca000000-0000-4000-8000-0000000000a1') $$, '42501', null, '總經理不能指定歸戶（PERM-01）');
select pg_temp.login('xn-s1@example.test');
select throws_ok($$ select public.resolve_material(pg_temp.mid(6), 'case', 'ca000000-0000-4000-8000-0000000000b1') $$, '42501', '找不到這份素材', '別家的人動不到，訊息也不透露（PERM-02）');
select pg_temp.login('nobody@example.test');
select throws_ok($$ select public.resolve_material(pg_temp.mid(6), 'not_ours') $$, '42501', null, '不在名單的人不行');
select pg_temp.login('xm-left@example.test');
select throws_ok($$ select public.resolve_material(pg_temp.mid(6), 'not_ours') $$, '42501', null, '停用的人不行');
select pg_temp.login('', 'anon');
select throws_ok($$ select public.resolve_material(pg_temp.mid(6), 'not_ours') $$, '42501', null, '沒登入的人不行');

select pg_temp.login('xm-s1@example.test');
select throws_ok($$ select public.resolve_material(pg_temp.mid(30), 'not_ours') $$, '42501', '找不到這份素材', '看不到別家的素材');
select throws_ok($$ select public.resolve_material(pg_temp.mid(6), 'case', 'ca000000-0000-4000-8000-0000000000b1') $$, '22023', null, '不能歸到別家的案件');
select throws_ok($$ select public.resolve_material(pg_temp.mid(6), 'case', 'ca000000-0000-4000-8000-0000000000a3') $$, '22023', null, '已結案的不能再歸進去（INT-09）');
select throws_ok($$ select public.resolve_material(pg_temp.mid(6), 'new', null, '  ', '陳測試') $$, '22023', null, '開新案要填公司');
select throws_ok($$ select public.resolve_material(pg_temp.mid(6), 'new', null, '公司', '') $$, '22023', null, '開新案要填窗口');
select throws_ok($$ select public.resolve_material(pg_temp.mid(6), 'new', null, repeat('長', 101), '陳測試') $$, '22023', null, '公司名太長不收（會放進信件主旨）');
select throws_ok($$ select public.resolve_material(pg_temp.mid(6), 'new', null, '公司', E'陳測試\nBcc: x') $$, '22023', null, '不能夾帶換行');
select throws_ok($$ select public.resolve_material(pg_temp.mid(6), '亂選') $$, '22023', null, '只有三種選擇');
select throws_ok($$ select public.resolve_material(pg_temp.mid(1), 'not_ours') $$, '22023', null, '已經自動歸戶的不能在這裡改');
select throws_ok($$ select public.resolve_material(pg_temp.mid(40), 'not_ours') $$, '22023', null, '還沒比對過的不能指定');
select throws_ok($$ select public.resolve_material(pg_temp.mid(90), 'new', null, '公司', '陳測試') $$, '22023', null, 'INT-08：讀取失敗的素材不能指定歸戶或開新案');

select is(public.resolve_material(pg_temp.mid(6), 'case', 'ca000000-0000-4000-8000-0000000000a1') ->> 'case_no', 'XM-2610-003', '歸到現有案件');
select is(public.resolve_material(pg_temp.mid(7), 'new', null, ' 範例食品 ', ' 陳測試 ') ->> 'case_no', 'XM-2610-006', '開新案，編號接著排');
select is(public.resolve_material(pg_temp.mid(8), 'not_ours') ->> 'case_no', null, '不是本公司的素材');
select throws_ok($$ select public.resolve_material(pg_temp.mid(6), 'not_ours') $$, '22023', null, '處理過的不能再改一次');
select pg_temp.login('xm-m1@example.test');
select lives_ok($$ select public.resolve_material(pg_temp.mid(9), 'case', 'ca000000-0000-4000-8000-0000000000a2') $$, '業務主管也可以指定');

reset role;
select results_eq($$ select customer_name, contact_name, contact_email, owner_person_id is null from public.cases where case_no = 'XM-2610-006' $$, $$ values ('範例食品股份有限公司', '陳測試', 'chen@food.example.test', true) $$, '名稱用別名表的正式名稱；信箱來自素材；待指派');
select results_eq($$ select status, assign_status, assigned_by_person_id, assigned_at is not null from public.materials where id = pg_temp.mid(6) $$, $$ values ('done', 'assigned', '0a000000-0000-4000-8000-0000000000a1'::uuid, true) $$, '記下誰、什麼時候');
select results_eq($$ select status, skip_reason from public.materials where id = pg_temp.mid(8) $$, $$ values ('skipped', 'not_ours') $$, '不是本公司的進已略過');
select results_eq($$ select entity_id, acting_person_id, login_email, detail ->> 'choice' from public.audit_logs where action = 'assign_material' and client_code = 'XM' order by id limit 3 $$,
  $$ values (pg_temp.mid(6), '0a000000-0000-4000-8000-0000000000a1'::uuid, 'xm-s1@example.test', 'case'), (pg_temp.mid(7), '0a000000-0000-4000-8000-0000000000a1'::uuid, 'xm-s1@example.test', 'new'), (pg_temp.mid(8), '0a000000-0000-4000-8000-0000000000a1'::uuid, 'xm-s1@example.test', 'not_ours') $$,
  '每次指定都留紀錄：登入帳號、身分、選了什麼（STG-03、DEMO-02）');
select is((select contact_email from public.cases where id = 'ca000000-0000-4000-8000-0000000000a1'), 'pan@old.example.test', '指定歸戶不會改掉案件的窗口信箱（SEC-03）');
-- 指定到現有案件時補信箱（R-8、FUP-02）：案件空白，而且是同一個人（姓名相同，或其中一邊只寫了姓和稱呼）才補。素材的窗口是「陳小姐」
insert into public.cases (id, client_code, case_no, customer_name, contact_name, contact_email) values
  ('ca000000-0000-4000-8000-0000000000a4', 'XM', 'XM-2608-001', '同姓公司', '陳測試', null),
  ('ca000000-0000-4000-8000-0000000000a5', 'XM', 'XM-2608-002', '別姓公司', '林測試', null),
  ('ca000000-0000-4000-8000-0000000000a6', 'XM', 'XM-2608-003', '已有信箱', '陳測試', 'old@same.example.test'),
  ('ca000000-0000-4000-8000-0000000000a7', 'XM', 'XM-2608-004', '同姓不同人', '陳大文', null);
select pg_temp.add(n) from generate_series(50, 53) n;
update public.materials set assign_status = 'pending' where id in (select pg_temp.mid(n) from generate_series(50, 53) n);
update public.materials set identity = identity || '{"contact":"陳小美"}' where id = pg_temp.mid(53);
select pg_temp.login('xm-s1@example.test');
select lives_ok($$ select public.resolve_material(pg_temp.mid(50 + n), 'case', ('ca000000-0000-4000-8000-0000000000a' || (4 + n))::uuid) from generate_series(0, 3) n $$, '指定四份');
reset role;
select is((select array_agg(contact_email order by case_no) from public.cases where case_no like 'XM-2608-%'), array['chen@food.example.test', null, 'old@same.example.test', null],
  '同一個人才補；別姓不補；已經有的不覆蓋；同姓但名字不同不補（SEC-03）');
set local role service_role;
select is(public.save_intake_matches('XM', pg_temp.seen('XM'), pg_temp.plan(jsonb_build_array(pg_temp.done(6, 'cb000000-0000-4000-8000-000000000001')))), false, '業務處理過的，重新比對不會改掉（AC-13）');

-- ── 權限 ──
select pg_temp.login('xm-s1@example.test');
select throws_ok($$ select public.save_intake_matches('XM', 7, '{}') $$, '42501', null, '登入者不能直接寫入歸戶結果');
select throws_ok($$ select app.open_case('XM', gen_random_uuid(), 'x', 'x', null, '2026-10-01', null) $$, '42501', null, '登入者不能直接開案');
select throws_ok($$ insert into public.cases (client_code, case_no, customer_name) values ('XM', 'XM-9999-001', 'x') $$, '42501', null, '登入者不能直接新增案件');

select pg_temp.login('', 'anon');
select throws_ok($$ select public.save_intake_matches('XM', 7, '{}') $$, '42501', null, '沒登入不能寫入歸戶結果');
select throws_ok($$ select app.open_case('XM', gen_random_uuid(), 'x', 'x', null, '2026-10-01', null) $$, '42501', null, '沒登入不能開案');

select * from finish();
rollback;
