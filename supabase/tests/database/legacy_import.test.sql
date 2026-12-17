-- e-2b 資料庫測試：既有案件匯入（pgTAP）
-- 規則：STG-05、STG-03、STG-04、APV-01、APV-08、INT-05、PERM-02、NFR-05
-- 跑法：supabase test db（要先 supabase start）
--
-- 這個檔案自己準備假資料：虛構公司 ZA、ZB，信箱一律 @example.test，不依賴 seed.sql，也不用素材（TECH-03）。
-- 整個檔案在一個交易裡跑，最後 rollback，不會留下任何資料。

begin;

create extension if not exists pgtap with schema extensions;

select * from no_plan();

-- ════════════════════════════════════════════════════════════════════
-- 0. 小工具與假資料
-- ════════════════════════════════════════════════════════════════════

create schema tests;
grant usage on schema tests to anon, authenticated, service_role;

create table tests.users (who text primary key, email text not null, sub uuid not null, person_id uuid not null, client_code text not null, role text not null, name text not null);
insert into tests.users values
  ('za_s', 'tst-za-s@example.test', '5a000000-0000-0000-0000-000000000001', '6a000000-0000-0000-0000-000000000001', 'ZA', 'sales', '範例業務甲'),
  ('za_m', 'tst-za-m@example.test', '5a000000-0000-0000-0000-000000000002', '6a000000-0000-0000-0000-000000000002', 'ZA', 'manager', '範例主管甲'),
  ('zb_s', 'tst-zb-s@example.test', '5b000000-0000-0000-0000-000000000001', '6b000000-0000-0000-0000-000000000001', 'ZB', 'sales', '範例業務乙'),
  ('zb_m', 'tst-zb-m@example.test', '5b000000-0000-0000-0000-000000000002', '6b000000-0000-0000-0000-000000000002', 'ZB', 'manager', '範例主管乙');
grant select on tests.users to anon, authenticated, service_role;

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

-- 一筆匯入資料（和 legacy-book.js 的輸出同樣的欄位）
create function tests.case_row(p_no text, p_client text, p_owner text, p_row int, p_extra jsonb default '{}'::jsonb) returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'source_file', '範例追蹤表.xlsx', 'source_row', p_row, 'case_no', p_no, 'client_code', p_client,
    'customer_name', '範例客戶', 'contact_name', '範例窗口', 'contact_email', 'contact@example.test',
    'owner_name', p_owner, 'stage', '提案', 'status', '進行中', 'close_reason', null,
    'created_on', '2026-10-01', 'last_updated_on', '2026-10-08', 'note', null,
    'followup', null, 'quote', null, 'approvals', '[]'::jsonb) || p_extra
$$;

-- 管理金鑰呼叫匯入函式（Mindy 執行指令稿的樣子）
create function tests.import(p_cases jsonb) returns jsonb
language plpgsql as $$
begin
  perform tests.as_service();
  return public.import_legacy_cases(p_cases);
end $$;

grant execute on all functions in schema tests to anon, authenticated, service_role;

insert into public.clients (code, name, industry, config_file, domain) values
  ('ZA', '測試既有甲', '測試產業', 'cfg-za', 'za.example.test'),
  ('ZB', '測試既有乙', '測試產業', 'cfg-zb', 'zb.example.test');
insert into public.people (id, client_code, name, title, system_role, email)
select person_id, client_code, name, '測試職稱', role, email from tests.users;

-- 四筆：有追問已回覆、全部核准、業務主管已核准、未送核（STG-04）
create table tests.batch as select jsonb_build_array(
  tests.case_row('ZA-0001', 'ZA', '範例業務甲', 3, jsonb_build_object(
    'stage', '可行性評估', 'status', '待補資料',
    'followup', jsonb_build_object('sent_on', '2026-10-05', 'replied_on', '2026-10-07', 'status', 'replied'))),
  tests.case_row('ZA-0002', 'ZA', '範例業務甲', 4, jsonb_build_object(
    'quote', jsonb_build_object('quote_no', 'Q-ZA-1', 'sent_on', '2026-10-08', 'quote_date', '2026-10-08',
                                'price_net', 186000, 'margin', 0.3, 'imported_approval_text', '全部核准'),
    'approvals', jsonb_build_array(jsonb_build_object('step', 'manager', 'reason', '匯入，無明細'),
                                   jsonb_build_object('step', 'gm', 'reason', '匯入，無明細')))),
  tests.case_row('ZB-0001', 'ZB', '範例業務乙', 5, jsonb_build_object(
    'quote', jsonb_build_object('quote_no', 'Q-ZB-1', 'sent_on', '2026-10-02', 'quote_date', '2026-10-02',
                                'price_net', 92000, 'margin', 0.31, 'imported_approval_text', '業務主管已核准'),
    'approvals', jsonb_build_array(jsonb_build_object('step', 'manager', 'reason', '匯入，無明細')))),
  tests.case_row('ZB-0002', 'ZB', '範例業務乙', 6, jsonb_build_object(
    'quote', jsonb_build_object('quote_no', 'Q-ZB-2', 'sent_on', '2026-10-08', 'quote_date', '2026-10-08',
                                'price_net', 845000, 'margin', 0.21, 'imported_approval_text', '未送核')))
) as cases;
grant select on tests.batch to anon, authenticated, service_role;

