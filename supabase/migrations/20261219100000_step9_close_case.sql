-- 步驟 9 補做：結案（未成交）（6-d 時說明「不在這一步」，這裡補上）
-- 規則：STG-02（任何階段都可以結案，寫「未成交」與原因；驗證案例 LY-2609-004 提案階段結案、原因「預算不足」）、
--       STG-03（狀態變更寫異動紀錄：誰、什麼時候、從哪個到哪個；只能新增，由觸發器 app.audit_cases() 寫）、
--       PERM-02（只能動自己公司的案件）、PERM-03（寄信、改價、標記的權限跟著案件的「負責業務」走；
--       PRD 角色表把「結案」列在業務的工作，mockup W04 的結案鈕也是業務才能按）、FLOW-02（結案是人工操作）、DEMO-02。
-- 和 mark_case_stage 不同：狀態是「進行中」或「待補資料」都能結案（任何階段都可以，組內 Mindy 提醒，2026-12-19）；
-- 階段不動（停在結案當時的階段），只把狀態改成「未成交結案」並存原因。已成交、已結案的不能再結。
-- 只加不改：已合併的 migration 不動；觸發器函式用 create or replace 換新內容（同 e2_legacy_import 的做法）。

create function public.close_case(p_case_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_client text := app.current_client_code();
  v_person uuid := app.current_person_id();
  v_case   public.cases;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  -- PERM-02：只找自己公司的案件；鎖住這一列，同時按兩次不會結兩次
  select * into v_case from public.cases c where c.id = p_case_id and c.client_code = v_client for update;
  if v_person is null or v_case.id is null then
    raise exception using errcode = '42501', message = '找不到這個案件';
  end if;

  -- PERM-03：只有這件案件的負責業務能結案（主管、總經理、同事都不行；沒指派負責業務時誰都不行）
  if v_case.owner_person_id is distinct from v_person then
    raise exception using errcode = '42501', message = '只有這個案件的負責業務能結案';
  end if;

  -- STG-02：已成交、已結案的不能再結
  if v_case.status in ('已成交', '未成交結案') then
    raise exception using errcode = '22023', message = '案件已經是「' || v_case.status || '」，不能再結案';
  end if;

  -- STG-02：要寫原因
  if v_reason = '' then
    raise exception using errcode = '22023', message = '請寫未成交原因';
  end if;
  if char_length(v_reason) > 500 then
    raise exception using errcode = '22023', message = '未成交原因最多 500 字';
  end if;

  -- STG-03：觸發器 app.audit_cases() 寫狀態異動紀錄（含原因），記下登入帳號與當時身分
  update public.cases c set status = '未成交結案', close_reason = v_reason where c.id = v_case.id;

  return jsonb_build_object('case_no', v_case.case_no, 'stage', v_case.stage, 'status', '未成交結案', 'close_reason', v_reason);
end $$;

comment on function public.close_case(uuid, text) is '負責業務結案（未成交）：任何階段、要寫原因（STG-02、STG-03、PERM-03）';

revoke all on function public.close_case(uuid, text) from public, anon, authenticated;
grant execute on function public.close_case(uuid, text) to authenticated;

-- STG-03：狀態改成「未成交結案」時，異動紀錄的 detail 一起記下原因；其他內容和 e2_legacy_import 的版本相同
create or replace function app.audit_cases() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.is_imported then
      perform app.write_audit(new.client_code, new.id, 'cases', new.id, 'import', null, null,
        jsonb_build_object('case_no', new.case_no, 'operator', '系統匯入',
                           'source_file', new.import_file, 'source_row', new.import_row));
    else
      perform app.write_audit(new.client_code, new.id, 'cases', new.id, 'create', null, null,
        jsonb_build_object('case_no', new.case_no));
    end if;
  else
    if new.stage is distinct from old.stage then
      perform app.write_audit(new.client_code, new.id, 'cases', new.id, 'stage', old.stage, new.stage, null);
    end if;
    if new.status is distinct from old.status then
      perform app.write_audit(new.client_code, new.id, 'cases', new.id, 'status', old.status, new.status,
        case when new.status = '未成交結案' then jsonb_build_object('close_reason', new.close_reason) end);
    end if;
    if new.owner_person_id is distinct from old.owner_person_id then
      perform app.write_audit(new.client_code, new.id, 'cases', new.id, 'owner',
        old.owner_person_id::text, new.owner_person_id::text, null);
    end if;
  end if;
  return null;
end $$;
