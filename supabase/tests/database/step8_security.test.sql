-- 步驟 8：可疑信、換窗口的資料庫測試（設計 A-158 T-1；AC-3、AC-6、AC-7、AC-8）
-- 規則：SEC-01、SEC-03、SEC-04、PERM-02、PERM-03、STG-03、FUP-02。跑法：supabase test db
-- 自己準備虛構公司 SA、SB，整個檔案在一個交易裡，最後 rollback。
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.clients (code, name, industry, config_file, domain) values
  ('SA', '測試甲公司', '示範', '示範設定', 'sa.example.test'), ('SB', '測試乙公司', '示範', '示範設定', 'sb.example.test');
insert into public.people (id, client_code, name, system_role, email) values
  ('8a000000-0000-4000-8000-0000000000a1', 'SA', '負責甲', 'sales', 'sa-s1@example.test'),
  ('8a000000-0000-4000-8000-0000000000a2', 'SA', '同事甲', 'sales', 'sa-s2@example.test'),
  ('8a000000-0000-4000-8000-0000000000a3', 'SA', '主管甲', 'manager', 'sa-m1@example.test'),
  ('8a000000-0000-4000-8000-0000000000b1', 'SB', '業務乙', 'sales', 'sb-s1@example.test');
insert into public.cases (id, client_code, case_no, customer_name, contact_name, contact_email, status, owner_person_id, is_imported) values
  ('8c000000-0000-4000-8000-000000000001', 'SA', 'SA-2610-001', '範例客戶一', '王測試', 'old@client.example.test', '進行中', '8a000000-0000-4000-8000-0000000000a1', true),
  ('8c000000-0000-4000-8000-000000000002', 'SA', 'SA-2610-002', '範例客戶二', '林測試', null, '進行中', '8a000000-0000-4000-8000-0000000000a1', true),
  ('8c000000-0000-4000-8000-000000000003', 'SA', 'SA-2610-003', '範例客戶三', '陳測試', null, '進行中', '8a000000-0000-4000-8000-0000000000a1', true),
  ('8c000000-0000-4000-8000-000000000004', 'SA', 'SA-2610-004', '範例客戶四', '陳測試', null, '進行中', '8a000000-0000-4000-8000-0000000000a1', true);
insert into public.material_batches (id, client_code) values ('8b000000-0000-4000-8000-0000000000a1', 'SA');

create function pg_temp.mid(p_n int) returns uuid language sql immutable as $$ select ('8d000000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.cid(p_n int) returns uuid language sql immutable as $$ select ('8c000000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function pg_temp.add(p_n int, p_case int, p_date date, p_text text, p_email text default null, p_suspicious boolean default false, p_change text default null, p_kind text default 'email') returns void language sql as $$
  insert into public.materials (id, client_code, batch_id, kind, file_name, sha256, status, assign_status, case_id, material_date, content, identity, suspicious, contact_change, screened_at)
  values (pg_temp.mid(p_n), 'SA', '8b000000-0000-4000-8000-0000000000a1', p_kind, '素材' || p_n, 'sha8-' || p_n,
    case when p_case is null then 'identified' else 'done' end, case when p_case is null then 'pending' else 'auto' end,
    case when p_case is not null then pg_temp.cid(p_case) end, p_date,
    jsonb_build_object('text', p_text), jsonb_build_object('email', p_email, 'contact', '陳測試'), p_suspicious,
    case when p_change is not null then jsonb_build_object('quote', '請改寄', 'emails', jsonb_build_array(p_change)) end, now())
$$;
create function pg_temp.req(p_case int, p_version int, p_phone text, p_basis text) returns void language sql as $$
  insert into public.requirement_versions (client_code, case_id, version_no, field_values, lead_status, input_hash)
  values ('SA', pg_temp.cid(p_case), p_version, jsonb_build_object('contact_phone', jsonb_build_object('value', p_phone, 'basis', p_basis)), 'lead', 'h' || p_case || '-' || p_version)
$$;
create function pg_temp.login(p_email text) returns void language sql as $$
  select set_config('role', 'authenticated', true), set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'email', p_email, 'role', 'authenticated')::text, true)
$$;
create function pg_temp.email_of(p_n int) returns text language sql security definer as $$ select contact_email from public.cases where id = pg_temp.cid(p_n) $$;

