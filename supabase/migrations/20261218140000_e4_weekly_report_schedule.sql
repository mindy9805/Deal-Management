-- e-4a-2 每日週報排程（設計 A-135 R-1、R-2、R-4、INV-1、INV-2）
-- 規則：RPT-01、FLOW-03、FUP-04、QUOTE-03、QUOTE-04、STG-04、TECH-02、TECH-03
-- 每天台灣 07:00（UTC 23:00）呼叫 weekly-report 的 daily：每天檢查報價與追問、基準日是產出日才產出並寄出週報。
-- 排程只「按門鈴」：判斷產出日、算件數、寄信都在函式裡做，這裡不碰業務資料（INV-1、CORE-03）。
-- Vault：project_url、anon_key（既有 JWT 格式，供 Edge 閘道；函式沒有關 JWT 檢查）、cron_secret（與函式密鑰 CRON_SECRET 同值，docs/寄信出口.md）。
-- 密鑰只從 Vault 讀，不寫進這裡（INV-2、TECH-03）；缺任何一個值或網址不是 https 就不發請求（R-4）。
-- pg_cron、pg_net 已由 20261218130100_step4_calendar_schedule.sql 建立。
select cron.schedule('weekly-report-daily', '0 23 * * *', $job$
  select net.http_post(
    url := rtrim(v.project_url, '/') || '/functions/v1/weekly-report',
    headers := jsonb_build_object(
      'Content-Type', 'application/json', 'Authorization', 'Bearer ' || v.anon_key, 'x-cron-secret', v.cron_secret
    ),
    body := '{"action":"daily"}'::jsonb,
    timeout_milliseconds := 145000
  )
  from (
    select
      max(decrypted_secret) filter (where name = 'project_url') as project_url,
      max(decrypted_secret) filter (where name = 'anon_key') as anon_key,
      max(decrypted_secret) filter (where name = 'cron_secret') as cron_secret
    from vault.decrypted_secrets
    where name in ('project_url', 'anon_key', 'cron_secret')
  ) v
  where v.project_url like 'https://%' and nullif(v.anon_key, '') is not null and nullif(v.cron_secret, '') is not null
$job$);
