-- 唯一寄信出口（m-b，T-4）：寄信紀錄補欄位、擋重複寄、負責業務的判斷函式
-- 規則：NFR-04、DEMO-01、FUP-08、CORE-05、PERM-03；設計 A-057 R-6～R-8、INV-5
-- 不動已有的資料；mail_logs 的列級權限不變（登入者只能讀自己公司的，不能寫）

alter table public.mail_logs
  add column ref_id     uuid,    -- 對應的追問、報價或週報那一筆
  add column actual_cc  text[],  -- 實際副本（測試信箱模式下＝測試信箱，DEMO-01）
  add column sent_on    date,    -- 寄出日＝基準日（CORE-05）；sent_at 是真實時間，不能拿來算期限
  add column error_code text;    -- 失敗代碼；gmail_ 開頭的才是「寄送失敗」（FUP-08）

-- 多一個狀態 sending：寄送中，或結果不明（逾時、斷線），要查寄件備份才能決定
alter table public.mail_logs drop constraint mail_logs_status_check;
alter table public.mail_logs add constraint mail_logs_status_check check (status in ('sending', 'sent', 'failed'));

-- 同一筆追問、催辦、報價只能寄一次；週報只擋排程（沒有人按），業務主管可以重寄（FLOW-03）
create unique index mail_logs_once on public.mail_logs (ref_id)
  where status in ('sending', 'sent') and (kind <> 'weekly_report' or sent_by_person_id is null);

-- 後端函式用登入者的權杖問「我是不是這個案件的負責業務」。只包一層，判斷仍在 app.is_case_owner()（PERM-03）
create function public.is_case_owner(p_case_id uuid) returns boolean
language sql stable security invoker set search_path = ''
as $$ select app.is_case_owner(p_case_id) $$;
comment on function public.is_case_owner(uuid) is '目前身分是不是這個案件的負責業務（PERM-03）';
revoke all on function public.is_case_owner(uuid) from public, anon, authenticated;
grant execute on function public.is_case_owner(uuid) to authenticated;