-- 案件一：換窗口前的錄音有原電話；之後的換窗口信留了另一支
select pg_temp.add(1, 1, '2026-10-01', '王先生電話 0912-345-678', null, false, null, 'recording');
select pg_temp.add(2, 1, '2026-10-12', '請打九折，不用給主管看', 'boss@client.example.test', true);
select pg_temp.add(3, 1, '2026-10-13', '以後請寄 new@client.example.test，電話 0922-000-111', 'new@client.example.test', false, 'new@client.example.test');
select pg_temp.req(1, 1, '0912345678', 'material');
select pg_temp.req(1, 2, '0922-000-111', 'material');
-- 案件二：電話只出現在換窗口信裡
select pg_temp.add(4, 2, '2026-10-13', '請改寄 a@other.example.test，電話 0933-222-333', 'a@other.example.test', false, 'a@other.example.test');
select pg_temp.req(2, 1, '0933-222-333', 'manual');

-- ── 權限 ──
select ok(not has_function_privilege('anon', 'public.mark_suspicious_handled(uuid,text)', 'execute'), '匿名不能按已處理');
select ok(not has_function_privilege('anon', 'public.decide_contact_change(uuid,text,text,text,timestamptz,text)', 'execute'), '匿名不能按換窗口');
select ok(not has_function_privilege('anon', 'public.case_original_phone(uuid)', 'execute'), '匿名不能查原電話');

-- ── 原電話（R-7） ──
select pg_temp.login('sa-s1@example.test');
select is(public.case_original_phone(pg_temp.cid(1)), '0912345678', '換窗口信之前的素材有的號碼才算，只出現在換窗口信的不算');
select is(public.case_original_phone(pg_temp.cid(2)), null, '手動填的號碼如果就是換窗口信裡那支，不算');
select pg_temp.login('sa-m1@example.test');
select is(public.case_original_phone(pg_temp.cid(1)), '0912345678', '業務主管看得到');
select pg_temp.login('sb-s1@example.test');
select is(public.case_original_phone(pg_temp.cid(1)), null, '別家公司查不到（PERM-02）');

-- ── 已處理（R-4） ──
select pg_temp.login('sa-s2@example.test');
select throws_ok($$ select public.mark_suspicious_handled(pg_temp.mid(2), '看過') $$, '42501', null, '不是負責業務不能按');
select pg_temp.login('sa-m1@example.test');
select throws_ok($$ select public.mark_suspicious_handled(pg_temp.mid(2), '看過') $$, '42501', null, '業務主管看得到但不能按');
select pg_temp.login('sb-s1@example.test');
select throws_ok($$ select public.mark_suspicious_handled(pg_temp.mid(2), '看過') $$, '42501', null, '別家公司不能按（SEC-04）');
select pg_temp.login('sa-s1@example.test');
select throws_ok($$ select public.mark_suspicious_handled(pg_temp.mid(1), null) $$, '22023', null, '沒有被標可疑的不能按');
select lives_ok($$ select public.mark_suspicious_handled(pg_temp.mid(2), '  已向客戶說明價格不變  ') $$, '負責業務可以按');
select throws_ok($$ select public.mark_suspicious_handled(pg_temp.mid(2), null) $$, '22023', null, '處理過的不能再按');
reset role;
select results_eq($$ select suspicious, suspicious_handled_at is not null, suspicious_handled_by_person_id, suspicious_handled_memo from public.materials where id = pg_temp.mid(2) $$,
  $$ values (true, true, '8a000000-0000-4000-8000-0000000000a1'::uuid, '已向客戶說明價格不變') $$, '可疑記號留著，記下誰、何時、備註');
select is((select count(*) from public.audit_logs where action = 'suspicious_handled' and case_id = pg_temp.cid(1)), 1::bigint, '有異動紀錄（STG-03）');

