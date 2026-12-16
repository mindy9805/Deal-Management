-- 資料表權限測試（PERM-02、NFR-05、TECH-03）
-- 雲端專案不會自動把新表的權限開給登入者，本機以前會；這裡確認 migration 有明寫，而且本機也不再自動開放
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

select is_empty($$
  select c.relname, p.priv from pg_class c cross join (values ('select'), ('insert'), ('update'), ('delete')) p(priv)
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    and has_table_privilege('anon', c.oid, p.priv) $$,
  '沒登入的人（anon）對所有表都沒有讀寫權限');

select set_eq($$
  select c.relname::text from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    and not has_table_privilege('authenticated', c.oid, 'select') $$,
  $$ values ('demo_accounts'), ('demo_sessions') $$,
  '登入者除了展示帳號的兩張表，都有讀取權限（看得到哪幾列由列級權限決定）');

select set_eq($$
  select c.relname::text from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    and not (has_table_privilege('authenticated', c.oid, 'insert')
      and has_table_privilege('authenticated', c.oid, 'update')
      and has_table_privilege('authenticated', c.oid, 'delete')) $$,
  $$ values ('audit_logs'), ('clients'), ('demo_accounts'), ('demo_sessions'), ('holidays'), ('industry_configs'), ('system_settings') $$,
  '缺少寫入權限的只有這 7 張表');

select is_empty($$
  select c.relname, p.priv from pg_class c cross join (values ('insert'), ('update'), ('delete')) p(priv)
  where c.oid in ('public.audit_logs'::regclass, 'public.clients'::regclass, 'public.demo_accounts'::regclass,
      'public.demo_sessions'::regclass, 'public.holidays'::regclass, 'public.industry_configs'::regclass, 'public.system_settings'::regclass)
    and has_table_privilege('authenticated', c.oid, p.priv) $$,
  '這 7 張表前端完全不能直接寫');

select is_empty($$
  select c.relname, p.priv from pg_class c cross join (values ('select'), ('insert'), ('update'), ('delete')) p(priv)
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    and not has_table_privilege('service_role', c.oid, p.priv) $$,
  '後端函式（service_role）對所有表都有讀寫權限');

-- 之後新增的表：本機要和雲端一樣不自動開放，漏寫 grant 時本機測試就會失敗
create table public.zz_grants_probe (id int);
select ok(not has_table_privilege('anon', 'public.zz_grants_probe', 'select, insert, update, delete'), '新表不會自動開放給 anon');
select ok(not has_table_privilege('authenticated', 'public.zz_grants_probe', 'select, insert, update, delete'), '新表不會自動開放給登入者');
select ok(not has_table_privilege('service_role', 'public.zz_grants_probe', 'select, insert, update, delete'), '新表不會自動開放給 service_role');

-- config-import 匯入的第一步：登入者讀得了這張表（沒有身分時是 0 列，不是沒有權限）
set local role authenticated;
select lives_ok('select id, content from public.industry_configs', '登入者讀產業設定檔版本不會被擋（CORE-01）');
reset role;

select * from finish();
rollback;
