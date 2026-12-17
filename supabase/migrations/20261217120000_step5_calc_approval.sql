-- CALC-06、CALC-07、CALC-09、CORE-04、QUOTE-02、APV-05、PERM-02、REQ-11
alter table public.calc_results add column summary jsonb;
alter table public.quotes
  add column summary jsonb,
  add column submitted_at timestamptz,
  add column submitted_by_person_id uuid references public.people (id),
  drop constraint quotes_status_check,
  add constraint quotes_status_check
    check (status in ('draft', 'submitted', 'approved', 'rejected', 'sent', 'superseded'));

-- PERM-02、APV-05：鎖案件後再驗權限、鎖報價。試算和改價共用這個鎖定順序。
create function app.lock_calc_case(p_actor uuid, p_case_id uuid) returns public.cases
language plpgsql set search_path = ''
as $$
declare
  v_case public.cases;
begin
  select * into v_case from public.cases where id = p_case_id for update;
  if v_case.id is null or v_case.owner_person_id is distinct from p_actor then
    raise exception '只有案件的負責業務可以操作' using errcode = '42501';
  end if;
  perform 1 from public.people
    where id = p_actor and client_code = v_case.client_code and active and system_role in ('sales', 'manager')
    for share;
  if not found then
    raise exception '只有案件的在職負責業務可以操作' using errcode = '42501';
  end if;
  perform 1 from public.quotes
    where case_id = p_case_id and status in ('draft', 'submitted', 'approved', 'rejected')
    order by version_no for update;
  return v_case;
end;
$$;
revoke all on function app.lock_calc_case(uuid, uuid) from public, anon, authenticated, service_role;

-- CALC-07、CORE-04、APV-05：在同一個交易裡作廢舊版並新增草稿。已寄出的報價保留。
create function app.insert_calc_quote(p_case public.cases, p_actor uuid, p_calc_id uuid, p_quote jsonb)
returns uuid
language plpgsql set search_path = ''
as $$
declare
  v_quote_id uuid;
  v_version int;
  v_price bigint := (p_quote->>'price_net')::bigint;
  v_floor bigint := (p_quote->'summary'->>'floor_price')::bigint;
  v_reason text := nullif(btrim(p_quote->>'below_floor_reason'), '');
begin
  if v_price is null or v_price <= 0 or v_floor is null then
    raise exception '報價或底價無效' using errcode = '22023';
  end if;
  if v_price < v_floor and (v_reason is null or v_reason !~ '[^[:space:]]') then
    raise exception '報價低於底價，請填寫一句理由' using errcode = '22023';
  end if;

  select coalesce(max(version_no), 0) + 1 into v_version from public.quotes where case_id = p_case.id;
  update public.quotes set status = 'superseded'
    where case_id = p_case.id and status in ('draft', 'submitted', 'approved', 'rejected');
  insert into public.quotes
    (client_code, case_id, version_no, calc_result_id, price_net, tax, gross, margin,
     below_floor_reason, created_by_person_id, summary)
  values
    (p_case.client_code, p_case.id, v_version, p_calc_id, v_price,
     (p_quote->>'tax')::bigint, (p_quote->>'gross')::bigint, (p_quote->>'margin')::numeric,
     case when v_price < v_floor then v_reason end, p_actor, p_quote->'summary')
  returning id into v_quote_id;
  return v_quote_id;
end;
$$;
revoke all on function app.insert_calc_quote(public.cases, uuid, uuid, jsonb) from public, anon, authenticated, service_role;

