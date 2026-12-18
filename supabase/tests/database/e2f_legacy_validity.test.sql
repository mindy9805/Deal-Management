-- e-2f 資料庫測試：匯入的舊報價補上有效期限、案件記下設定版本（pgTAP）
-- 規則：QUOTE-03、QUOTE-04、STG-05、CORE-01、CORE-03、PERM-02、NFR-01
-- 設計：A-154 design.md（AC-1～AC-4、INV-1～INV-4）
-- 跑法：supabase test db（要先 supabase start）
--
-- 虛構公司 ZE、ZF、ZG，信箱一律 @example.test，不依賴 seed.sql，也不用素材（TECH-03）。
-- 整個檔案在一個交易裡跑，最後 rollback，不會留下任何資料。

begin;

create extension if not exists pgtap with schema extensions;

select * from no_plan();

-- ════════════════════════════════════════════════════════════════════
-- 0. 假資料
-- ════════════════════════════════════════════════════════════════════

create schema tests;

-- ZE：設定有效天數 7；ZF：設定有效天數 14，config_file 帶 .xlsx；
-- ZG：用的設定名稱和 ZE 生效的那份相同，但自己沒有生效版（只有舊版）→ 不能借用 ZE 的（PERM-02）
insert into public.clients (code, name, industry, config_file, domain) values
  ('ZE', '測試補期甲', '測試產業', 'cfg-ze', 'ze.example.test'),
  ('ZF', '測試補期乙', '測試產業', 'cfg-zf.xlsx', 'zf.example.test'),
  ('ZG', '測試補期丙', '測試產業', 'cfg-ze', 'zg.example.test');
insert into public.people (id, client_code, name, title, system_role, email) values
  ('6e000000-0000-0000-0000-000000000001', 'ZE', '範例業務戊', '測試職稱', 'sales', 'tst-ze-s@example.test'),
  ('6f000000-0000-0000-0000-000000000001', 'ZF', '範例業務己', '測試職稱', 'sales', 'tst-zf-s@example.test'),
  ('60000000-0000-0000-0000-0000000000a1', 'ZG', '範例業務庚', '測試職稱', 'sales', 'tst-zg-s@example.test');

create function tests.cfg(p_days text) returns jsonb language sql immutable as $$
  select jsonb_build_object('reminders', jsonb_build_array(
    jsonb_build_object('code', 'quote_valid_days', 'value', p_days),
    jsonb_build_object('code', 'quote_remind_days', 'value', '2')))
$$;

insert into public.industry_configs (id, client_code, config_name, version_no, status, content) values
  ('c0000000-0000-4000-8000-0000000000e1', 'ZE', 'cfg-ze', 1, 'superseded', tests.cfg('99')),
  ('c0000000-0000-4000-8000-0000000000e2', 'ZE', 'cfg-ze', 2, 'active', tests.cfg('7')),
  ('c0000000-0000-4000-8000-0000000000e3', 'ZE', 'cfg-other', 1, 'active', tests.cfg('50')),
  ('c0000000-0000-4000-8000-0000000000f1', 'ZF', 'cfg-zf', 1, 'active', tests.cfg('14')),
  ('c0000000-0000-4000-8000-0000000000a1', 'ZG', 'cfg-ze', 1, 'superseded', tests.cfg('7'));

create function tests.case_row(p_no text, p_client text, p_owner text, p_quote jsonb) returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'source_file', '範例追蹤表.xlsx', 'source_row', 2, 'case_no', p_no, 'client_code', p_client,
    'customer_name', '範例客戶', 'contact_name', '範例窗口', 'contact_email', 'contact@example.test',
    'owner_name', p_owner, 'stage', '提案', 'status', '進行中', 'close_reason', null,
    'created_on', '2026-10-01', 'last_updated_on', '2026-10-08', 'note', null,
    'followup', null, 'quote', p_quote, 'approvals', '[]'::jsonb)
$$;

create function tests.q(p_no text, p_date text, p_sent text default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('quote_no', p_no, 'sent_on', coalesce(p_sent, p_date), 'quote_date', p_date,
                            'price_net', 100000, 'margin', 0.3, 'imported_approval_text', '業務主管已核准')
$$;

grant usage on schema tests to service_role;
grant execute on all functions in schema tests to service_role;

-- ════════════════════════════════════════════════════════════════════
-- 1. 匯入時自動補（AC-1、AC-2、AC-4）
-- ════════════════════════════════════════════════════════════════════

select set_config('role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(public.import_legacy_cases(jsonb_build_array(
    tests.case_row('ZE-0001', 'ZE', '範例業務戊', tests.q('Q-ZE-1', '2026-10-08')),
    tests.case_row('ZE-0002', 'ZE', '範例業務戊', null),
    tests.case_row('ZF-0001', 'ZF', '範例業務己', tests.q('Q-ZF-1', '2026-10-02', '2026-10-03')),
    tests.case_row('ZF-0002', 'ZF', '範例業務己', tests.q('Q-ZF-2', null, '2026-10-03')),
    tests.case_row('ZG-0001', 'ZG', '範例業務庚', tests.q('Q-ZG-1', '2026-10-05'))
  )), '{"inserted": 5, "skipped": 0}'::jsonb, '匯入照常成功，沒有生效設定的那家也不擋');
reset role;

select is((select industry_config_id from public.cases where case_no = 'ZE-0001'),
  'c0000000-0000-4000-8000-0000000000e2'::uuid, 'AC-1：案件記下這家用的那份設定的生效版（不是舊版、不是別份）');
select is((select industry_config_id from public.cases where case_no = 'ZE-0002'),
  'c0000000-0000-4000-8000-0000000000e2'::uuid, '沒有報價的匯入案件也記下設定版本');
