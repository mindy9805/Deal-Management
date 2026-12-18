-- 步驟 9：客戶回信自動回填（EXT-01）。
-- 規則：EXT-01、INT-03、INT-10、FUP-07、SEC-01、SEC-03、NFR-01、PERM-02。
-- 只加欄位與函式；record_followup_reply 改成呼叫共用的 app.mark_followup_replied，行為不變。

alter table public.inbound_mails
  add column material_id uuid references public.materials (id),
  add column reason      text,                        -- 沒有回填的原因（畫面顯示）
  add column attempts    int not null default 0;      -- 可疑檢查試過幾次
alter table public.inbound_mails add constraint inbound_mails_status_check
  check (status in ('new', 'retry', 'saved', 'applied', 'needs_confirm', 'auto_reply', 'ignored', 'failed'));
comment on column public.inbound_mails.status is 'retry 檢查中重試、saved 已收下（需求單還沒更新）、applied 已回填、needs_confirm 要業務看、auto_reply 自動回覆、ignored 不處理、failed 讀不進來';

alter table public.clients add column reply_fetched_at timestamptz;   -- 最後一次收信時間（EXT-01）
alter table public.material_batches add column source text not null default 'upload' check (source in ('upload', 'reply'));

-- FUP-07：把最新一封寄出的追問標「已回覆」。手動登記與自動回填共用。
-- 回傳 ok／closed（案件不在進行中）／stale（不是最新一封）／date（日期不合理）／busy（催辦寄送中）
create function app.mark_followup_replied(p_case_id uuid, p_followup_id uuid, p_reply_on date, p_person_id uuid)
returns text language plpgsql security invoker set search_path = ''
as $$
declare
  v_case public.cases;
  v_followup public.followups;
begin
  select c.* into v_case from public.cases c where c.id = p_case_id and c.status in ('進行中', '待補資料') for update;
  if not found then return 'closed'; end if;
  select f.* into v_followup from public.followups f where f.case_id = p_case_id and f.sent_on is not null
    order by f.seq desc limit 1 for update;
  if not found or v_followup.id <> p_followup_id then return 'stale'; end if;
  if v_followup.replied_on is not null then return 'ok'; end if;
  if p_reply_on < v_followup.sent_on or p_reply_on > (select base_date from public.system_settings where id = 1) then return 'date'; end if;
  -- 寄送中的催辦先等結果，避免回覆登記和已提交寄出的催辦交錯。
  if exists (
    select 1 from public.followups f where f.case_id = p_case_id and f.seq > v_followup.seq and f.send_claim is not null
  ) then return 'busy'; end if;

  update public.followups set replied_on = p_reply_on, status = 'replied',
    reply_version_no = coalesce((select max(r.version_no) from public.requirement_versions r where r.case_id = p_case_id), 0)
  where id = v_followup.id;
  -- 還沒寄的催辦已經失去前提。保留同一輪草稿 id，之後可用於剩餘缺項的再次追問。
  update public.followups set kind = 'followup', due_date = null, subject = null, body = null, missing = null
  where case_id = p_case_id and seq = v_followup.seq + 1 and status = 'draft';
  insert into public.audit_logs (client_code, case_id, entity, entity_id, action, to_value, acting_person_id)
  values (v_case.client_code, p_case_id, 'followup', v_followup.id, 'followup_reply_recorded', p_reply_on::text, p_person_id);
  return 'ok';
end $$;
revoke all on function app.mark_followup_replied(uuid, uuid, date, uuid) from public, anon, authenticated;
grant execute on function app.mark_followup_replied(uuid, uuid, date, uuid) to service_role;

create or replace function public.record_followup_reply(p_case_id uuid, p_person_id uuid, p_followup_id uuid, p_reply_on date)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
  perform 1 from public.cases c
  join public.people p on p.id = c.owner_person_id and p.client_code = c.client_code
  where c.id = p_case_id and p.id = p_person_id and p.active and p.system_role = 'sales'
    and c.status in ('進行中', '待補資料')
  for update of c;
  if not found then return false; end if;
  return app.mark_followup_replied(p_case_id, p_followup_id, p_reply_on, p_person_id) = 'ok';
end $$;

