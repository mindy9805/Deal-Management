-- 步驟 5-c：核准層級、送核、核准與退回、代核、自動進到提案
-- 規則：APV-01～APV-06、CORE-02、STG-01、REQ-11、PERM-02、DEMO-02、TECH-02
-- 設計：A-067 R-11～R-15、狀態轉換（報價版本）、INV-4～INV-6
-- 20261217120000_step5_calc_approval.sql 已在 PR #25 合併，不改它；
-- 這裡用 create or replace 覆蓋其中的 app.insert_calc_quote 與 public.save_calc_run（參數不變）。

-- ════════════════════════════════════════════════════════════════════
-- 1. 新報價版本記下後端判定的核准層級（APV-02、APV-05）
-- ════════════════════════════════════════════════════════════════════

-- CALC-07、CORE-04、APV-05：在同一個交易裡作廢舊版並新增草稿。已寄出的報價保留。
-- APV-02：approval_level 由後端函式 calc 用 levelOf 判定；只接受兩種值，空的版本之後不能送核。
create or replace function app.insert_calc_quote(p_case public.cases, p_actor uuid, p_calc_id uuid, p_quote jsonb)
returns uuid
language plpgsql set search_path = ''
as $$
declare
  v_quote_id uuid;
  v_version int;
  v_price bigint := (p_quote->>'price_net')::bigint;
  v_floor bigint := (p_quote->'summary'->>'floor_price')::bigint;
  v_reason text := nullif(btrim(p_quote->>'below_floor_reason'), '');
  v_level text := p_quote->>'approval_level';
begin
  if v_price is null or v_price <= 0 or v_floor is null then
    raise exception '報價或底價無效' using errcode = '22023';
  end if;
  if v_price < v_floor and (v_reason is null or v_reason !~ '[^[:space:]]') then
    raise exception '報價低於底價，請填寫一句理由' using errcode = '22023';
  end if;
  if v_level is not null and v_level not in ('manager', 'manager_gm') then
    raise exception '核准層級只能是 manager 或 manager_gm' using errcode = '22023';
  end if;

  select coalesce(max(version_no), 0) + 1 into v_version from public.quotes where case_id = p_case.id;
  update public.quotes set status = 'superseded'
    where case_id = p_case.id and status in ('draft', 'submitted', 'approved', 'rejected');
  insert into public.quotes
    (client_code, case_id, version_no, calc_result_id, price_net, tax, gross, margin,
     below_floor_reason, approval_level, created_by_person_id, summary)
  values
    (p_case.client_code, p_case.id, v_version, p_calc_id, v_price,
     (p_quote->>'tax')::bigint, (p_quote->>'gross')::bigint, (p_quote->>'margin')::numeric,
     case when v_price < v_floor then v_reason end, v_level, p_actor, p_quote->'summary')
  returning id into v_quote_id;
  return v_quote_id;
end;
$$;
revoke all on function app.insert_calc_quote(public.cases, uuid, uuid, jsonb) from public, anon, authenticated, service_role;

-- ════════════════════════════════════════════════════════════════════
-- 2. 試算成功且是線索 → 自動從可行性評估進到提案（STG-01）
-- ════════════════════════════════════════════════════════════════════

-- REQ-11、CALC-09、QUOTE-02：以最新確認的需求單存試算。失敗只留輸入與錯誤。（內容同 20261217120000，只加 STG-01 那段）
-- STG-01（設計 R-15、Q-067-8）：試算成功、需求單已確認、lead_status 是 lead（三要素與必填都齊＝線索）、
-- 案子還在可行性評估 → 改成提案。異動紀錄由 cases 的觸發器寫，用管理金鑰執行，所以操作人是系統。
-- 試算失敗、待補資料、已在提案以後都不動，也不會倒退。
create or replace function public.save_calc_run(p_actor uuid, p_case_id uuid, p_calc jsonb, p_quote jsonb, p_advance_stage boolean)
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
  v_stage_changed boolean := false;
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

  -- STG-01：案件已在 lock_calc_case 鎖住，這裡讀到的階段是最新的
  if v_ok and coalesce(p_advance_stage, false) and v_req.lead_status = 'lead' and v_case.stage = '可行性評估' then
    update public.cases set stage = '提案' where id = p_case_id;
    v_stage_changed := true;
  end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'status', v_status, 'calc_result_id', v_calc_id, 'quote_id', v_quote_id, 'stage_changed', v_stage_changed));
