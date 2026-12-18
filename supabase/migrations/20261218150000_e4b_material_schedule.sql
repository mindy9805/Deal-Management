-- e-4b-2 每日素材補跑排程（設計 A-142 R-1、R-2、INV-1、INV-2）
-- 規則：INT-11、TECH-02、TECH-03
-- 每天台灣 06:30（UTC 22:30，比 07:00 的週報早半小時，素材先處理完週報才看得到新資料）呼叫 material-import 的排程入口。
-- 排程只「按門鈴」：逐家列公司、拿鎖、問 AI、歸戶都在函式裡做，這裡不碰業務資料（INV-1、CORE-03）。
-- 標頭 x-action: scheduled 讓函式走排程分支；公司不從請求帶，由函式自己列（PERM-02）。
-- Vault：project_url、anon_key（既有 JWT 格式，供 Edge 閘道；函式沒有關 JWT 檢查）、cron_secret（與函式密鑰 CRON_SECRET 同值，和週報排程共用）。
-- 密鑰只從 Vault 讀，不寫進這裡（INV-2、TECH-03）；缺任何一個值或網址不是 https 就不發請求。
-- pg_cron、pg_net 已由 20261218130100_step4_calendar_schedule.sql 建立。
select cron.schedule('material-import-daily', '30 22 * * *', $job$
  select net.http_post(
    url := rtrim(v.project_url, '/') || '/functions/v1/material-import',
    headers := jsonb_build_object(
      'Content-Type', 'application/json', 'Authorization', 'Bearer ' || v.anon_key,
      'x-cron-secret', v.cron_secret, 'x-action', 'scheduled'
    ),
    body := '{}'::jsonb,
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