-- EXT-01：收到一封回信，一次寫完收信紀錄、素材、追問已回覆（只給後端 reply-fetch）。
-- p_mail：{ gmail_message_id, gmail_thread_id, from_address, subject, received_at, status, reason, attempts }
-- p_material：要回填時給（status = 'saved'）；其他結果給 null。p_note：自動回覆寫進案件備註（INT-03）
-- 同一封信（gmail_message_id）除了重試中的，第二次呼叫什麼都不做（NFR-01）。
create function public.save_reply(p_client_code text, p_mail jsonb, p_case_id uuid, p_material jsonb, p_reply_on date, p_note text)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  v_message text := p_mail ->> 'gmail_message_id';
  v_status text := p_mail ->> 'status';
  v_reason text := p_mail ->> 'reason';
  v_old public.inbound_mails;
  v_followup uuid;
  v_batch uuid;
  v_material uuid;
  v_marked text;
begin
  if coalesce(v_message, '') = '' or p_case_id is null
     or not exists (select 1 from public.cases c where c.id = p_case_id and c.client_code = p_client_code) then
    raise exception using errcode = '22023', message = '回信對不到這家公司的案件';
  end if;
  perform pg_advisory_xact_lock(hashtext('reply:' || v_message));
  select m.* into v_old from public.inbound_mails m where m.gmail_message_id = v_message;
  if found and v_old.status <> 'retry' then
    return jsonb_build_object('status', v_old.status, 'material_id', v_old.material_id, 'duplicate', true);
  end if;

  select f.id into v_followup from public.followups f
  where f.case_id = p_case_id and f.sent_on is not null order by f.seq desc limit 1;

  if p_material is not null then
    if v_followup is not null then
      v_marked := app.mark_followup_replied(p_case_id, v_followup, p_reply_on, null);
      if v_marked = 'busy' then return jsonb_build_object('status', 'busy'); end if;
      if v_marked = 'date' then
        v_status := 'needs_confirm';
        v_reason := '回信日期早於追問信寄出日（基準日被改過），請到寄信帳號看信';
      elsif v_marked = 'closed' then
        v_status := 'ignored';
        v_reason := '案件已結案';
      end if;
    end if;
    if v_status = 'saved' then
      insert into public.material_batches (client_code, total, done, status, source)
      values (p_client_code, 1, 1, 'done', 'reply') returning id into v_batch;
      insert into public.materials (client_code, batch_id, kind, file_name, material_date, material_time, sha256, content, identity,
        status, case_id, assign_status, screened_at, screen_error, suspicious, suspicious_reasons, contact_change)
      values (p_client_code, v_batch, 'email', p_material ->> 'file_name', (p_material ->> 'material_date')::date,
        (p_material ->> 'material_time')::time, p_material ->> 'sha256', p_material -> 'content', p_material -> 'identity',
        'done', p_case_id, 'auto', (p_material ->> 'screened_at')::timestamptz, p_material ->> 'screen_error',
        coalesce((p_material ->> 'suspicious')::boolean, false),
        nullif(p_material -> 'suspicious_reasons', 'null'::jsonb), nullif(p_material -> 'contact_change', 'null'::jsonb))
      on conflict (client_code, sha256) do nothing
      returning id into v_material;
      if v_material is null then
        -- 同一份信有人先手動上傳過：連到那一份，不另存；批次刪掉
        delete from public.material_batches b where b.id = v_batch;
        select m.id into v_material from public.materials m
        where m.client_code = p_client_code and m.sha256 = p_material ->> 'sha256' and m.case_id = p_case_id;
      end if;
    end if;
  end if;

  insert into public.inbound_mails (client_code, case_id, followup_id, gmail_message_id, gmail_thread_id, from_address, subject, received_at, status, reason, attempts, material_id)
  values (p_client_code, p_case_id, v_followup, v_message, p_mail ->> 'gmail_thread_id', p_mail ->> 'from_address', p_mail ->> 'subject',
    (p_mail ->> 'received_at')::timestamptz, v_status, v_reason, coalesce((p_mail ->> 'attempts')::int, 0), v_material)
  on conflict (gmail_message_id) do update set
    status = excluded.status, reason = excluded.reason, attempts = excluded.attempts, material_id = excluded.material_id,
    followup_id = excluded.followup_id, fetched_at = now();

  if nullif(btrim(coalesce(p_note, '')), '') is not null then
    update public.cases c set note = concat_ws(E'\n\n', nullif(c.note, ''), btrim(p_note)) where c.id = p_case_id;
  end if;
  return jsonb_build_object('status', v_status, 'material_id', v_material);
end $$;
comment on function public.save_reply(text, jsonb, uuid, jsonb, date, text) is '收一封客戶回信（EXT-01）；只給後端函式 reply-fetch 用';
revoke all on function public.save_reply(text, jsonb, uuid, jsonb, date, text) from public, anon, authenticated;
grant execute on function public.save_reply(text, jsonb, uuid, jsonb, date, text) to service_role;