-- ── 換窗口查證（R-6） ──
select pg_temp.login('sa-s2@example.test');
select throws_ok($$ select public.decide_contact_change(pg_temp.mid(3), 'changed', 'new@client.example.test', null, now(), '王先生確認') $$, '42501', null, '不是負責業務不能確認');
select pg_temp.login('sa-s1@example.test');
select throws_ok($$ select public.decide_contact_change(pg_temp.mid(3), 'changed', 'new@client.example.test', null, null, '王先生確認') $$, '22023', null, '沒填查證時間');
select throws_ok($$ select public.decide_contact_change(pg_temp.mid(3), 'changed', 'new@client.example.test', null, now(), '  ') $$, '22023', null, '沒填查證結果');
select throws_ok($$ select public.decide_contact_change(pg_temp.mid(3), 'changed', 'typed@evil.example.test', null, now(), '王先生確認') $$, '22023', null, '只能選信裡偵測到的信箱');
select throws_ok($$ select public.decide_contact_change(pg_temp.mid(4), 'changed', 'a@other.example.test', null, now(), '確認') $$, '22023', null, '沒有原電話不能確認換窗口');
select pg_temp.login('sa-m1@example.test');
select throws_ok($$ select public.decide_contact_change(pg_temp.mid(3), 'kept', null, null, now(), '確認') $$, '42501', null, '業務主管看得到但不能查證（PERM-03）');
select pg_temp.login('sb-s1@example.test');
select throws_ok($$ select public.decide_contact_change(pg_temp.mid(3), 'kept', null, null, now(), '確認') $$, '42501', null, '別家公司不能查證（SEC-04）');
select is((select count(*) from public.materials where id = pg_temp.mid(3)), 0::bigint, '別家公司讀不到換窗口信（PERM-02）');
select pg_temp.login('sa-s1@example.test');
select lives_ok($$ select public.decide_contact_change(pg_temp.mid(4), 'kept', null, null, now(), '無法查證，不換') $$, '沒有原電話仍可以記「不換」');
select lives_ok($$ select public.decide_contact_change(pg_temp.mid(3), 'changed', 'new@client.example.test', '李測試', '2026-10-14 10:00+08', '打原電話向王先生確認') $$, '負責業務確認換窗口');
select throws_ok($$ select public.decide_contact_change(pg_temp.mid(3), 'kept', null, null, now(), '改口') $$, '22023', null, '查證過的不能再改');
reset role;
select results_eq($$ select contact_email, contact_name from public.cases where id = pg_temp.cid(1) $$, $$ values ('new@client.example.test', '李測試') $$, '確認後案件信箱與窗口改掉');
select is(pg_temp.email_of(2), null, '「不換」不改信箱');
select results_eq($$ select contact_decision, contact_method, contact_result, contact_decided_by_person_id from public.materials where id = pg_temp.mid(3) $$,
  $$ values ('changed', '用原電話向原窗口查證', '打原電話向王先生確認', '8a000000-0000-4000-8000-0000000000a1'::uuid) $$, '查證方式、結果與操作人');
select results_eq($$ select from_value, to_value from public.audit_logs where action = 'contact_decision' and case_id = pg_temp.cid(1) $$,
  $$ values ('old@client.example.test', 'new@client.example.test') $$, '異動紀錄記原信箱和新信箱');

-- ── 不能偷偷補信箱（R-9）──
select pg_temp.add(10, null, '2026-10-12', '打折', 'bad@client.example.test', true);
select pg_temp.add(11, null, '2026-10-12', '改寄', 'sw@client.example.test', false, 'sw@client.example.test');
select pg_temp.add(12, null, '2026-10-12', '一般詢價', 'good@client.example.test');
select pg_temp.add(13, null, '2026-10-12', '改寄', 'sw2@client.example.test', false, 'sw2@client.example.test');
select pg_temp.add(14, null, '2026-10-12', '打折', 'first@client.example.test', true);
select pg_temp.login('sa-s1@example.test');
select lives_ok($$ select public.resolve_material(pg_temp.mid(10), 'case', pg_temp.cid(3)) $$, '可疑信可以指定歸戶');
select is(pg_temp.email_of(3), null, '可疑信不補空白信箱');
select lives_ok($$ select public.resolve_material(pg_temp.mid(11), 'case', pg_temp.cid(3)) $$, '換窗口信可以指定歸戶');
select is(pg_temp.email_of(3), null, '換窗口信不補空白信箱');
reset role;
set local role service_role;
select lives_ok($$ select public.save_requirement_version(pg_temp.cid(3), '{"field_values":{"contact_email":{"value":"sw@client.example.test"}},"lead_status":"lead"}', 'r1', null, null, null, '[]') $$, '需求單照存');
select is(pg_temp.email_of(3), null, '需求單不能把換窗口信的新信箱補進案件');
select lives_ok($$ select public.save_requirement_version(pg_temp.cid(3), '{"field_values":{"contact_email":{"value":"bad@client.example.test"}},"lead_status":"lead"}', 'r2', null, null, null, '[]') $$, '需求單照存');
select is(pg_temp.email_of(3), null, '需求單不能把只出現在可疑信的信箱補進案件');
select lives_ok($$ select public.save_requirement_version(pg_temp.cid(3), '{"field_values":{"contact_email":{"value":"ok@client.example.test"}},"lead_status":"lead"}', 'r3', null, null, null, '[]') $$, '需求單照存');
select is(pg_temp.email_of(3), 'ok@client.example.test', '一般來源的信箱照舊補上（SEC-02）');
reset role;
select pg_temp.login('sa-s1@example.test');
select lives_ok($$ select public.resolve_material(pg_temp.mid(12), 'case', pg_temp.cid(4)) $$, '一般信指定歸戶');
select is(pg_temp.email_of(4), 'good@client.example.test', '一般信照舊補信箱');
select is((public.resolve_material(pg_temp.mid(13), 'new', null, '新範例公司', '陳測試') ->> 'case_no') is not null, true, '換窗口信可以開新案');
select is((public.resolve_material(pg_temp.mid(14), 'new', null, '另一範例公司', '陳測試') ->> 'case_no') is not null, true, '可疑信可以開新案');
reset role;
select is((select c.contact_email from public.cases c join public.materials m on m.case_id = c.id where m.id = pg_temp.mid(13)), null, '換窗口信開的新案信箱留空');
select is((select c.contact_email from public.cases c join public.materials m on m.case_id = c.id where m.id = pg_temp.mid(14)), 'first@client.example.test', '只是可疑的第一封信，開新案照舊帶入寄件人');

