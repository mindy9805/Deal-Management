-- 步驟 9 收回信排程
-- 規則：EXT-01、TECH-02、TECH-03
-- 每 5 分鐘呼叫 reply-fetch 的排程入口；要不要收由函式照設定資料表的間隔決定（預設 60 分鐘），所以改間隔不用改排程。
-- 排程只「按門鈴」：逐家列公司、讀信、問 AI、回填都在函式裡做，這裡不碰業務資料（CORE-03）。
-- 標頭 x-action: scheduled 讓函式走排程分支；公司不從請求帶，由函式自己列（PERM-02）。
-- Vault：project_url、anon_key（既有 JWT 格式，供 Edge 閘道；函式沒有關 JWT 檢查）、cron_secret（與函式密鑰 CRON_SECRET 同值，和其他排程共用）。
-- 密鑰只從 Vault 讀，不寫進這裡（TECH-03）；缺任何一個值或網址不是 https 就不發請求。
-- pg_cron、pg_net 已由 20261218130100_step4_calendar_schedule.sql 建立。
select cron.schedule('reply-fetch-poll', '*/5 * * * *', $job$
  select net.http_post(
    url := rtrim(v.project_url, '/') || '/functions/v1/reply-fetch',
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
