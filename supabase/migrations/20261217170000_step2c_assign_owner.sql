-- 步驟 2 里程碑 2-c（併在 2-d 做，Mindy 2026-12-17 決定）：業務主管指派、改派負責業務
-- 規則：FUP-02（新案先「待指派」，由業務主管指派）、PERM-03（之後轉手也由業務主管改派）、
--       STG-03（指派與改派都留異動紀錄：由 app.audit_cases() 觸發器寫 action=owner，記下登入帳號與當時身分，DEMO-02）、
--       PERM-01（只有業務主管能指派）、PERM-02（只能動自己公司的案件與人員）。
-- 只加不改：已合併的 migration 不動。案件表仍沒有更新權限，前端只能透過這個函式改負責業務。

create function public.assign_case_owner(p_case_id uuid, p_person_id uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_client text := app.current_client_code();
  v_case   public.cases;
  v_name   text;
begin
  -- PERM-01、FUP-02：只有業務主管能指派與改派
  if app.current_person_id() is null or app.current_system_role() is distinct from 'manager' then
    raise exception using errcode = '42501', message = '只有業務主管能指派負責業務';
  end if;

  -- PERM-02：只找自己公司的案件；鎖住這一列，兩位主管同時按不會互相蓋掉
  select * into v_case from public.cases c where c.id = p_case_id and c.client_code = v_client for update;
  if v_case.id is null then
    raise exception using errcode = '42501', message = '找不到這個案件';
  end if;
  if v_case.status in ('已成交', '未成交結案') then
    raise exception using errcode = '22023', message = '這個案件已經結案，不再指派負責業務';
  end if;

  -- 負責業務：同公司、在職的業務或業務主管（總經理不當負責業務）
  select p.name into v_name from public.people p
  where p.id = p_person_id and p.client_code = v_client and p.active and p.system_role in ('sales', 'manager');
  if v_name is null then
    raise exception using errcode = '22023', message = '請選同公司在職的業務或業務主管';
  end if;
  if v_case.owner_person_id = p_person_id then
    raise exception using errcode = '22023', message = '這個案件的負責業務已經是' || v_name;
  end if;

  -- STG-03：觸發器 app.audit_cases() 會寫一筆 owner 異動紀錄（從誰到誰、誰做的）
  update public.cases c set owner_person_id = p_person_id where c.id = v_case.id;

  return jsonb_build_object('case_no', v_case.case_no, 'owner_person_id', p_person_id, 'owner_name', v_name);
end $$;

comment on function public.assign_case_owner(uuid, uuid) is '業務主管指派或改派負責業務（FUP-02、PERM-03、STG-03）';

revoke all on function public.assign_case_owner(uuid, uuid) from public, anon, authenticated;
grant execute on function public.assign_case_owner(uuid, uuid) to authenticated;
