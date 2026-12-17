-- 步驟 6-a：報價單資料——核准鎖定、寄出時帶入報價日、有效期限與單號、改版加 -Rn
-- 規則：APV-08、QUOTE-03、QUOTE-05、APV-01、PERM-02、PERM-03、CORE-01、CORE-05、NFR-01
-- 設計：A-098 R-5、R-7、P-2；鎖定時機照 A-101 的決定：核准後才鎖（APV-08 字面），草稿與送核中不鎖。
-- 6-b（存檔）、6-c（寄信後記錄）的函式之後另開新的 migration，不改這個檔。

-- ════════════════════════════════════════════════════════════════════
-- 1. 單號在同一家公司內不重複（QUOTE-05）；沒有單號的版本不受限制
-- ════════════════════════════════════════════════════════════════════
create unique index quotes_quote_no_unique
  on public.quotes (client_code, quote_no) where quote_no is not null;

-- ════════════════════════════════════════════════════════════════════
-- 2. 核准鎖定（APV-08，設計 P-2）：由資料庫擋，管理金鑰也一樣
-- ════════════════════════════════════════════════════════════════════

-- APV-08：已核准、已寄出、已作廢的版本，金額、試算結果（項目與範圍跟著它）、核准層級與摘要都不能改；
--         要改價只能開新版本（步驟 5 的 insert_calc_quote）。
--         狀態只能往前走：已核准 → 作廢（改價開新版本）或已寄出；已寄出、已作廢不能再改狀態。
--         這樣也擋住「先改回草稿再改金額」，以及作廢的版本沒有核准紀錄就變回已核准（SYS-INV-003）。
-- QUOTE-03、QUOTE-05（設計 R-7）：已寄出的版本，單號、報價日、有效期限不能再改；
--         原本是空的可以補一次（既有案件匯入後補有效期限，Eric 的 e-2f）。
create function app.lock_approved_quote() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.status in ('approved', 'sent', 'superseded') and new.status is distinct from old.status
    and not (old.status = 'approved' and new.status in ('superseded', 'sent')) then
    raise exception '這一版已核准、已寄出或已被取代，狀態不能改回（目前：%）', old.status using errcode = '55000';
  end if;

  if old.status in ('approved', 'sent', 'superseded')
    and (new.client_code, new.case_id, new.version_no, new.calc_result_id, new.price_net, new.tax, new.gross,
         new.margin, new.approval_level, new.below_floor_reason, new.summary, new.is_imported,
         new.imported_approval_text, new.created_by_person_id)
      is distinct from
        (old.client_code, old.case_id, old.version_no, old.calc_result_id, old.price_net, old.tax, old.gross,
         old.margin, old.approval_level, old.below_floor_reason, old.summary, old.is_imported,
         old.imported_approval_text, old.created_by_person_id) then
    raise exception '這一版已核准或已被取代，金額與內容不能再改；要改價請開新版本' using errcode = '55000';
  end if;

  if old.status = 'sent'
    and ((old.quote_no is not null and new.quote_no is distinct from old.quote_no)
      or (old.quote_date is not null and new.quote_date is distinct from old.quote_date)
      or (old.valid_until is not null and new.valid_until is distinct from old.valid_until)) then
    raise exception '已寄出的報價，單號、報價日與有效期限不能再改' using errcode = '55000';
  end if;
  return new;
end;
$$;
revoke all on function app.lock_approved_quote() from public, anon, authenticated, service_role;

create trigger quotes_lock_after_approval
  before update on public.quotes
  for each row execute function app.lock_approved_quote();

-- ════════════════════════════════════════════════════════════════════
-- 3. 按「寄出」的第一步：帶入報價日、有效期限與單號（QUOTE-03、QUOTE-05、APV-08；設計 R-7）
-- ════════════════════════════════════════════════════════════════════

-- QUOTE-03、APV-08：有效天數只讀這一版用的產業設定，「提醒設定」的 quote_valid_days，單位是日曆天。
--   這一版用的設定：試算結果記下的版本；匯入案件改價沒有試算結果時，用改價當時記在摘要的版本（A-101 決定），
--   最後才看案件的設定版本。三者都是這一版建立時就定好的，核准後不會變（APV-08）。
--   只採用同一家公司的設定（PERM-02）。找不到或不是正整數就擋下，不自己補（CORE-01）。
create function app.quote_valid_days(p_quote public.quotes, p_case public.cases) returns int
language plpgsql stable set search_path = ''
as $$
declare
  v_config_id uuid;
  v_text text;
begin
  select c.industry_config_id into v_config_id from public.calc_results c where c.id = p_quote.calc_result_id;
  if v_config_id is null and coalesce(p_quote.summary->>'industry_config_id', '')
       ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_config_id := (p_quote.summary->>'industry_config_id')::uuid;
  end if;
  v_config_id := coalesce(v_config_id, p_case.industry_config_id);

  select btrim(r->>'value') into v_text
    from public.industry_configs ic,
         jsonb_array_elements(case when jsonb_typeof(ic.content->'reminders') = 'array'
                                   then ic.content->'reminders' else '[]'::jsonb end) as r
    where ic.id = v_config_id and ic.client_code = p_quote.client_code and r->>'code' = 'quote_valid_days'
    limit 1;
  if v_text is null or v_text !~ '^[0-9]{1,4}$' or v_text::int <= 0 then
    raise exception '產業設定沒有正確的報價有效天數（提醒設定 quote_valid_days），不能寄出' using errcode = '22023';
  end if;
  return v_text::int;
end;
$$;
revoke all on function app.quote_valid_days(public.quotes, public.cases) from public, anon, authenticated, service_role;