-- REQ-11、CALC-09、QUOTE-02：以最新確認的需求單存試算。失敗只留輸入與錯誤。
create function public.save_calc_run(p_actor uuid, p_case_id uuid, p_calc jsonb, p_quote jsonb, p_advance_stage boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_case public.cases := app.lock_calc_case(p_actor, p_case_id);
  v_req public.requirement_versions;
  v_calc_id uuid;
  v_latest_calc uuid;
  v_latest_quote uuid;
  v_quote_id uuid;
  v_status text := p_calc->>'status';
  v_ok boolean := v_status = 'ok';
  v_inputs jsonb := p_calc->'inputs';
  v_config_id uuid := (p_calc->>'industry_config_id')::uuid;
begin
  select * into v_req from public.requirement_versions
    where case_id = p_case_id order by version_no desc limit 1 for update;
  if v_req.status is distinct from 'confirmed'
    or v_req.id is distinct from (p_calc->>'requirement_version_id')::uuid
    or v_req.field_values is distinct from v_inputs->'field_values'
    or (coalesce(v_req.industry_config_id, v_case.industry_config_id) is not null
        and coalesce(v_req.industry_config_id, v_case.industry_config_id) is distinct from v_config_id) then
    raise exception '需求單或設定版本已更新，請重新試算' using errcode = '40001';
  end if;

  select id into v_latest_calc from public.calc_results
    where case_id = p_case_id order by created_at desc, id desc limit 1;
  select id into v_latest_quote from public.quotes where case_id = p_case_id order by version_no desc limit 1;
  if v_latest_calc is distinct from (p_calc->>'expected_calc_id')::uuid
    or v_latest_quote is distinct from (p_calc->>'expected_quote_id')::uuid then
    raise exception '試算或報價已有更新，請重新整理' using errcode = '40001';
  end if;
  if v_status is null or v_status not in ('ok', 'failed') or (v_ok and p_quote is null) then
    raise exception '沒有可儲存的試算結果' using errcode = '22023';
  end if;

  insert into public.calc_results
    (client_code, case_id, requirement_version_id, industry_config_id, base_date, status, inputs, derived,
     items, cost, mgmt_fee, suggested_price, floor_price, gross, margin, summary, error, created_at)
  values
    (v_case.client_code, p_case_id, v_req.id, v_config_id, (p_calc->>'base_date')::date, v_status,
     jsonb_build_object('field_values', v_req.field_values, 'manual_items', coalesce(v_inputs->'manual_items', '[]'::jsonb),
       'run_by_person_id', p_actor) || case when v_ok then jsonb_build_object('used_fields', v_inputs->'used_fields') else '{}'::jsonb end,
     case when v_ok then p_calc->'derived' end,
     case when v_ok then p_calc->'items' end,
     case when v_ok then (p_calc->>'cost')::bigint end,
     case when v_ok then (p_calc->>'mgmt_fee')::bigint end,
     case when v_ok then (p_calc->>'suggested_price')::bigint end,
     case when v_ok then (p_calc->>'floor_price')::bigint end,
     case when v_ok then (p_calc->>'gross')::bigint end,
     case when v_ok then (p_calc->>'margin')::numeric end,
     case when v_ok then p_calc->'summary' end,
     case when not v_ok then p_calc->'error' end,
     clock_timestamp())
  returning id into v_calc_id;

  if v_ok then
    v_quote_id := app.insert_calc_quote(v_case, p_actor, v_calc_id, p_quote);
  else
    update public.quotes set status = 'superseded'
      where case_id = p_case_id and status in ('draft', 'submitted', 'rejected');
  end if;
  -- STG-01：保留 RPC 的階段參數，提案轉換由 5-c 接上。
  return jsonb_strip_nulls(jsonb_build_object(
    'status', v_status, 'calc_result_id', v_calc_id, 'quote_id', v_quote_id, 'stage_changed', false));
end;
$$;
revoke all on function public.save_calc_run(uuid, uuid, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.save_calc_run(uuid, uuid, jsonb, jsonb, boolean) to service_role;

-- CALC-07、REQ-11：改價前確認基礎版本仍是當前版本。匯入案件可用追蹤表原始報價。
create function public.save_quote_version(p_actor uuid, p_case_id uuid, p_quote jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_case public.cases := app.lock_calc_case(p_actor, p_case_id);
  v_req public.requirement_versions;
  v_calc public.calc_results;
  v_previous public.quotes;
begin
  select * into v_req from public.requirement_versions
    where case_id = p_case_id order by version_no desc limit 1 for update;
  select * into v_calc from public.calc_results
    where case_id = p_case_id order by created_at desc, id desc limit 1;
  select * into v_previous from public.quotes where case_id = p_case_id order by version_no desc limit 1;

  if v_previous.id is distinct from (p_quote->>'expected_quote_id')::uuid
    or v_calc.id is distinct from (p_quote->>'calc_result_id')::uuid
    or v_req.id is distinct from (p_quote->>'expected_requirement_id')::uuid
    or (v_req.id is not null and v_req.status is distinct from 'confirmed') then
    raise exception '試算、報價或需求單已有更新，請重新整理' using errcode = '40001';
  end if;

  if v_calc.id is not null then
    if v_calc.status is distinct from 'ok' or v_calc.requirement_version_id is distinct from v_req.id
      or v_calc.inputs->'field_values' is distinct from v_req.field_values then
      raise exception '需求單或試算已更新，請先重新試算' using errcode = '40001';
    end if;
  elsif not (v_case.is_imported and v_previous.id is not null
    and (v_previous.is_imported or coalesce(v_previous.summary->>'base' = 'imported', false))) then
    raise exception '請先完成試算或確認已有匯入報價' using errcode = '40001';
  end if;

  return jsonb_build_object('quote_id', app.insert_calc_quote(v_case, p_actor, v_calc.id, p_quote));
end;
$$;
revoke all on function public.save_quote_version(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_quote_version(uuid, uuid, jsonb) to service_role;
