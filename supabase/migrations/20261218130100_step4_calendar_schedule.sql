-- FUP-05、TECH-03：日曆只由後端更新。同一年度重跑只更新有異動的日期。
create function public.import_followup_holidays(p_rows jsonb, p_imported_at timestamptz)
returns void language sql security invoker set search_path = ''
as $$
  insert into public.holidays as h (date, weekday, is_holiday, note, source_year, imported_at)
  select date, weekday, is_holiday, note, source_year, p_imported_at
  from jsonb_to_recordset(p_rows) as r(date date, weekday text, is_holiday smallint, note text, source_year int)
  on conflict (date) do update set
    weekday = excluded.weekday, is_holiday = excluded.is_holiday, note = excluded.note,
    source_year = excluded.source_year, imported_at = excluded.imported_at
  where (h.weekday, h.is_holiday, h.note, h.source_year) is distinct from
    (excluded.weekday, excluded.is_holiday, excluded.note, excluded.source_year);
$$;
revoke all on function public.import_followup_holidays(jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.import_followup_holidays(jsonb, timestamptz) to service_role;

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- 每週一台灣時間 10:00 檢查本年度和下一年度，下一年未公布時下週再試。
-- Vault：project_url、anon_key（既有 JWT 格式，供 Edge 閘道）、followup_calendar_secret（與 Edge Function 同值）。
-- 缺設定時不排出 HTTP 請求；本機可用單年匯入入口驗證。
select cron.schedule('followup-calendar-update', '0 2 * * 1', $job$
  select net.http_post(
    url := rtrim(v.project_url, '/') || '/functions/v1/followup-calendar',
    headers := jsonb_build_object(
      'Content-Type', 'application/json', 'Authorization', 'Bearer ' || v.anon_key, 'x-cron-secret', v.followup_calendar_secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 45000
  )
  from (
    select
      max(decrypted_secret) filter (where name = 'project_url') as project_url,
      max(decrypted_secret) filter (where name = 'anon_key') as anon_key,
      max(decrypted_secret) filter (where name = 'followup_calendar_secret') as followup_calendar_secret
    from vault.decrypted_secrets
    where name in ('project_url', 'anon_key', 'followup_calendar_secret')
  ) v
  where v.project_url like 'https://%' and nullif(v.anon_key, '') is not null and nullif(v.followup_calendar_secret, '') is not null
$job$);
