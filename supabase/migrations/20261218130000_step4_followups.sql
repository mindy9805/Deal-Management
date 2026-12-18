-- FUP-01～FUP-07、NFR-04：每案每輪一筆草稿；寄信出口仍是 mail_logs 的唯一寫入者。
alter table public.followups
  add constraint followups_case_seq_key unique (case_id, seq),
  add column reply_version_no integer check (reply_version_no >= 0),
  add column send_claim uuid,
  add column send_claimed_at timestamptz;

-- 所有業務寫入由已驗證登入者的 Edge Function 呼叫，再以當下負責人做一次核對。
create function public.open_followup_draft(p_case_id uuid, p_person_id uuid, p_kind text, p_prev_id uuid)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  v_case public.cases;
  v_previous public.followups;
  v_draft public.followups;
begin
  select c.* into v_case from public.cases c
  join public.people p on p.id = c.owner_person_id and p.client_code = c.client_code
  where c.id = p_case_id and p.id = p_person_id and p.active and p.system_role = 'sales'
    and c.status in ('進行中', '待補資料')
  for update of c;
  if not found then return null; end if;

  select f.* into v_previous from public.followups f
  where f.case_id = p_case_id and f.sent_on is not null order by f.seq desc limit 1;
  if v_previous.id is distinct from p_prev_id then return null; end if;
  if p_kind = 'overdue' and (v_previous.id is null or v_previous.replied_on is not null or v_previous.kind = 'overdue') then return null; end if;
  if p_kind = 'followup' and v_previous.id is not null and v_previous.replied_on is null then return null; end if;

  insert into public.followups (client_code, case_id, seq, kind)
  values (v_case.client_code, p_case_id, coalesce(v_previous.seq, 0) + 1, p_kind)
  on conflict (case_id, seq) do nothing;

  select f.* into v_draft from public.followups f
  where f.case_id = p_case_id and f.seq = coalesce(v_previous.seq, 0) + 1 and f.status = 'draft';
  if not found or v_draft.kind <> p_kind then return null; end if;
  return to_jsonb(v_draft);
end $$;

-- FUP-01、PERM-03：存下寄前檢查過的版本與內容後才呼叫寄信出口。
create function public.claim_followup_send(
  p_case_id uuid, p_person_id uuid, p_followup_id uuid, p_claim uuid,
  p_version_id uuid, p_subject text, p_body jsonb, p_missing jsonb,
  p_due_date date, p_base_date date, p_recipient text, p_owner_email text, p_send_mode text
) returns boolean language plpgsql security invoker set search_path = ''
as $$
declare
  v_case public.cases;
  v_draft public.followups;
begin
  select c.* into v_case from public.cases c
  join public.people p on p.id = c.owner_person_id and p.client_code = c.client_code
  where c.id = p_case_id and p.id = p_person_id and p.active and p.system_role = 'sales'
    and c.status in ('進行中', '待補資料')
    and c.contact_email is not distinct from p_recipient and p.email = p_owner_email
  for update of c;
  if not found then return false; end if;
  if p_version_id is distinct from (
    select r.id from public.requirement_versions r where r.case_id = p_case_id order by r.version_no desc limit 1
  ) or p_base_date is distinct from (select base_date from public.system_settings where id = 1)
  or p_send_mode is distinct from (select followup_send_mode from public.client_settings where client_code = v_case.client_code)
  then return false; end if;

  select f.* into v_draft from public.followups f
  where f.case_id = p_case_id and f.id = p_followup_id and f.status = 'draft'
  for update;
  if not found then return false; end if;
  if exists (select 1 from public.mail_logs m where m.ref_id = p_followup_id and m.status in ('sending', 'sent')) then
    return false;
  end if;
  -- Edge Function 中斷且連寄信紀錄都沒建立時，逾時後可重新取得同一筆草稿。
  if v_draft.send_claim is not null and v_draft.send_claimed_at >= now() - interval '15 minutes' then return false; end if;
  if v_draft.kind = 'overdue' and not exists (
    select 1 from public.followups p where p.case_id = p_case_id and p.seq = v_draft.seq - 1
      and p.sent_on is not null and p.replied_on is null
  ) then return false; end if;

  update public.followups set send_claim = p_claim, send_claimed_at = now(),
    requirement_version_id = p_version_id, subject = p_subject, body = p_body, missing = p_missing, due_date = p_due_date
  where id = p_followup_id;
  return true;
end $$;

-- 記錄更新可重試。只從真正已寄出的信件紀錄還原原寄出日與郵件串關聯。
create function public.finish_followup_send(p_followup_id uuid, p_due_date date, p_sent_on date)
returns boolean language sql security invoker set search_path = ''
as $$
  with updated as (
    update public.followups f set status = 'sent', mail_log_id = m.id, sent_on = m.sent_on,
      due_date = p_due_date, send_claim = null, send_claimed_at = null
    from public.mail_logs m
    where f.id = p_followup_id and f.status = 'draft' and m.ref_id = f.id
      and m.case_id = f.case_id and m.client_code = f.client_code and m.kind = f.kind
      and m.status = 'sent' and m.sent_on = p_sent_on
    returning f.id
  )
  select exists (select 1 from updated) or exists (
    select 1 from public.followups f where f.id = p_followup_id and f.mail_log_id is not null and f.sent_on is not null
  );
$$;

create function public.release_followup_send(p_followup_id uuid, p_claim uuid)
returns void language sql security invoker set search_path = ''
as $$
  update public.followups f set send_claim = null, send_claimed_at = null
  where f.id = p_followup_id and f.status = 'draft' and f.send_claim = p_claim
    and not exists (select 1 from public.mail_logs m where m.ref_id = f.id and m.status in ('sending', 'sent'));
