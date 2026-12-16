-- 步驟 1（1-d，T-9）：產業設定檔匯入與總經理覆核
-- 規則：CORE-01、CALC-04、PERM-02、PERM-04、NFR-01；設計 R-10、INV-10、AC-10、AC-11（Q-042-2 選 A，2026-12-16）
--
-- 前端不能直接寫 industry_configs（1-a）。這裡加兩個函式：
--   save_industry_config：只給後端函式 config-import（管理金鑰）呼叫。後端函式先用呼叫者的權杖確認身分、
--     讀檔、檢查結構與公式、比對試算參數，再呼叫這裡；這裡再確認一次匯入人，並一次決定新版本的狀態。
--     前端呼叫不到，所以檢查沒辦法被跳過（INV-10）。
--   review_industry_config：同公司總經理覆核待覆核的版本，前端用 supabase.rpc() 呼叫。
-- 狀態：active 生效中／pending_review 待總經理覆核／rejected 被退回／superseded 已被取代／failed 檢查沒過

-- 存匯入結果（R-10 第 4、5 步）
--   有錯誤 → failed，不存內容，生效版不變（INV-10）
--   有生效版而且試算參數有變動 → pending_review，等總經理覆核；取代還在等覆核的舊匯入
--   其他 → active，舊生效版改 superseded（第一次匯入沒有生效版，直接生效：AC-10，推論）
-- p_base_active_id：後端函式比對參數時看到的生效版；和現在不同（中間有人匯入或覆核）就擋下，請重新匯入
create function public.save_industry_config(
  p_person_id      uuid,
  p_config_name    text,
  p_file_name      text,
  p_file_sha256    text,
  p_content        jsonb,
  p_check_result   jsonb,
  p_param_changes  jsonb,
  p_base_active_id uuid
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_person public.people;
  v_active uuid;
  v_no     int;
  v_status text;
  v_id     uuid;
begin
  -- 匯入人要是使用中的業務主管（PERM-04）；公司從匯入人來，不從參數來（PERM-02）
  select * into v_person from public.people p where p.id = p_person_id and p.active;
  if v_person.id is null or v_person.system_role <> 'manager' then
    raise exception using errcode = '42501', message = '只有業務主管能匯入產業設定檔（PERM-04）';
  end if;
  if coalesce(btrim(p_config_name), '') = '' then
    raise exception using errcode = '22023', message = '設定檔名稱是空的';
  end if;

  -- 同一家、同一份設定一次只處理一個匯入或覆核（版本號不重複、生效版只有一個）
  perform pg_advisory_xact_lock(hashtext('industry_configs:' || v_person.client_code || ':' || p_config_name));

  select c.id into v_active from public.industry_configs c
  where c.client_code = v_person.client_code and c.config_name = p_config_name and c.status = 'active';
  if v_active is distinct from p_base_active_id then
    raise exception using errcode = '40001', message = '設定檔剛被更新（有人匯入或總經理覆核了），請重新匯入一次';
  end if;

  select coalesce(max(c.version_no), 0) + 1 into v_no from public.industry_configs c
  where c.client_code = v_person.client_code and c.config_name = p_config_name;

  v_status := case
    when jsonb_array_length(coalesce(p_check_result -> 'errors', '[]'::jsonb)) > 0 then 'failed'
    when v_active is not null and jsonb_array_length(coalesce(p_param_changes, '[]'::jsonb)) > 0 then 'pending_review'
    else 'active'
  end;

  if v_status <> 'failed' then
    -- 新的匯入取代還在等覆核的舊匯入（舊的是和更早的檔案比的）
    update public.industry_configs set status = 'superseded'
    where client_code = v_person.client_code and config_name = p_config_name and status = 'pending_review';
  end if;
  if v_status = 'active' and v_active is not null then
    update public.industry_configs set status = 'superseded' where id = v_active;
  end if;

  insert into public.industry_configs (
    client_code, config_name, version_no, status, content, check_result, param_changes,
    file_name, file_sha256, imported_by_person_id
  ) values (
    v_person.client_code, p_config_name, v_no, v_status,
    case when v_status = 'failed' then null else p_content end,
    p_check_result, coalesce(p_param_changes, '[]'::jsonb),
    p_file_name, p_file_sha256, v_person.id
  ) returning id into v_id;

  return jsonb_build_object('id', v_id, 'version_no', v_no, 'status', v_status);
end $$;

comment on function public.save_industry_config(uuid, text, text, text, jsonb, jsonb, jsonb, uuid) is
  '存產業設定檔的匯入結果（R-10、INV-10）；只給後端函式 config-import 用';

-- 只給管理金鑰（後端函式）：Supabase 預設讓 anon、authenticated 能執行 public 的函式，這裡收回
revoke all on function public.save_industry_config(uuid, text, text, text, jsonb, jsonb, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.save_industry_config(uuid, text, text, text, jsonb, jsonb, jsonb, uuid) to service_role;

-- 總經理覆核（PERM-04、AC-11）：通過 → 舊生效版 superseded、這版 active；退回 → rejected
create function public.review_industry_config(p_id uuid, p_approve boolean, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v public.industry_configs;
  v_status text;
begin
  if app.current_system_role() is distinct from 'gm' then
    raise exception using errcode = '42501', message = '只有總經理能覆核試算參數變動（PERM-04）';
  end if;
  -- 只找得到自己公司的版本（PERM-02）
  select * into v from public.industry_configs c where c.id = p_id and c.client_code = app.current_client_code();
  if v.id is null then
    raise exception using errcode = 'P0002', message = '找不到這個設定檔版本';
  end if;

  perform pg_advisory_xact_lock(hashtext('industry_configs:' || v.client_code || ':' || v.config_name));
  select * into v from public.industry_configs c where c.id = p_id;
  if v.status <> 'pending_review' then
    raise exception using errcode = '22023', message = '這個版本不是待覆核（可能已被新的匯入取代，或已經覆核過）';
  end if;

  if p_approve then
    update public.industry_configs set status = 'superseded'
    where client_code = v.client_code and config_name = v.config_name and status = 'active';
    v_status := 'active';
  else
    v_status := 'rejected';
  end if;

  update public.industry_configs set
    status = v_status,
    reviewed_by_person_id = app.current_person_id(),
    reviewed_at = now(),
    review_note = nullif(btrim(coalesce(p_note, '')), '')
  where id = p_id;

  return jsonb_build_object('id', p_id, 'status', v_status);
end $$;

comment on function public.review_industry_config(uuid, boolean, text) is
  '總經理覆核產業設定檔的試算參數變動（PERM-04、AC-11）';

revoke all on function public.review_industry_config(uuid, boolean, text) from public, anon;
grant execute on function public.review_industry_config(uuid, boolean, text) to authenticated;