-- ════════════════════════════════════════════════════════════════════
-- 1. 只給管理金鑰用
-- ════════════════════════════════════════════════════════════════════

select tests.login('za_m');
select throws_ok($$ select public.import_legacy_cases((select cases from tests.batch)) $$,
  '42501', null, '業務主管從前端直接呼叫匯入函式 → 沒有權限（Q1 選 C：只由 Mindy 用指令匯入）');
reset role;

-- ════════════════════════════════════════════════════════════════════
-- 2. 第一次匯入：全部新增，每案一筆「系統匯入」紀錄（STG-05）
-- ════════════════════════════════════════════════════════════════════

select is(tests.import((select cases from tests.batch)), '{"inserted": 4, "skipped": 0}'::jsonb, '第一次匯入：新增 4、略過 0');
reset role;

select is((select count(*)::int from public.cases where case_no like 'Z_-%' and is_imported), 4,
  '4 筆都標成既有案件（不算新進案件，INT-05、STG-05）');
select is((select count(*)::int from public.audit_logs a join public.cases c on c.id = a.case_id
           where c.case_no like 'Z_-%' and a.entity = 'cases' and a.action = 'import'), 4,
  '每案剛好一筆 import 異動紀錄');
select is((select count(*)::int from public.audit_logs a join public.cases c on c.id = a.case_id
           where c.case_no like 'Z_-%' and a.entity = 'cases' and a.action = 'create'), 0,
  '匯入的案件不寫 create（新案才寫）');
select is((select a.detail from public.audit_logs a join public.cases c on c.id = a.case_id
           where c.case_no = 'ZA-0002' and a.action = 'import'),
  '{"case_no": "ZA-0002", "operator": "系統匯入", "source_file": "範例追蹤表.xlsx", "source_row": 4}'::jsonb,
  '異動紀錄記下操作人「系統匯入」、來源檔名與列號（STG-05）');
select is((select count(*)::int from public.audit_logs a join public.cases c on c.id = a.case_id
           where c.case_no like 'Z_-%' and a.action = 'import' and a.login_user_id is null), 4,
  '登入帳號是空的＝系統寫入');

-- 階段、狀態、日期照追蹤表
select results_eq(
  $$ select stage, status, created_on, last_updated_on from public.cases where case_no = 'ZA-0001' $$,
  $$ values ('可行性評估'::text, '待補資料'::text, '2026-10-01'::date, '2026-10-08'::date) $$,
  '階段、狀態、日期照追蹤表（STG-05）');
select is((select owner_person_id from public.cases where case_no = 'ZB-0001'), '6b000000-0000-0000-0000-000000000001'::uuid,
  '負責業務用姓名對到同一家的業務');

-- 追問照追蹤表
select results_eq(
  $$ select f.status, f.sent_on, f.replied_on, f.is_imported from public.followups f join public.cases c on c.id = f.case_id where c.case_no = 'ZA-0001' $$,
  $$ values ('replied'::text, '2026-10-05'::date, '2026-10-07'::date, true) $$,
  '追問的寄出日、回覆日照追蹤表');

-- 報價照原值
select results_eq(
  $$ select q.status, q.version_no, q.quote_date, q.sent_on, q.price_net, q.margin from public.quotes q join public.cases c on c.id = q.case_id where c.case_no = 'ZA-0002' $$,
  $$ values ('sent'::text, 1, '2026-10-08'::date, '2026-10-08'::date, 186000::bigint, 0.3::numeric) $$,
  '報價：已寄出的第 1 版，金額、毛利率照原值（CORE-03）');

