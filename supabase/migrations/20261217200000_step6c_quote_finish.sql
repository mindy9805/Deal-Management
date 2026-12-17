-- 步驟 6-c：報價信寄出後，記下「已寄出」、寄出日與寄信紀錄
-- 規則：QUOTE-06、APV-01、APV-08、STG-01、FUP-08、PERM-02、PERM-03、CORE-05
-- 設計：A-098 R-9、R-10、INV-1；A-104 的變更（finish_quote_send）。6-a、6-b 的 migration 不改，另開這個檔。
-- 寄信本身由唯一寄信出口做（NFR-04）；後端函式 quote-doc 拿到寄出結果後，用管理金鑰呼叫這裡。

-- ════════════════════════════════════════════════════════════════════
-- 記下已寄出（只給後端函式，管理金鑰）
-- ════════════════════════════════════════════════════════════════════

-- QUOTE-06、APV-01、APV-08（設計 R-9）：
--   - 只有這個案件的在職負責業務（p_actor，由後端函式確認登入身分後傳入）能記（APV-01、PERM-03）。
--   - 這一版要是已核准，而且已帶入單號、存好 PDF（6-a、6-b）；寄出日要等於報價日（CORE-05：都是基準日）。
--   - 寄信紀錄要是這一版的報價信、同一家、狀態是已寄出；失敗或結果不明（寄送中）的不能記（FUP-08）。
--   - 已經用同一筆寄信紀錄記過：直接回傳（畫面沒收到回應時重按不出錯）；換別筆就擋下。
-- R-10、STG-01：寄出不改案件階段，案子仍在提案；狀態改變由既有的觸發器寫異動紀錄（STG-03）。
create function public.finish_quote_send(p_actor uuid, p_quote_id uuid, p_mail_log_id uuid, p_sent_on date) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_case_id uuid;
  v_case public.cases;
  v_quote public.quotes;
  v_log public.mail_logs;
begin
  select case_id into v_case_id from public.quotes where id = p_quote_id;
  if v_case_id is null then
    raise exception '找不到這一版報價' using errcode = '22023';
  end if;
  -- 先鎖案件再鎖報價（和送核、核准、改價、存檔同一個順序），並確認是在職的負責業務（步驟 5 的 lock_calc_case）
  v_case := app.lock_calc_case(p_actor, v_case_id);
  select * into v_quote from public.quotes where id = p_quote_id for update;

  if v_quote.status = 'sent' then
    if v_quote.mail_log_id is not distinct from p_mail_log_id then
      return jsonb_build_object('quote_id', p_quote_id, 'status', 'sent', 'quote_no', v_quote.quote_no,
        'sent_on', v_quote.sent_on, 'mail_log_id', v_quote.mail_log_id, 'reused', true);
    end if;
    raise exception '這一版已經寄出了' using errcode = '55000';
  elsif v_quote.status = 'superseded' then
    raise exception '這一版已被新版本取代，請重新整理' using errcode = '40001';
  elsif v_quote.status is distinct from 'approved' then
    raise exception '這一版還沒有核准完成，不能記成已寄出（狀態：%）', v_quote.status using errcode = '55000';
  end if;

  if v_quote.quote_no is null or v_quote.valid_until is null or coalesce(v_quote.files -> 'pdf' ->> 'path', '') = '' then
    raise exception '單號、有效期限或報價單 PDF 還沒準備好' using errcode = '55000';
  end if;
  if p_sent_on is null or p_sent_on is distinct from v_quote.quote_date then
    raise exception '寄出日和報價日不同，請重新按寄出' using errcode = '55000';
  end if;

  select * into v_log from public.mail_logs where id = p_mail_log_id;
  if v_log.id is null or v_log.kind is distinct from 'quote' or v_log.ref_id is distinct from p_quote_id
    or v_log.client_code is distinct from v_case.client_code then
    raise exception '寄信紀錄不是這一版的報價信' using errcode = '22023';
  end if;
  if v_log.status is distinct from 'sent' or v_log.sent_on is distinct from p_sent_on then
    raise exception '這封報價信沒有確定寄出，不能記成已寄出' using errcode = '55000';
  end if;

  update public.quotes
    set status = 'sent', sent_on = p_sent_on, mail_log_id = p_mail_log_id
    where id = p_quote_id;
  return jsonb_build_object('quote_id', p_quote_id, 'status', 'sent', 'quote_no', v_quote.quote_no,
    'sent_on', p_sent_on, 'mail_log_id', p_mail_log_id, 'reused', false);
end;
$$;
revoke all on function public.finish_quote_send(uuid, uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.finish_quote_send(uuid, uuid, uuid, date) to service_role;