-- QUOTE-05（設計 R-7、Q-098-2）：單號＝Q-<試用客戶代碼>-<報價日 YYMMDD>-<兩碼流水>。
--   -R 的次數＝這個案子比這一版早、曾經核准完成的版本數：
--     已寄出（含匯入的已寄出），或 quotes 的異動紀錄曾經是 approved（含核准後被改價作廢的；
--     狀態改成 approved 寫 status，直接新增成 approved 寫 create）。
--     被退回、或還沒核准就改價的版本不算。
--   原單號＝這個案子第一次寄出的單號去掉 -R；還沒寄出過就這次產生一個新的。
--   流水號：同一家、同一天已用過的單號（含匯入的、含 -R 版，-R 版和原單號共用流水號）取下一號。
create function app.next_quote_no(p_quote public.quotes, p_client_code text, p_day date) returns text
language plpgsql set search_path = ''
as $$
declare
  v_times int;
  v_origin text;
  v_prefix text := 'Q-' || p_client_code || '-' || to_char(p_day, 'YYMMDD') || '-';
  v_serial int;
begin
  select count(*) into v_times from public.quotes q
    where q.case_id = p_quote.case_id and q.version_no < p_quote.version_no
      and (q.status = 'sent'
        or exists (select 1 from public.audit_logs a
                   where a.entity = 'quotes' and a.entity_id = q.id and a.action in ('create', 'status')
                     and a.to_value = 'approved'));

  select regexp_replace(q.quote_no, '-R[0-9]+$', '') into v_origin from public.quotes q
    where q.case_id = p_quote.case_id and q.version_no < p_quote.version_no
      and q.status = 'sent' and q.quote_no is not null
    order by q.version_no
    limit 1;

  if v_origin is null then
    -- 同一家同時按寄出時，一個一個取號，不會拿到同一號
    perform pg_advisory_xact_lock(hashtextextended('quote_no:' || p_client_code, 0));
    select coalesce(max(substr(q.quote_no, length(v_prefix) + 1, 2)::int), 0) + 1 into v_serial
      from public.quotes q
      where q.client_code = p_client_code and q.id <> p_quote.id
        and left(q.quote_no, length(v_prefix)) = v_prefix
        and substr(q.quote_no, length(v_prefix) + 1) ~ '^[0-9]{2}(-R[0-9]+)?$';
    if v_serial > 99 then
      raise exception '今天的報價單號已經用完（一天最多 99 號）' using errcode = '54000';
    end if;
    v_origin := v_prefix || lpad(v_serial::text, 2, '0');
  end if;

  return v_origin || case when v_times > 0 then '-R' || v_times else '' end;
end;
$$;
revoke all on function app.next_quote_no(public.quotes, text, date) from public, anon, authenticated, service_role;

-- APV-01、PERM-02、PERM-03：只有這個案件的在職負責業務（業務或擔任負責業務的業務主管）能按；
--   這一版要是已核准、還沒寄出。先鎖案件再鎖報價（和送核、核准、改價同一個順序）。
-- CORE-05、QUOTE-03：報價日＝基準日（業務按寄出那天），有效期限＝報價日＋有效天數。
-- 設計 R-7：同一天重按（上次沒寄成）沿用已寫好的三個欄位；換了一天才按，三個欄位重新產生。
-- 寄信、存檔在 6-b、6-c；這個函式不改狀態。
create function public.prepare_quote_send(p_quote_id uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_person uuid := app.current_person_id();
  v_quote public.quotes;
  v_case public.cases;
  v_today date;
  v_days int;
  v_no text;
begin
  if v_person is null then
    raise exception '沒有身分，不能寄出' using errcode = '42501';
  end if;
  v_quote := app.lock_quote(p_quote_id);
  select * into v_case from public.cases where id = v_quote.case_id;
  if v_case.owner_person_id is distinct from v_person
    or coalesce(app.current_system_role(), '') not in ('sales', 'manager') then
    raise exception '只有這個案件的負責業務可以寄出' using errcode = '42501';
  end if;
  perform 1 from public.people where id = v_person and active;
  if not found then
    raise exception '只有在職的負責業務可以寄出' using errcode = '42501';
  end if;

  if v_quote.status = 'superseded' then
    raise exception '這一版已被新版本取代，請重新整理' using errcode = '40001';
  elsif v_quote.status = 'sent' then
    raise exception '這一版已經寄出了' using errcode = '55000';
  elsif v_quote.status is distinct from 'approved' then
    raise exception '這一版還沒有核准完成，不能寄出（狀態：%）', v_quote.status using errcode = '55000';
  end if;

  select s.base_date into v_today from public.system_settings s where s.id = 1;
  if v_today is null then
    raise exception '系統沒有設定基準日' using errcode = '22023';
  end if;
  v_days := app.quote_valid_days(v_quote, v_case);

  if v_quote.quote_no is not null and v_quote.quote_date = v_today and v_quote.valid_until is not null then
    return jsonb_build_object('quote_id', p_quote_id, 'quote_no', v_quote.quote_no, 'quote_date', v_quote.quote_date,
      'valid_until', v_quote.valid_until, 'valid_days', v_days, 'reused', true);
  end if;

  v_no := app.next_quote_no(v_quote, v_case.client_code, v_today);
  update public.quotes
    set quote_no = v_no, quote_date = v_today, valid_until = v_today + v_days
    where id = p_quote_id;
  return jsonb_build_object('quote_id', p_quote_id, 'quote_no', v_no, 'quote_date', v_today,
    'valid_until', v_today + v_days, 'valid_days', v_days, 'reused', false);
end;
$$;
revoke all on function public.prepare_quote_send(uuid) from public, anon;
grant execute on function public.prepare_quote_send(uuid) to authenticated;