-- 核准紀錄：匯入，無明細；不掛人名、不記時間（APV-08）
select results_eq(
  $$ select a.step, a.decision, a.reason, a.approver_person_id is null, a.decided_at is null, a.is_imported
     from public.approvals a join public.quotes q on q.id = a.quote_id join public.cases c on c.id = q.case_id
     where c.case_no = 'ZA-0002' order by a.step desc $$,
  $$ values ('manager'::text, 'approved'::text, '匯入，無明細'::text, true, true, true),
            ('gm'::text, 'approved'::text, '匯入，無明細'::text, true, true, true) $$,
  '全部核准 → 業務主管、總經理各一筆，標「匯入，無明細」，核准人與時間留空');
select is((select count(*)::int from public.approvals a join public.quotes q on q.id = a.quote_id join public.cases c on c.id = q.case_id
           where c.case_no = 'ZB-0001'), 1, '業務主管已核准 → 一筆');
select is((select count(*)::int from public.approvals a join public.quotes q on q.id = a.quote_id join public.cases c on c.id = q.case_id
           where c.case_no = 'ZB-0002'), 0, '未送核但已寄出 → 不補核准紀錄，違規偵測才抓得到（STG-04、APV-01）');
select is((select imported_approval_text from public.quotes q join public.cases c on c.id = q.case_id where c.case_no = 'ZB-0002'), '未送核',
  '核准狀態原文照存');

-- ════════════════════════════════════════════════════════════════════
-- 3. 重跑：案件編號已存在的略過，不重複建立（Q3）
-- ════════════════════════════════════════════════════════════════════

select is(tests.import((select cases from tests.batch)), '{"inserted": 0, "skipped": 4}'::jsonb, '同一份再匯一次：新增 0、略過 4');
reset role;
select is((select count(*)::int from public.cases where case_no like 'Z_-%'), 4, '案件數不變');
select is((select count(*)::int from public.audit_logs a join public.cases c on c.id = a.case_id
           where c.case_no like 'Z_-%' and a.action = 'import'), 4, '異動紀錄也沒有多');
select is((select count(*)::int from public.quotes q join public.cases c on c.id = q.case_id where c.case_no like 'Z_-%'), 3, '報價沒有多');

-- 修正檔：列號位移、多一筆新的 → 舊的照樣略過，只新增那一筆（不用列號判斷）
select is(tests.import(jsonb_build_array(
    tests.case_row('ZA-0001', 'ZA', '範例業務甲', 10),
    tests.case_row('ZA-0003', 'ZA', '範例業務甲', 11))),
  '{"inserted": 1, "skipped": 1}'::jsonb, '修正檔列號位移：已存在的略過、新的照寫');
reset role;

-- ════════════════════════════════════════════════════════════════════
-- 4. 對不上就全部退回（Q5）
-- ════════════════════════════════════════════════════════════════════

select throws_ok($$ select tests.import(jsonb_build_array(
    tests.case_row('ZA-0004', 'ZA', '範例業務甲', 3),
    tests.case_row('ZA-0005', 'ZA', '不存在的人', 4))) $$,
  '22023', '範例追蹤表.xlsx 第 4 列：負責業務「不存在的人」在這家的人員名單裡找不到（要是使用中的業務）',
  '負責業務對不上 → 擋下，指出檔名與列號');
reset role;
select is((select count(*)::int from public.cases where case_no in ('ZA-0004', 'ZA-0005')), 0,
  '同一批前面那筆也沒寫進去（全部退回）');

select throws_ok($$ select tests.import(jsonb_build_array(tests.case_row('ZA-0006', 'ZA', '範例業務乙', 3))) $$,
  '22023', null, '別家的業務當負責業務 → 擋下（PERM-02）');
reset role;
select throws_ok($$ select tests.import(jsonb_build_array(tests.case_row('ZA-0007', 'ZA', '範例主管甲', 3))) $$,
  '22023', null, '負責業務不是業務 → 擋下');
reset role;
select throws_ok($$ select tests.import('{}'::jsonb) $$, '22023', '匯入資料要是陣列', '不是陣列 → 擋下');
reset role;

-- ════════════════════════════════════════════════════════════════════
-- 5. 三家分開：各家只看得到自己的既有案件與異動紀錄（PERM-02、NFR-05）
-- ════════════════════════════════════════════════════════════════════

select tests.login('zb_m');
select is((select count(*)::int from public.cases where case_no like 'Z_-%'), 2, 'ZB 只看得到自己的 2 筆');
select is((select count(*)::int from public.audit_logs where detail ->> 'case_no' like 'ZA-%'), 0, 'ZB 看不到 ZA 的匯入紀錄');
reset role;

select * from finish();

rollback;