$$;

-- FUP-07：記錄當下的需求單版本，W04 存新版本後才能產生剩餘缺項的追問。
create function public.record_followup_reply(p_case_id uuid, p_person_id uuid, p_followup_id uuid, p_reply_on date)
returns boolean language plpgsql security invoker set search_path = ''
as $$
declare
  v_case public.cases;
  v_followup public.followups;
begin
  select c.* into v_case from public.cases c
  join public.people p on p.id = c.owner_person_id and p.client_code = c.client_code
  where c.id = p_case_id and p.id = p_person_id and p.active and p.system_role = 'sales'
    and c.status in ('進行中', '待補資料')
  for update of c;
  if not found then return false; end if;
  select f.* into v_followup from public.followups f where f.case_id = p_case_id and f.sent_on is not null
    order by f.seq desc limit 1 for update;
  if not found or v_followup.id <> p_followup_id then return false; end if;
  if v_followup.replied_on is not null then return true; end if;
  if p_reply_on < v_followup.sent_on or p_reply_on > (select base_date from public.system_settings where id = 1) then return false; end if;
  -- 寄送中的催辦先等結果，避免回覆登記和已提交寄出的催辦交錯。
  if exists (
    select 1 from public.followups f where f.case_id = p_case_id and f.seq > v_followup.seq and f.send_claim is not null
  ) then return false; end if;

  update public.followups set replied_on = p_reply_on, status = 'replied',
    reply_version_no = coalesce((select max(r.version_no) from public.requirement_versions r where r.case_id = p_case_id), 0)
  where id = v_followup.id;
  -- 還沒寄的催辦已經失去前提。保留同一輪草稿 id，之後可用於剩餘缺項的再次追問。
  update public.followups set kind = 'followup', due_date = null, subject = null, body = null, missing = null
  where case_id = p_case_id and seq = v_followup.seq + 1 and status = 'draft';
  insert into public.audit_logs (client_code, case_id, entity, entity_id, action, to_value, acting_person_id)
  values (v_case.client_code, p_case_id, 'followup', v_followup.id, 'followup_reply_recorded', p_reply_on::text, p_person_id);
  return true;
end $$;

-- FUP-03、STG-06：補登通話紀錄，窗口欄位的編輯與確認仍走既有 W04。
create function public.record_followup_call(p_case_id uuid, p_person_id uuid, p_note text)
returns boolean language plpgsql security invoker set search_path = ''
as $$
declare
  v_client text;
begin
  if p_note is null or length(btrim(p_note)) not between 1 and 1000 then return false; end if;
  update public.cases c set note = concat_ws(E'\n\n', nullif(c.note, ''), '【電話補件】' || btrim(p_note))
  from public.people p
  where c.id = p_case_id and p.id = p_person_id and c.owner_person_id = p.id and p.client_code = c.client_code
    and p.active and p.system_role = 'sales' and c.status in ('進行中', '待補資料') and coalesce(c.contact_email, '') = ''
  returning c.client_code into v_client;
  if not found then return false; end if;
  insert into public.audit_logs (client_code, case_id, entity, entity_id, action, detail, acting_person_id)
  values (v_client, p_case_id, 'case', p_case_id, 'followup_phone_recorded', jsonb_build_object('note', btrim(p_note)), p_person_id);
  return true;
end $$;

revoke all on function
  public.open_followup_draft(uuid, uuid, text, uuid),
  public.claim_followup_send(uuid, uuid, uuid, uuid, uuid, text, jsonb, jsonb, date, date, text, text, text),
  public.finish_followup_send(uuid, date, date), public.release_followup_send(uuid, uuid),
  public.record_followup_reply(uuid, uuid, uuid, date), public.record_followup_call(uuid, uuid, text)
from public, anon, authenticated;
grant execute on function
  public.open_followup_draft(uuid, uuid, text, uuid),
  public.claim_followup_send(uuid, uuid, uuid, uuid, uuid, text, jsonb, jsonb, date, date, text, text, text),
  public.finish_followup_send(uuid, date, date), public.release_followup_send(uuid, uuid),
  public.record_followup_reply(uuid, uuid, uuid, date), public.record_followup_call(uuid, uuid, text)
to service_role;

-- FUP-01：預覽草稿可保存，寄送中的副本由 claim_followup_send 鎖定。
create function public.save_followup_draft(
  p_case_id uuid, p_person_id uuid, p_followup_id uuid, p_version_id uuid,
  p_subject text, p_body jsonb, p_missing jsonb
) returns boolean language sql security invoker set search_path = ''
as $$
  with saved as (
    update public.followups f set requirement_version_id = p_version_id, subject = p_subject, body = p_body, missing = p_missing
    from public.cases c
    join public.people p on p.id = c.owner_person_id and p.client_code = c.client_code
    where f.id = p_followup_id and f.case_id = p_case_id and c.id = f.case_id and f.client_code = c.client_code
      and c.status in ('進行中', '待補資料') and p.id = p_person_id and p.active and p.system_role = 'sales'
      and f.status = 'draft' and f.send_claim is null
      and p_version_id is not distinct from (
        select r.id from public.requirement_versions r where r.case_id = p_case_id order by r.version_no desc limit 1
      )
    returning f.id
  )
  select exists (select 1 from saved);
$$;
revoke all on function public.save_followup_draft(uuid, uuid, uuid, uuid, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.save_followup_draft(uuid, uuid, uuid, uuid, text, jsonb, jsonb) to service_role;