end;
$$;
revoke all on function public.save_calc_run(uuid, uuid, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.save_calc_run(uuid, uuid, jsonb, jsonb, boolean) to service_role;

-- ════════════════════════════════════════════════════════════════════
-- 3. 送核與核准共用的檢查（只給下面兩個函式用）
-- ════════════════════════════════════════════════════════════════════

-- PERM-02、APV-05：找出目前身分公司裡的這一版報價，照存檔函式的順序先鎖案件、再鎖報價，之後才檢查狀態。
-- 這樣主管核准和業務改價同時發生時，不會核准到剛被作廢的版本。
create function app.lock_quote(p_quote_id uuid) returns public.quotes
language plpgsql set search_path = ''
as $$
declare
  v_case_id uuid;
  v_quote public.quotes;
begin
  select case_id into v_case_id from public.quotes
    where id = p_quote_id and client_code = app.current_client_code();
  if v_case_id is null then
    raise exception '找不到這一版報價，或不是你公司的報價' using errcode = '42501';
  end if;
  perform 1 from public.cases where id = v_case_id for update;
  select * into v_quote from public.quotes where id = p_quote_id for update;
  return v_quote;
end;
$$;
revoke all on function app.lock_quote(uuid) from public, anon, authenticated, service_role;

-- REQ-11（設計 R-7）：報價對應的需求單仍是最新且已確認，內容和試算時一樣。
-- APV-02（設計 R-11）：核准層級要存在。
--   送核時（p_at_submit）另外檢查門檻和算的時候一樣、層級和這一版的含稅、毛利率對得上；
--   核准時不重查門檻，照送核當時的層級走（設計 submit_quote；Q-090-1 選 B，devlog A-092）。
--   毛利率存的是截到 20 位小數（往 0 取整）的值，門檻最多 20 位小數時，和用分數比的結果相同。
create function app.check_quote_ready(p_quote public.quotes, p_at_submit boolean) returns void
language plpgsql set search_path = ''
as $$
declare
  v_req public.requirement_versions;
  v_calc public.calc_results;
  v_th public.approval_thresholds;
  v_need_gm boolean;
  v_expected text;
begin
  select * into v_req from public.requirement_versions
    where case_id = p_quote.case_id order by version_no desc limit 1 for share;
  if p_quote.calc_result_id is not null then
    select * into v_calc from public.calc_results where id = p_quote.calc_result_id;
    if v_req.id is null or v_req.status is distinct from 'confirmed'
      or v_calc.requirement_version_id is distinct from v_req.id
      or v_calc.inputs->'field_values' is distinct from v_req.field_values then
      raise exception '需求單已更新或還沒確認，這一版不能送核或核准，請重新試算' using errcode = '40001';
    end if;
  elsif v_req.id is not null and v_req.status is distinct from 'confirmed' then
    raise exception '需求單還沒確認，這一版不能送核或核准' using errcode = '40001';
  end if;

  if p_quote.approval_level is null or p_quote.gross is null or p_quote.margin is null then
    raise exception '這一版還沒有核准層級，請先重新試算或改價' using errcode = '22023';
  end if;
  if not p_at_submit then
    return;
  end if;
  select * into v_th from public.approval_thresholds where client_code = p_quote.client_code;
  if v_th.client_code is null
    or (p_quote.summary->'thresholds'->>'margin_min')::numeric is distinct from v_th.margin_min
    or (p_quote.summary->'thresholds'->>'gross_limit')::bigint is distinct from v_th.gross_limit then
    raise exception '核准門檻已調整，請重新試算或改價後再送核' using errcode = '40001';
  end if;
  v_need_gm := p_quote.gross >= v_th.gross_limit or p_quote.margin < v_th.margin_min;
  v_expected := case when v_need_gm then 'manager_gm' else 'manager' end;
  if p_quote.approval_level is distinct from v_expected then
    raise exception '核准層級和這一版的金額對不上，請重新試算' using errcode = '22023';
  end if;
end;
$$;
revoke all on function app.check_quote_ready(public.quotes, boolean) from public, anon, authenticated, service_role;

-- ════════════════════════════════════════════════════════════════════
-- 4. 送核（APV-01、設計 R-12）
-- ════════════════════════════════════════════════════════════════════

-- 只有這個案件的在職負責業務能送核；這一版要是草稿或被退回的版本。
-- 改成送核中並記下送核時間：「這一輪」從這時開始，上一輪的核准不算。核准紀錄在有人決定時才寫入。
create function public.submit_quote(p_quote_id uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_person uuid := app.current_person_id();
  v_quote public.quotes;
  v_owner uuid;
begin
  if v_person is null then
    raise exception '沒有身分，不能送核' using errcode = '42501';
  end if;
  v_quote := app.lock_quote(p_quote_id);
  select owner_person_id into v_owner from public.cases where id = v_quote.case_id;
  -- PERM-03、CORE-02：負責業務可能是業務或業務主管；總經理不當負責業務
  if v_owner is distinct from v_person or app.current_system_role() not in ('sales', 'manager') then
    raise exception '只有這個案件的負責業務可以送核' using errcode = '42501';
  end if;
  if v_quote.status = 'superseded' then
    raise exception '這一版已被新版本取代，請重新整理' using errcode = '40001';
  elsif v_quote.status not in ('draft', 'rejected') then
    raise exception '這一版目前不能送核（狀態：%）', v_quote.status using errcode = '55000';
  end if;
  perform app.check_quote_ready(v_quote, true);

  update public.quotes
    set status = 'submitted', submitted_at = clock_timestamp(), submitted_by_person_id = v_person
    where id = p_quote_id;
  return jsonb_build_object('quote_id', p_quote_id, 'status', 'submitted');
end;
$$;
revoke all on function public.submit_quote(uuid) from public, anon;
grant execute on function public.submit_quote(uuid) to authenticated;

-- ════════════════════════════════════════════════════════════════════
-- 5. 核准與退回（APV-01、APV-06、CORE-02、設計 R-12、R-14）
-- ════════════════════════════════════════════════════════════════════

-- 核准人＝目前身分（展示帳號是切換後的人員），對照人員名單的角色；同時記下登入帳號與信箱（APV-06）。
-- 業務主管：處理主管關（含自己負責的案子，CORE-02）；主管關已核後再按被拒，等總經理。
-- 總經理：主管關已核 → 處理總經理關；主管關未決 → 代核（主管關的核准人是總經理）。
--   代核時這一版也要總經理 → 一次核准兩關，同一時間寫兩筆。
-- 任一人退回（要原因）→ 退回業務；需求單改回待確認之後仍可退回。需要的關都核准 → 已核准。
-- 送核後門檻改了：照送核當時的層級核准（APV-02；Q-090-1 選 B）。
-- 只算這一輪（送核時間之後）的紀錄。
create function public.decide_quote(p_quote_id uuid, p_decision text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_person uuid := app.current_person_id();
  v_role text := app.current_system_role();
  v_reason text := nullif(btrim(p_reason), '');
  v_quote public.quotes;
  v_manager_done boolean;
  v_gm_done boolean;
  v_steps text[];
  v_status text;
  v_now timestamptz;
begin
  if v_person is null then
    raise exception '沒有身分，不能核准' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approved', 'rejected') then
    raise exception '請選「核准」或「退回」' using errcode = '22023';
  end if;
  if p_decision = 'rejected' and (v_reason is null or v_reason !~ '[^[:space:]]') then
    raise exception '退回要填原因' using errcode = '22023';
  end if;
  if v_role is null or v_role not in ('manager', 'gm') then
    raise exception '只有業務主管或總經理可以核准或退回' using errcode = '42501';
  end if;
  v_quote := app.lock_quote(p_quote_id);
  if v_quote.status = 'superseded' then
    raise exception '這一版已被新版本取代，請重新整理' using errcode = '40001';
  elsif v_quote.status is distinct from 'submitted' then
    raise exception '這一版不在送核中（狀態：%）', v_quote.status using errcode = '55000';
  end if;
  -- REQ-11：只有「核准」要求需求單仍和試算時一樣；「退回」一律可以，讓報價不會卡在送核中。門檻只在送核時查（APV-02）
  if p_decision = 'approved' then
    perform app.check_quote_ready(v_quote, false);
  end if;

  select coalesce(bool_or(step = 'manager'), false), coalesce(bool_or(step = 'gm'), false)
    into v_manager_done, v_gm_done
    from public.approvals
    where quote_id = p_quote_id and decision = 'approved' and not is_imported
      and decided_at >= v_quote.submitted_at;

  if v_role = 'manager' then
    if v_manager_done then
      raise exception '主管這一關已核准，等總經理核准' using errcode = '55000';
    end if;
    v_steps := array['manager'];
  elsif not v_manager_done then
    -- 代核：主管關由總經理處理；核准而且這一版也要總經理時，兩關一起完成
    v_steps := case when p_decision = 'approved' and v_quote.approval_level = 'manager_gm'
                    then array['manager', 'gm'] else array['manager'] end;
  elsif v_quote.approval_level = 'manager_gm' and not v_gm_done then
    v_steps := array['gm'];
  else
    raise exception '這一版不需要再核准' using errcode = '55000';
  end if;

  v_now := clock_timestamp();
  insert into public.approvals
    (client_code, quote_id, step, decision, reason, approver_person_id, login_user_id, login_email, decided_at)
  select v_quote.client_code, p_quote_id, s.step, p_decision, v_reason, v_person, auth.uid(), app.login_email(), v_now
    from unnest(v_steps) as s(step);

  v_status := case
    when p_decision = 'rejected' then 'rejected'
    when v_quote.approval_level = 'manager' or 'gm' = any(v_steps) then 'approved'
    else 'submitted'
  end;
  if v_status <> 'submitted' then
    update public.quotes set status = v_status where id = p_quote_id;
  end if;
  return jsonb_build_object('quote_id', p_quote_id, 'status', v_status, 'steps', to_jsonb(v_steps));
end;
$$;
revoke all on function public.decide_quote(uuid, text, text) from public, anon;
grant execute on function public.decide_quote(uuid, text, text) to authenticated;
