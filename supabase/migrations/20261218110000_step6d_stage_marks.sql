-- 步驟 6-d：業務標記階段（提案 → 範圍確認 → 議價 → 簽約）與異動紀錄
-- 規則：STG-01（五階段依序、不能跳；第一段系統自動轉，後三段業務標記；報價寄出後案子仍停在提案，
--               客戶確認範圍後才由業務標記）、STG-02（成交時狀態改成「已成交」）、
--       STG-03（每次變更記錄誰、什麼時候、從哪一段到哪一段，只能新增：由既有觸發器 app.audit_cases() 寫，
--               同時記下登入帳號與切換後的身分，DEMO-02）、PERM-02（只能動自己公司的案件）、
--       PERM-03（標記的權限跟著案件的「負責業務」走）。
-- 設計：A-098 R-11、AC-9。只加不改：已合併的 migration 不動。
-- 登入者雖然有案件表的 update 權限（step1_grants），但案件表沒有「更新」的列級權限規則，直接改不會生效，
-- 所以前端只能透過這個函式改階段。之後若有人替案件表加更新規則，要記得擋住階段與狀態欄，否則會繞過 STG-01。
-- 「結案（未成交）」（STG-02）不在這一步。

create function public.mark_case_stage(p_case_id uuid, p_to_stage text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_client text := app.current_client_code();
  v_person uuid := app.current_person_id();
  v_case   public.cases;
  v_next   text;
  v_status text;
begin
  -- PERM-02：只找自己公司的案件；鎖住這一列，同時按兩次不會跳兩段
  select * into v_case from public.cases c where c.id = p_case_id and c.client_code = v_client for update;
  if v_person is null or v_case.id is null then
    raise exception using errcode = '42501', message = '找不到這個案件';
  end if;

  -- PERM-03：只有這件案件的負責業務能標記（主管、總經理、同事都不行；沒指派負責業務時誰都不行）
  if v_case.owner_person_id is distinct from v_person then
    raise exception using errcode = '42501', message = '只有這個案件的負責業務能標記階段';
  end if;

  -- STG-01：業務只標記後三段
  if p_to_stage is null or p_to_stage not in ('範圍確認', '議價', '簽約') then
    raise exception using errcode = '22023', message = '業務只能標記範圍確認、議價、簽約（可行性評估→提案由系統自動轉）';
  end if;

  -- 設計 R-11：狀態要是「進行中」（待補資料、已成交、未成交結案都不能標記）
  if v_case.status is distinct from '進行中' then
    raise exception using errcode = '22023', message = '案件狀態是「' || v_case.status || '」，不能再標記階段';
  end if;

  -- STG-01：第一段由系統自動轉（5-c 的 save_calc_run）
  if v_case.stage = '可行性評估' then
    raise exception using errcode = '22023', message = '案子還在可行性評估，要等需求單確認、試算成功後由系統轉到提案';
  end if;

  -- STG-01：依序，不能跳級、不能倒退、不能重複
  v_next := case v_case.stage when '提案' then '範圍確認' when '範圍確認' then '議價' when '議價' then '簽約' end;
  if v_next is distinct from p_to_stage then
    raise exception using errcode = '22023',
      message = '階段要依序標記：目前是「' || v_case.stage || '」，下一步是「' || coalesce(v_next, '無') || '」';
  end if;

  -- STG-01：提案 → 範圍確認要有一版報價已寄出（已寄出就代表已核准；匯入的已寄出報價也算，STG-05）
  if p_to_stage = '範圍確認' and not exists (
    select 1 from public.quotes q
    where q.case_id = v_case.id and q.client_code = v_client and q.status = 'sent'
  ) then
    raise exception using errcode = '22023', message = '報價還沒寄出，不能標記客戶確認範圍';
  end if;

  -- STG-02、設計 A-3：標記成交時狀態一起改成「已成交」
  v_status := case when p_to_stage = '簽約' then '已成交' else v_case.status end;

  -- STG-03：觸發器 app.audit_cases() 寫 stage（與 status）異動紀錄，記下登入帳號與當時身分
  update public.cases c set stage = p_to_stage, status = v_status where c.id = v_case.id;

  return jsonb_build_object('case_no', v_case.case_no, 'stage', p_to_stage, 'status', v_status);
end $$;

comment on function public.mark_case_stage(uuid, text) is '負責業務標記階段：範圍確認、議價、簽約（STG-01～STG-03、PERM-03）';

revoke all on function public.mark_case_stage(uuid, text) from public, anon, authenticated;
grant execute on function public.mark_case_stage(uuid, text) to authenticated;
