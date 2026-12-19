-- 步驟 1 安全檢查（里程碑 1-v）：誰能呼叫哪些函式、列級權限有沒有漏
-- 規則：PERM-02、NFR-05、CORE-02、DEMO-02、TECH-03；設計 INV-1～INV-3、INV-10
-- 跑法：supabase test db。只查權限設定，不放任何資料；新增函式或資料表忘了設權限，這裡會失敗。
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

-- Supabase 預設讓 anon、authenticated 能執行 public 的新函式，所以用「只准這些」的清單檢查
select set_eq($$
  select p.proname::text from pg_proc p
  where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'execute') $$,
  $$ values ('can_sign_in') $$,
  '沒登入的人只能呼叫 can_sign_in（CORE-02）');

select set_eq($$
  select p.proname::text from pg_proc p
  where p.pronamespace = 'public'::regnamespace and has_function_privilege('authenticated', p.oid, 'execute') $$,
  $$ values ('can_sign_in'), ('whoami'), ('list_switchable_people'), ('switch_identity'), ('record_manual_action'), ('review_industry_config'), ('is_case_owner'), ('resolve_material'),
    ('submit_quote'), ('decide_quote'), ('assign_case_owner'), ('prepare_quote_send'), ('confirm_requirement'), ('calc_ready'),
    ('mark_case_stage'), ('case_original_phone'), ('mark_suspicious_handled'), ('decide_contact_change'), ('close_case') $$,
  '登入者只能呼叫這 19 個函式（close_case：負責業務結案（未成交），函式自己檢查是不是負責業務、原因有沒有寫，STG-02、PERM-03；case_original_phone：查同公司案件的原窗口電話，SEC-03；mark_suspicious_handled、decide_contact_change：函式自己檢查是不是負責業務，SEC-01、SEC-03；mark_case_stage：負責業務標記範圍確認、議價、簽約，函式自己檢查是不是負責業務、是不是依序，STG-01、PERM-03；assign_case_owner：業務主管指派負責業務，函式自己檢查是不是主管，FUP-02；confirm_requirement：負責業務確認需求單，函式自己檢查是不是負責業務、是不是最新版，PERM-03；calc_ready：問最新一版能不能試算，用呼叫者的權限讀，別家的案件讀不到，PERM-02）；save_industry_config、save_intake_matches、save_calc_run、save_quote_version、save_requirement_version 只給後端（INV-10）；送核、核准、寄出前帶入單號由函式自己檢查資格（APV-01、APV-06、QUOTE-05）');

select is_empty($$
  select p.proname from pg_proc p
  where p.pronamespace = 'app'::regnamespace and has_function_privilege('anon', p.oid, 'execute') $$,
  '沒登入的人不能呼叫 app 裡的任何函式');

select set_eq($$
  select p.proname::text from pg_proc p
  where p.pronamespace = 'app'::regnamespace and has_function_privilege('authenticated', p.oid, 'execute') $$,
  $$ values ('current_person_id'), ('current_client_code'), ('current_system_role'), ('is_case_owner') $$,
  '登入者在 app 只能用 4 個判斷函式，不能自己寫異動紀錄（INV-11）');

select is_empty($$
  select p.pronamespace::regnamespace::text, p.proname from pg_proc p
  where p.pronamespace in ('public'::regnamespace, 'app'::regnamespace) and p.prosecdef
    and not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%') $$,
  '用擁有者權限執行的函式都固定 search_path，不會被換掉');

select is_empty($$
  select c.relname from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relrowsecurity $$,
  '每張表都開了列級權限（PERM-02、NFR-05）');

select is_empty($$
  select tablename, policyname from pg_policies
  where schemaname = 'public' and roles <> '{authenticated}' $$,
  '列級權限的規則只開給登入者');

-- 有 client_code 的表，讀取規則一定要比對「目前身分的公司」
select is_empty($$
  select p.tablename, p.policyname from pg_policies p
  join information_schema.columns c on c.table_schema = p.schemaname and c.table_name = p.tablename and c.column_name = 'client_code'
  where p.schemaname = 'public' and p.cmd in ('SELECT', 'ALL') and p.qual not like '%current_client_code()%' $$,
  '有試用客戶欄的表，讀取規則都比對目前身分的公司（PERM-02）');

select is_empty($$ select id from storage.buckets where public $$, '沒有公開的檔案儲存區（INT-11）');

select * from finish();
rollback;