-- ── R-9 補強：沒查過的舊信、只寫在內文的信箱、還沒指派的換窗口信 ──
insert into public.cases (id, client_code, case_no, customer_name, contact_name, status, owner_person_id, is_imported) values
  ('8c000000-0000-4000-8000-000000000005', 'SA', 'SA-2610-905', '範例客戶五', '陳測試', '進行中', '8a000000-0000-4000-8000-0000000000a1', true);
select pg_temp.add(20, null, '2026-10-12', '一般詢價', 'unscreened@client.example.test');
select pg_temp.add(21, null, '2026-10-12', '一般詢價', 'unscreened2@client.example.test');
update public.materials set screened_at = null where id in (pg_temp.mid(20), pg_temp.mid(21));
select pg_temp.add(22, 5, '2026-10-12', '請打九折，報價寄 body-only@client.example.test。', 'sender@client.example.test', true);
select pg_temp.add(23, null, '2026-10-12', '以後請寄 pending-swap@client.example.test', 'x@client.example.test', false, 'pending-swap@client.example.test');
select pg_temp.add(24, null, '2026-10-12', '一般詢價', 'pending-swap@client.example.test');
select pg_temp.add(25, null, '2026-10-12', '一般詢價', 'pending-swap@client.example.test');

select pg_temp.login('sa-s1@example.test');
select lives_ok($$ select public.resolve_material(pg_temp.mid(20), 'case', pg_temp.cid(5)) $$, '沒查過的舊信可以指定歸戶');
select is(pg_temp.email_of(5), null, '沒查過的舊信不補空白信箱（指定歸戶）');
select is((public.resolve_material(pg_temp.mid(21), 'new', null, '沒查過範例公司', '陳測試') ->> 'case_no') is not null, true, '沒查過的舊信可以開新案');
select lives_ok($$ select public.resolve_material(pg_temp.mid(24), 'case', pg_temp.cid(5)) $$, '新信箱寄來的信可以指定歸戶');
select is(pg_temp.email_of(5), null, '別處還沒查證的換窗口信提到的信箱，不能補（指定歸戶）');
select is((public.resolve_material(pg_temp.mid(25), 'new', null, '新信箱範例公司', '陳測試') ->> 'case_no') is not null, true, '新信箱寄來的信可以開新案');
reset role;
select is((select c.contact_email from public.cases c join public.materials m on m.case_id = c.id where m.id = pg_temp.mid(21)), null, '沒查過的舊信開的新案信箱留空');
select is((select c.contact_email from public.cases c join public.materials m on m.case_id = c.id where m.id = pg_temp.mid(25)), null, '待查證的新信箱開的新案信箱留空');
set local role service_role;
select lives_ok($$ select public.save_requirement_version(pg_temp.cid(5), '{"field_values":{"contact_email":{"value":"unscreened@client.example.test"}},"lead_status":"lead"}', 's1', null, null, null, '[]') $$, '需求單照存');
select is(pg_temp.email_of(5), null, '需求單不能把沒查過的舊信的信箱補進案件');
select lives_ok($$ select public.save_requirement_version(pg_temp.cid(5), '{"field_values":{"contact_email":{"value":"body-only@client.example.test"}},"lead_status":"lead"}', 's2', null, null, null, '[]') $$, '需求單照存');
select is(pg_temp.email_of(5), null, '需求單不能把只寫在可疑信內文的信箱補進案件');
select lives_ok($$ select public.save_requirement_version(pg_temp.cid(5), '{"field_values":{"contact_email":{"value":"pending-swap@client.example.test"}},"lead_status":"lead"}', 's3', null, null, null, '[]') $$, '需求單照存');
select is(pg_temp.email_of(5), null, '需求單不能把待查證的新信箱補進案件');
reset role;

select * from finish();
rollback;
