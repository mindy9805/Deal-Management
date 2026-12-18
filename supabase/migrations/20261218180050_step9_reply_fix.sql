-- 步驟 9 審查修正：收回信的寫入函式（EXT-01、FUP-07、PERM-02、NFR-01）。
-- 20261218180000 已合併，不改原檔，這裡整個換掉 save_reply（參數與權限不變）。比原版多兩個把關：
-- 1. 重試中的信只有原本那家公司能接著寫（PERM-02）。
-- 2. 同一封信手動上傳過但沒歸到這個案件（或還沒查可疑）：沒有素材可用，不標已回覆，交給業務看。

create or replace function public.save_reply(p_client_code text, p_mail jsonb, p_case_id uuid, p_material jsonb, p_reply_on date, p_note text)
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
  if found and (v_old.status <> 'retry' or v_old.client_code <> p_client_code) then -- 別家收下的拿不走（PERM-02）
    return jsonb_build_object('status', v_old.status, 'material_id', v_old.material_id, 'duplicate', true);
  end if;

  select f.id into v_followup from public.followups f
  where f.case_id = p_case_id and f.sent_on is not null order by f.seq desc limit 1;

  -- 同一份信有人先手動上傳過但沒歸到這案（或還沒查可疑）：沒有素材可用，就不能標已回覆
  if p_material is not null and exists (
    select 1 from public.materials m where m.client_code = p_client_code and m.sha256 = p_material ->> 'sha256'
      and (m.case_id is distinct from p_case_id or m.screened_at is null)
  ) then
    v_status := 'needs_confirm';
    v_reason := '同一封信已經手動上傳過但沒有歸到這個案件，請到進件匣確認';
  end if;

  if p_material is not null and v_status = 'saved' then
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
