-- 步驟 1：補上資料表的權限（正式網站匯入設定檔三份都失敗的原因）
-- 規則：PERM-02、NFR-05、TECH-03
--
-- 雲端專案不會自動把 public 新表的讀寫權限開給 authenticated、service_role，本機會；
-- 前面的 migration 只寫了「收回」，沒寫「開放」，所以雲端的登入者連讀都不行。這裡明寫。
-- 這是第一層（能不能碰這張表）；看得到、改得到哪幾列，仍由列級權限決定。

grant select, insert, update, delete on all tables in schema public to authenticated, service_role;

-- 上一行會把 step1_rls 收回的也打開，所以照 step1_rls 再收回一次
revoke insert, update, delete on
  public.clients, public.system_settings, public.holidays, public.industry_configs, public.audit_logs
  from authenticated;
revoke all on public.demo_accounts, public.demo_sessions from authenticated;

-- 之後新增的表不再自動開放，本機和雲端一致：每個新增表的 migration 都要自己寫 grant 和列級權限
alter default privileges in schema public
  revoke select, insert, update, delete on tables from anon, authenticated, service_role;
