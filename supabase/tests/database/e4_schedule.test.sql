-- e-4a-2 每日週報排程的資料庫測試（設計 A-135 AC-1、AC-2、INV-1、INV-2）
-- 規則：RPT-01、FLOW-03、TECH-02、TECH-03。跑法：supabase test db
-- 整個檔案在一個交易裡，最後 rollback；Vault 的值都是虛構的，測完不留下。
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- AC-1：排程存在、每天台灣 07:00（UTC 23:00）
select is((select schedule from cron.job where jobname = 'weekly-report-daily'), '0 23 * * *', '每日週報排程在 UTC 23:00（台灣 07:00）執行');

-- AC-1、INV-1：只呼叫 weekly-report 的 daily，不在 SQL 裡算任何東西
select matches((select command from cron.job where jobname = 'weekly-report-daily'), '/functions/v1/weekly-report', '呼叫 weekly-report 函式');
select matches((select command from cron.job where jobname = 'weekly-report-daily'), '"action":\s*"daily"', '動作是 daily');
select matches((select command from cron.job where jobname = 'weekly-report-daily'), 'x-cron-secret', '帶排程密鑰標頭');
select matches((select command from cron.job where jobname = 'weekly-report-daily'), 'Authorization', '帶 Authorization（函式沒有關 JWT 檢查）');
select doesnt_match((select command from cron.job where jobname = 'weekly-report-daily'), '(weekly_report_weekday|base_date|quotes|followup)', '排程不自己判斷產出日或讀業務資料');

-- INV-2：密鑰只從 Vault 讀，指令裡沒有任何值
select matches((select command from cron.job where jobname = 'weekly-report-daily'), 'vault\.decrypted_secrets', '密鑰從 Vault 讀');
select doesnt_match((select command from cron.job where jobname = 'weekly-report-daily'), '(https?://[A-Za-z0-9]|eyJ)', '指令裡沒有寫死網址或金鑰（防呆條件 like ''https://%'' 不算）');

-- 依 Vault 的狀態執行一次排程指令，回傳新排進 pg_net 佇列的請求數
create function pg_temp.run_job() returns bigint language plpgsql as $$
declare before bigint;
begin
  select count(*) into before from net.http_request_queue;
  execute (select command from cron.job where jobname = 'weekly-report-daily');
  return (select count(*) from net.http_request_queue) - before;
end $$;

-- AC-2、R-4：Vault 缺值時不發請求
-- 測試帳號不能直接改 vault.secrets，只能用 vault 的函式；本機與 CI 的 Vault 原本沒有這三個值
select is((select count(*) from vault.decrypted_secrets where name in ('project_url', 'anon_key', 'cron_secret')), 0::bigint, '前提：本機 Vault 沒有這三個值');
select is(pg_temp.run_job(), 0::bigint, 'Vault 什麼都沒有：不發請求');
select vault.create_secret('https://example.supabase.co', 'project_url') as url_secret_id \gset
select vault.create_secret('example-anon-key', 'anon_key');
select is(pg_temp.run_job(), 0::bigint, '缺 cron_secret：不發請求');

-- 三個值都在：發一個請求到 weekly-report，帶兩個標頭與 daily 動作
select vault.create_secret('example-cron-secret', 'cron_secret');
select is(pg_temp.run_job(), 1::bigint, '三個值都在：發出一個請求');
select is((select url from net.http_request_queue order by id desc limit 1), 'https://example.supabase.co/functions/v1/weekly-report', '請求網址是 weekly-report');
select is((select headers->>'x-cron-secret' from net.http_request_queue order by id desc limit 1), 'example-cron-secret', '排程密鑰來自 Vault');
select is((select headers->>'Authorization' from net.http_request_queue order by id desc limit 1), 'Bearer example-anon-key', '公開金鑰來自 Vault');
select is((select convert_from(body, 'UTF8')::jsonb from net.http_request_queue order by id desc limit 1), '{"action":"daily"}'::jsonb, '內容是 daily 動作');

-- 網址不是 https 也不發
select vault.update_secret(:'url_secret_id', 'http://example.test');
select is(pg_temp.run_job(), 0::bigint, '網址不是 https：不發請求');

select * from finish();
rollback;