select is((select q.valid_until from public.quotes q join public.cases c on c.id = q.case_id where c.case_no = 'ZE-0001'),
  '2026-10-15'::date, 'AC-1：有效期限＝報價日 10/08＋7 天＝10/15（QUOTE-03，日曆天）');
select is((select industry_config_id from public.cases where case_no = 'ZF-0001'),
  'c0000000-0000-4000-8000-0000000000f1'::uuid, 'config_file 帶 .xlsx 也對得到（CORE-01）');
select is((select q.valid_until from public.quotes q join public.cases c on c.id = q.case_id where c.case_no = 'ZF-0001'),
  '2026-10-16'::date, 'ZF：用報價日 10/02（不是寄出日 10/03）＋14 天＝10/16（QUOTE-03）');
select is((select q.valid_until from public.quotes q join public.cases c on c.id = q.case_id where c.case_no = 'ZF-0002'), null::date,
  '沒有報價日的匯入報價不補，不自己猜');
select is((select industry_config_id from public.cases where case_no = 'ZG-0001'), null::uuid,
  'AC-2、AC-4：這家只有舊版、沒有生效版，也不借用別家同名的生效設定，留空（PERM-02）');
select is((select q.valid_until from public.quotes q join public.cases c on c.id = q.case_id where c.case_no = 'ZG-0001'), null::date,
  'AC-2：找不到天數就留空，不自己猜日期');

-- ════════════════════════════════════════════════════════════════════
-- 2. 補一次的函式：只補空值、只動匯入資料（AC-3、INV-1、INV-4）
-- ════════════════════════════════════════════════════════════════════

-- 模擬 e-2f 之前匯入的資料：觸發器關掉後再匯入一筆（雲端那 10 筆的樣子）
alter table public.cases disable trigger cases_fill_imported_config;
alter table public.quotes disable trigger quotes_fill_imported_valid_until;
select set_config('role', 'service_role', true);
select is(public.import_legacy_cases(jsonb_build_array(
    tests.case_row('ZE-0003', 'ZE', '範例業務戊', tests.q('Q-ZE-3', '2026-10-05')))),
  '{"inserted": 1, "skipped": 0}'::jsonb, '前提：補期功能關著時匯入一筆');
reset role;
alter table public.cases enable trigger cases_fill_imported_config;
alter table public.quotes enable trigger quotes_fill_imported_valid_until;
select is((select q.valid_until from public.quotes q join public.cases c on c.id = q.case_id where c.case_no = 'ZE-0003'), null::date,
  '前提：這一筆的有效期限是空的');

-- 正常流程的案件與報價（非匯入）：有效期限空的已寄出報價，不能被補
-- 案件有可用的設定版本，才看得出「只動匯入資料」的守門有沒有作用
insert into public.cases (id, client_code, case_no, customer_name, created_on, last_updated_on, industry_config_id)
  values ('ce000000-0000-4000-8000-000000000009', 'ZE', 'ZE-9999', '範例客戶', '2026-10-01', '2026-10-01',
          'c0000000-0000-4000-8000-0000000000e2');
insert into public.quotes (client_code, case_id, version_no, status, quote_no, quote_date, sent_on, price_net)
  values ('ZE', 'ce000000-0000-4000-8000-000000000009', 1, 'sent', 'Q-ZE-9', '2026-10-08', '2026-10-08', 1000);
select is((select q.valid_until from public.quotes q where q.case_id = 'ce000000-0000-4000-8000-000000000009'), null::date,
  'INV-4：正常流程新增的已寄出報價，觸發器不補（正常寄出由 6-a 帶入）');

select is(app.fill_imported_quote_validity(), '{"cases": 1, "quotes": 1}'::jsonb,
  'AC-3：補一次只補到空著的那一案、那一份報價');
select is((select industry_config_id from public.cases where case_no = 'ZE-0003'),
  'c0000000-0000-4000-8000-0000000000e2'::uuid, '補上設定版本');
select is((select q.valid_until from public.quotes q join public.cases c on c.id = q.case_id where c.case_no = 'ZE-0003'),
  '2026-10-12'::date, '補上有效期限 10/05＋7＝10/12');
select is((select q.valid_until from public.quotes q join public.cases c on c.id = q.case_id where c.case_no = 'ZF-0001'),
  '2026-10-16'::date, 'INV-1：原本有值的不改（ZF-0001 匯入時已補好）');
select is((select q.valid_until from public.quotes q where q.case_id = 'ce000000-0000-4000-8000-000000000009'), null::date,
  'INV-4：正常流程的已寄出報價，補一次也不動（這家有可用的設定也一樣）');
select throws_ok($$ update public.quotes q set valid_until = '2026-12-31' from public.cases c
                    where c.id = q.case_id and c.case_no = 'ZE-0003' $$,
  '55000', null, 'INV-1：補上之後，已寄出報價的有效期限照舊鎖住（R-7）');
select is(app.fill_imported_quote_validity(), '{"cases": 0, "quotes": 0}'::jsonb, '再跑一次什麼都不改');

-- ════════════════════════════════════════════════════════════════════
-- 3. 權限：前端與登入者呼叫不到
-- ════════════════════════════════════════════════════════════════════

select ok(not has_function_privilege('authenticated', 'app.fill_imported_quote_validity()', 'execute'), '登入者不能執行補一次');
select ok(not has_function_privilege('anon', 'app.fill_imported_quote_validity()', 'execute'), '未登入不能執行補一次');
select ok(not has_function_privilege('service_role', 'app.fill_imported_quote_validity()', 'execute'), '管理金鑰也不能直接執行（只在 migration 用）');

select * from finish();
rollback;
