-- e-2f：匯入的舊報價補上有效期限、案件記下設定版本
-- 規則：QUOTE-03、QUOTE-04、STG-05、CORE-01、CORE-03、PERM-02、NFR-01
-- 設計：.agentflow/artifacts/A-154/design.md（接上 e2_legacy_import 第 52 行的 TODO e-2f）
--
-- 只加不改：已合併的 migration 不動，import_legacy_cases() 內容不變。
-- 追問到期日不補：due_date 空的時候，W01、週報本來就用寄出日加工作天即時算（FUP-04）。

-- ════════════════════════════════════════════════════════════════════
-- 1. 這家公司生效的設定版本（CORE-01、PERM-02）
--    找法和開新案的 app.open_case() 相同：clients.config_file 去掉 .xlsx，
--    對到同一家、生效中的那一份。找不到回空值。
-- ════════════════════════════════════════════════════════════════════
create function app.active_config_id(p_client_code text) returns uuid
language sql stable set search_path = ''
as $$
  select i.id from public.industry_configs i join public.clients k on k.code = i.client_code
  where i.client_code = p_client_code and i.status = 'active'
    and i.config_name = regexp_replace(k.config_file, '\.xlsx$', '', 'i')
$$;
revoke all on function app.active_config_id(text) from public, anon, authenticated, service_role;

-- ════════════════════════════════════════════════════════════════════
-- 2. 匯入報價的有效期限（QUOTE-03）：報價日＋quote_valid_days（日曆天）
--    天數用正常寄出的同一個函式 app.quote_valid_days()（CORE-03）。
--    只算已寄出、有報價日的；設定找不到或天數不對就回空值，不擋匯入，
--    週報照舊列「報價沒有有效期限」，不自己猜日期。
-- ════════════════════════════════════════════════════════════════════
create function app.imported_valid_until(p_quote public.quotes, p_case public.cases) returns date
language plpgsql stable set search_path = ''
as $$
begin
  if not p_quote.is_imported or p_quote.status <> 'sent' or p_quote.quote_date is null then
    return null;
  end if;
  return p_quote.quote_date + app.quote_valid_days(p_quote, p_case);
exception when sqlstate '22023' then
  return null;
end;
$$;
revoke all on function app.imported_valid_until(public.quotes, public.cases) from public, anon, authenticated, service_role;

-- ════════════════════════════════════════════════════════════════════
-- 3. 匯入時自動補（只處理 is_imported 的資料，只補空值）
-- ════════════════════════════════════════════════════════════════════
create function app.fill_imported_case_config() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.is_imported and new.industry_config_id is null then
    new.industry_config_id := app.active_config_id(new.client_code);
  end if;
  return new;
end;
$$;
revoke all on function app.fill_imported_case_config() from public, anon, authenticated, service_role;

create trigger cases_fill_imported_config
  before insert on public.cases
  for each row execute function app.fill_imported_case_config();

create function app.fill_imported_valid_until() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_case public.cases;
begin
  if new.is_imported and new.valid_until is null then
    select * into v_case from public.cases c where c.id = new.case_id and c.client_code = new.client_code;
    new.valid_until := app.imported_valid_until(new, v_case);
  end if;
  return new;
end;
$$;
revoke all on function app.fill_imported_valid_until() from public, anon, authenticated, service_role;

create trigger quotes_fill_imported_valid_until
  before insert on public.quotes
  for each row execute function app.fill_imported_valid_until();

-- ════════════════════════════════════════════════════════════════════
-- 4. 已經匯入的資料補一次（雲端 2026-12-16 匯入的 15 件）
--    同樣只補空值、只動匯入資料；重跑什麼都不改。回傳補了幾筆。
--    已寄出報價的有效期限原本是空的可以補一次（app.lock_approved_quote()，R-7）。
-- ════════════════════════════════════════════════════════════════════
create function app.fill_imported_quote_validity() returns jsonb
language plpgsql set search_path = ''
as $$
declare
  v_cases int;
  v_quotes int;
begin
  update public.cases c set industry_config_id = app.active_config_id(c.client_code)
  where c.is_imported and c.industry_config_id is null and app.active_config_id(c.client_code) is not null;
  get diagnostics v_cases = row_count;

  update public.quotes q set valid_until = app.imported_valid_until(q, c)
  from public.cases c
  where c.id = q.case_id and c.client_code = q.client_code
    and q.is_imported and q.valid_until is null and app.imported_valid_until(q, c) is not null;
  get diagnostics v_quotes = row_count;

  return jsonb_build_object('cases', v_cases, 'quotes', v_quotes);
end;
$$;
revoke all on function app.fill_imported_quote_validity() from public, anon, authenticated, service_role;

select app.fill_imported_quote_validity();
