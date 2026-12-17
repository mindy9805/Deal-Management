-- 步驟 6-b：報價單檔案存檔——記下 PDF 與 docx 的路徑與雜湊值；已寄出的檔案與寄出紀錄鎖住；鎖定的版本不能刪
-- 規則：QUOTE-06、APV-08、TECH-02、APV-01、PERM-02、PERM-03、CORE-05
-- 設計：A-098 R-8、INV-1；tracker T-5（含 A-101 審查留下的兩項保護）。6-a 的 migration 不改，另開這個檔。
-- 檔案本身由瀏覽器產生（TECH-02）、後端函式 quote-doc 用管理金鑰存進 quotes 儲存區後，呼叫這裡的函式記下來。

-- ════════════════════════════════════════════════════════════════════
-- 1. 記下這一版的報價單檔案（只給後端函式，管理金鑰）
-- ════════════════════════════════════════════════════════════════════

-- QUOTE-06、APV-08（設計 R-8）：
--   - 只有這個案件的在職負責業務（p_actor，由後端函式確認登入身分後傳入）能存（APV-01、PERM-03）。
--   - 這一版要是已核准、還沒寄出，而且今天按過「寄出」第一步（單號與報價日已帶入，報價日＝基準日，CORE-05）。
--   - 兩個檔都要有：pdf 與 docx；路徑固定是 <試用客戶代碼>/<案件編號>/v<版本>/<單號>.pdf、.docx（儲存區的讀取規則依第一層資料夾分公司，PERM-02）；
--     雜湊值是 64 碼小寫十六進位的 sha256（後端函式自己算，不信任瀏覽器給的值）。
--   - 還沒寄出時同一天可以重存（上次沒寄成）；已寄出就不能再換（第 2 段的觸發器也擋）。
create function public.record_quote_files(p_actor uuid, p_quote_id uuid, p_files jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_case_id uuid;
  v_case public.cases;
  v_quote public.quotes;
  v_today date;
  v_prefix text;
  v_kind text;
  v_entry jsonb;
  v_files jsonb := '{}'::jsonb;
begin
  select case_id into v_case_id from public.quotes where id = p_quote_id;
  if v_case_id is null then
    raise exception '找不到這一版報價' using errcode = '22023';
  end if;
  -- 先鎖案件再鎖報價（和送核、核准、改價、寄出同一個順序），並確認是在職的負責業務（步驟 5 的 lock_calc_case）
  v_case := app.lock_calc_case(p_actor, v_case_id);
  select * into v_quote from public.quotes where id = p_quote_id for update;

  if v_quote.status = 'sent' then
    raise exception '這一版已經寄出了，檔案不能再換' using errcode = '55000';
  elsif v_quote.status = 'superseded' then
    raise exception '這一版已被新版本取代，請重新整理' using errcode = '40001';
  elsif v_quote.status is distinct from 'approved' then
    raise exception '這一版還沒有核准完成，不能產生寄出用的報價單（狀態：%）', v_quote.status using errcode = '55000';
  end if;

  select s.base_date into v_today from public.system_settings s where s.id = 1;
  if v_quote.quote_no is null or v_quote.quote_date is distinct from v_today or v_quote.valid_until is null then
    raise exception '請先按寄出，帶入今天的單號、報價日與有效期限' using errcode = '55000';
  end if;

  if jsonb_typeof(p_files) is distinct from 'object'
    or (select count(*) from jsonb_object_keys(p_files)) <> 2 or not (p_files ? 'pdf' and p_files ? 'docx') then
    raise exception '報價單檔案要剛好有 PDF 與 docx 兩個' using errcode = '22023';
  end if;
  v_prefix := v_case.client_code || '/' || v_case.case_no || '/v' || v_quote.version_no || '/' || v_quote.quote_no || '.';
  foreach v_kind in array array['pdf', 'docx'] loop
    v_entry := p_files -> v_kind;
    if jsonb_typeof(v_entry) is distinct from 'object'
      or v_entry ->> 'path' is distinct from v_prefix || v_kind
      or coalesce(v_entry ->> 'sha256', '') !~ '^[0-9a-f]{64}$' then
      raise exception '報價單檔案的路徑或雜湊值不對（%）', v_kind using errcode = '22023';
    end if;
    v_files := v_files || jsonb_build_object(v_kind, jsonb_build_object('path', v_prefix || v_kind, 'sha256', v_entry ->> 'sha256'));
  end loop;

  update public.quotes set files = v_files where id = p_quote_id;
  return jsonb_build_object('quote_id', p_quote_id, 'files', v_files);
end;
$$;
revoke all on function public.record_quote_files(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_quote_files(uuid, uuid, jsonb) to service_role;

-- ════════════════════════════════════════════════════════════════════
-- 2. 已寄出的版本：檔案、寄出日、寄信紀錄都不能再改（INV-1、APV-08「系統保存寄出的 PDF 與對應的 docx」）
-- ════════════════════════════════════════════════════════════════════

-- 已核准 → 已寄出的那一次更新可以寫寄出日與寄信紀錄（6-c）；之後管理金鑰也改不了。
create function app.lock_sent_quote_files() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.status = 'sent'
    and (new.files, new.sent_on, new.mail_log_id) is distinct from (old.files, old.sent_on, old.mail_log_id) then
    raise exception '已寄出的報價，檔案、寄出日與寄信紀錄不能再改' using errcode = '55000';
  end if;
  return new;
end;
$$;
revoke all on function app.lock_sent_quote_files() from public, anon, authenticated, service_role;

create trigger quotes_lock_sent_files
  before update on public.quotes
  for each row execute function app.lock_sent_quote_files();

-- ════════════════════════════════════════════════════════════════════
-- 3. 已核准、已寄出、已作廢的版本不能刪（APV-08：核准過的版本與寄出的檔案是報價內容的依據）
-- ════════════════════════════════════════════════════════════════════
create function app.keep_locked_quote() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.status in ('approved', 'sent', 'superseded') then
    raise exception '已核准、已寄出或已被取代的報價版本不能刪除' using errcode = '55000';
  end if;
  return old;
end;
$$;
revoke all on function app.keep_locked_quote() from public, anon, authenticated, service_role;

create trigger quotes_keep_locked
  before delete on public.quotes
  for each row execute function app.keep_locked_quote();
