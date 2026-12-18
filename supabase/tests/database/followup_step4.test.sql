-- FUP-02、FUP-04、FUP-05、FUP-07：資料庫保護草稿、寄送結果、回覆和年度匯入。
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.cases (id, client_code, case_no, customer_name, owner_person_id)
select 'f4000000-0000-4000-8000-000000000001', 'T1', 'T1-FUP-SQL', '驗收公司', id
from public.people where email = 't1-sales@example.test';
insert into public.requirement_versions (id, case_id, client_code, version_no)
values ('f4000000-0000-4000-8000-000000000002', 'f4000000-0000-4000-8000-000000000001', 'T1', 1);

select ok(not has_function_privilege('authenticated', 'public.open_followup_draft(uuid,uuid,text,uuid)', 'execute'), '前端不能繞過 Edge Function 寫追問');
select ok(not has_function_privilege('anon', 'public.import_followup_holidays(jsonb,timestamptz)', 'execute'), '未登入者無法改官方日曆');

set local role service_role;
select is(public.open_followup_draft(
  'f4000000-0000-4000-8000-000000000001', (select id from public.people where email = 't2-sales@example.test'), 'followup', null
), null::jsonb, '別公司的業務不能建立草稿');
select is(
  public.open_followup_draft('f4000000-0000-4000-8000-000000000001', (select id from public.people where email = 't1-sales@example.test'), 'followup', null)->>'seq',
  '1', '負責業務開首封草稿'
);
select is(
  public.open_followup_draft('f4000000-0000-4000-8000-000000000001', (select id from public.people where email = 't1-sales@example.test'), 'followup', null)->>'id',
  (select id::text from public.followups where case_id = 'f4000000-0000-4000-8000-000000000001'), '同一輪重用原本草稿'
);
select ok(public.save_followup_draft(
  'f4000000-0000-4000-8000-000000000001', (select id from public.people where email = 't1-sales@example.test'),
  (select id from public.followups where case_id = 'f4000000-0000-4000-8000-000000000001'), 'f4000000-0000-4000-8000-000000000002',
  'T1-FUP-SQL', '{"text":"草稿文字"}', '[]'
), '可以保存預覽內容');
select ok(public.claim_followup_send(
  'f4000000-0000-4000-8000-000000000001', (select id from public.people where email = 't1-sales@example.test'),
  (select id from public.followups where case_id = 'f4000000-0000-4000-8000-000000000001'), 'f4000000-0000-4000-8000-000000000003',
  'f4000000-0000-4000-8000-000000000002', 'T1-FUP-SQL', '{"text":"寄出文字"}', '[]',
  '2026-10-19', '2026-10-14', null, 't1-sales@example.test', 'preview'
), '寄前寫入期限、需求單與信件內容');

reset role;
-- 模擬寄信出口完成；只在測試中造寄信紀錄，沒有呼叫 Gmail。
insert into public.mail_logs (id, client_code, case_id, ref_id, kind, actual_to, status, sent_on, gmail_thread_id)
select 'f4000000-0000-4000-8000-000000000004', f.client_code, f.case_id, f.id, f.kind,
  array['box@example.test'], 'sent', '2026-10-14', 'test-thread'
from public.followups f where f.case_id = 'f4000000-0000-4000-8000-000000000001';

set local role service_role;
select ok(public.finish_followup_send((select id from public.followups where case_id = 'f4000000-0000-4000-8000-000000000001'), '2026-10-19', '2026-10-14'), '從原寄信紀錄完成寄出');
select ok(public.finish_followup_send((select id from public.followups where case_id = 'f4000000-0000-4000-8000-000000000001'), '2026-10-19', '2026-10-14'), '完成紀錄可重試');
select is((select m.gmail_thread_id from public.followups f join public.mail_logs m on f.mail_log_id = m.id where f.case_id = 'f4000000-0000-4000-8000-000000000001'), 'test-thread', '追問連回 Gmail 郵件串');
select ok(public.record_followup_reply(
  'f4000000-0000-4000-8000-000000000001', (select id from public.people where email = 't1-sales@example.test'),
  (select id from public.followups where case_id = 'f4000000-0000-4000-8000-000000000001'), '2026-10-14'
), '把部分回覆也登記為已回覆');
select is((select reply_version_no from public.followups where case_id = 'f4000000-0000-4000-8000-000000000001'), 1, '保留回覆時的需求單版本');
select ok(public.record_followup_call(
  'f4000000-0000-4000-8000-000000000001', (select id from public.people where email = 't1-sales@example.test'), '向窗口確認信箱'
), '無窗口信箱時可記錄通話');

select public.import_followup_holidays('[{"date":"2026-10-09","weekday":"五","is_holiday":2,"source_year":2026}]', '2026-01-01');
select public.import_followup_holidays('[{"date":"2026-10-09","weekday":"五","is_holiday":2,"source_year":2026}]', '2026-02-01');
select is((select imported_at from public.holidays where date = '2026-10-09'), '2026-01-01'::timestamptz, '同一年度重跑不改未異動的資料');
reset role;
select is((select schedule from cron.job where jobname = 'followup-calendar-update'), '0 2 * * 1', '年度日曆每週檢查是否已公布');
select * from finish();
rollback;
