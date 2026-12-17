-- e-2b：既有案件匯入（Eric 寫、Mindy 部署）
-- 規則：STG-05、STG-03、STG-02、STG-04、APV-01、APV-08、INT-05、CORE-03、PERM-02、TECH-03
-- 設計：.agentflow/e-2/spec.md（組內決定 2026-12-17：Q1 選 C、Q3～Q8）
--
-- 用法：Mindy 在自己電腦執行 scripts/legacy-import/run.js（管理金鑰只在終端機輸入），
--   指令稿讀追蹤表、用 legacy-book.js 檢查完，把整份呼叫 public.import_legacy_cases() 一次寫入。
--   前端、登入者都呼叫不到（只開給 service_role）。
-- 只加不改：已合併的 migration 不動；觸發器函式 app.audit_cases() 用 create or replace 換新內容。

-- 1. 案件記下來源檔名與列號：只給異動紀錄稽核用，不拿來判斷重複（Q3、Q4）
alter table public.cases
  add column import_file text,
  add column import_row  int;
comment on column public.cases.import_file is '既有案件匯入的來源檔名（STG-05，只供稽核）';
comment on column public.cases.import_row is '既有案件匯入的來源列號（STG-05，只供稽核）';

-- 2. 匯入的案件，那一筆 import 異動紀錄帶上操作人「系統匯入」、來源檔名與列號（STG-05）
--    其他部分和 step1_business 的版本相同：新增寫 create、階段／狀態／負責業務改變各寫一筆（STG-03）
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
      perform app.write_audit(new.client_code, new.id, 'cases', new.id, 'status', old.status, new.status, null);
    end if;
    if new.owner_person_id is distinct from old.owner_person_id then
      perform app.write_audit(new.client_code, new.id, 'cases', new.id, 'owner',
        old.owner_person_id::text, new.owner_person_id::text, null);
    end if;
  end if;
  return null;
end $$;

-- 3. 匯入函式：p_cases 是 legacy-book.js 輸出的 cases 陣列
--   - 用案件編號當唯一鍵，逐列判斷：已存在的略過、新的照寫（Q3）
--   - 整份在同一個交易裡：任何一列寫不進去（例如負責業務對不上），全部退回（Q5）
--   - 階段、狀態、日期、金額、毛利率照追蹤表，不計算（STG-05、CORE-03）
--   - 核准紀錄：核准人、時間留空，原因照指令稿給的「匯入，無明細」（APV-08）；未送核不補（STG-04、APV-01）
--   - TODO e-2f：追問到期日（FUP-04，Mindy 步驟 4）與報價有效期限（QUOTE-03，Hsuan 步驟 6）
--     等正常流程的函式完成後，在這裡呼叫同一個函式填入。現在先留空，雲端正式匯入要等 e-2f 完成。
-- 回傳：{ inserted, skipped }
create function public.import_legacy_cases(p_cases jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c          jsonb;
  a          jsonb;
  v_owner    uuid;
  v_owners   int;
  v_case_id  uuid;
  v_quote_id uuid;
  v_row      text;
  v_inserted int := 0;
  v_skipped  int := 0;
begin
  if jsonb_typeof(p_cases) is distinct from 'array' then
    raise exception using errcode = '22023', message = '匯入資料要是陣列';
  end if;

  -- 同一時間只跑一個匯入，重跑時不會兩邊都以為案件不存在
  perform pg_advisory_xact_lock(hashtext('legacy-import'));

  for c in select value from jsonb_array_elements(p_cases) loop
    v_row := coalesce(c ->> 'source_file', '') || ' 第 ' || coalesce(c ->> 'source_row', '?') || ' 列';

    if coalesce(btrim(c ->> 'case_no'), '') = '' then
      raise exception using errcode = '22023', message = v_row || '：案件編號是空的';
    end if;

    -- 已存在就略過，不更新（之後的變更照 STG-03 走系統流程，Q3）
    if exists (select 1 from public.cases x where x.case_no = c ->> 'case_no') then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    -- 負責業務：同一家、使用中的業務，姓名要剛好對到一個人（不猜）
    select count(*), min(p.id::text)::uuid into v_owners, v_owner
    from public.people p
    where p.client_code = c ->> 'client_code' and p.name = c ->> 'owner_name'
      and p.system_role = 'sales' and p.active;
    if v_owners <> 1 then
      raise exception using errcode = '22023',
        message = v_row || '：負責業務「' || coalesce(c ->> 'owner_name', '') || '」在這家的人員名單裡'
                  || case when v_owners = 0 then '找不到（要是使用中的業務）' else '有同名的人' end;
    end if;

    insert into public.cases (
      client_code, case_no, customer_name, contact_name, contact_email, owner_person_id,
      stage, status, close_reason, created_on, last_updated_on, note,
      is_imported, import_file, import_row
    ) values (
      c ->> 'client_code', c ->> 'case_no', c ->> 'customer_name', c ->> 'contact_name', c ->> 'contact_email', v_owner,
      c ->> 'stage', c ->> 'status', c ->> 'close_reason', (c ->> 'created_on')::date, (c ->> 'last_updated_on')::date, c ->> 'note',
      true, c ->> 'source_file', (c ->> 'source_row')::int
    ) returning id into v_case_id;

    -- 追問：照追蹤表的寄出日、回覆日（STG-05）
    if jsonb_typeof(c -> 'followup') = 'object' then
      insert into public.followups (client_code, case_id, seq, kind, status, sent_on, replied_on, is_imported)
      values (c ->> 'client_code', v_case_id, 1, 'followup', c -> 'followup' ->> 'status',
              (c -> 'followup' ->> 'sent_on')::date, (c -> 'followup' ->> 'replied_on')::date, true);
    end if;

    -- 報價：已寄出的第 1 版；金額、毛利率照原值（CORE-03）；核准狀態原文留給違規偵測（STG-04）
    if jsonb_typeof(c -> 'quote') = 'object' then
      insert into public.quotes (
        client_code, case_id, version_no, status, quote_no, quote_date, sent_on,
        price_net, margin, is_imported, imported_approval_text
      ) values (
        c ->> 'client_code', v_case_id, 1, 'sent', c -> 'quote' ->> 'quote_no',
        (c -> 'quote' ->> 'quote_date')::date, (c -> 'quote' ->> 'sent_on')::date,
        (c -> 'quote' ->> 'price_net')::bigint, (c -> 'quote' ->> 'margin')::numeric,
        true, c -> 'quote' ->> 'imported_approval_text'
      ) returning id into v_quote_id;

      for a in select value from jsonb_array_elements(coalesce(c -> 'approvals', '[]'::jsonb)) loop
        insert into public.approvals (client_code, quote_id, step, decision, reason, is_imported)
        values (c ->> 'client_code', v_quote_id, a ->> 'step', 'approved', a ->> 'reason', true);
      end loop;
    elsif jsonb_array_length(coalesce(c -> 'approvals', '[]'::jsonb)) > 0 then
      raise exception using errcode = '22023', message = v_row || '：沒有報價，卻有核准紀錄';
    end if;

    v_inserted := v_inserted + 1;
  end loop;

  return jsonb_build_object('inserted', v_inserted, 'skipped', v_skipped);
end $$;

-- 只給管理金鑰（Mindy 執行指令稿）用；前端與登入者呼叫不到
revoke all on function public.import_legacy_cases(jsonb) from public, anon, authenticated;
grant execute on function public.import_legacy_cases(jsonb) to service_role;
