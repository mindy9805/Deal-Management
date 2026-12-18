-- EXT-01、INT-03、INT-10、FUP-07、SEC-01、SEC-03、NFR-01、PERM-02：收回信的資料庫規則。
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- 虛構案件：追問信已寄出（沒有呼叫 Gmail）
insert into public.cases (id, client_code, case_no, customer_name, owner_person_id, contact_email, note)
select 'f9000000-0000-4000-8000-000000000001', 'T1', 'T1-REPLY-SQL', '虛構回信公司', id, 'window@example.com', null
from public.people where email = 't1-sales@example.test';
insert into public.requirement_versions (id, case_id, client_code, version_no)
values ('f9000000-0000-4000-8000-000000000002', 'f9000000-0000-4000-8000-000000000001', 'T1', 1);
insert into public.mail_logs (id, client_code, case_id, ref_id, kind, actual_to, status, sent_on, gmail_thread_id)
values ('f9000000-0000-4000-8000-000000000004', 'T1', 'f9000000-0000-4000-8000-000000000001', 'f9000000-0000-4000-8000-000000000003', 'followup', array['box@example.test'], 'sent', '2026-10-14', 'reply-thread');
insert into public.followups (id, client_code, case_id, seq, kind, status, sent_on, mail_log_id, requirement_version_id)
values ('f9000000-0000-4000-8000-000000000003', 'T1', 'f9000000-0000-4000-8000-000000000001', 1, 'followup', 'sent', '2026-10-14', 'f9000000-0000-4000-8000-000000000004', 'f9000000-0000-4000-8000-000000000002');

create temp table args as select
  jsonb_build_object('gmail_message_id', 'g-1', 'gmail_thread_id', 'reply-thread', 'from_address', 'window@example.com',
    'subject', 'Re: T1-REPLY-SQL 想再跟您確認幾件事', 'received_at', '2026-12-21T06:05:00Z', 'status', 'saved') as mail,
  jsonb_build_object('file_name', '客戶回信 2026-12-21 14:05 window@example.com「Re」', 'material_date', '2026-10-14', 'material_time', '14:05',
    'sha256', repeat('a', 64), 'content', jsonb_build_object('text', '預算 120 萬', 'reply', jsonb_build_object('seq', 1)),
    'identity', jsonb_build_object('email', 'window@example.com'), 'screened_at', '2026-12-21T06:06:00Z',
    'suspicious', false) as material;
grant select on args to service_role;

select ok(not has_function_privilege('authenticated', 'public.save_reply(text,jsonb,uuid,jsonb,date,text)', 'execute'), '前端不能自己寫回信');
select ok(not has_function_privilege('anon', 'public.save_reply(text,jsonb,uuid,jsonb,date,text)', 'execute'), '未登入者不能寫回信');
select ok(not has_function_privilege('authenticated', 'app.mark_followup_replied(uuid,uuid,date,uuid)', 'execute'), '前端不能直接標已回覆');

set local role service_role;
select throws_ok(
  $$ select public.save_reply('T2', (select mail from args), 'f9000000-0000-4000-8000-000000000001', (select material from args), '2026-10-14', null) $$,
  '22023', null, '案件不是這家公司的就擋下（PERM-02）');

select is(public.save_reply('T1', (select mail from args), 'f9000000-0000-4000-8000-000000000001', (select material from args), '2026-10-14', null)->>'status',
  'saved', '收下回信');
select is((select count(*)::int from public.materials where case_id = 'f9000000-0000-4000-8000-000000000001' and kind = 'email' and status = 'done' and assign_status = 'auto' and screened_at is not null), 1, '回信存成已歸戶、查過可疑的客戶來信');
select is((select b.source || ':' || b.status || ':' || b.done || '/' || b.total from public.material_batches b join public.materials m on m.batch_id = b.id where m.case_id = 'f9000000-0000-4000-8000-000000000001'), 'reply:done:1/1', '批次記成回信、不算上傳');
select is((select status || ':' || replied_on || ':' || reply_version_no from public.followups where id = 'f9000000-0000-4000-8000-000000000003'), 'replied:2026-10-14:1', '追問標已回覆並記下版本（FUP-07）');
select is((select m.status || ':' || (m.material_id is not null) from public.inbound_mails m where m.gmail_message_id = 'g-1'), 'saved:true', '收信紀錄連到素材');
select is((select count(*)::int from public.audit_logs where case_id = 'f9000000-0000-4000-8000-000000000001' and action = 'followup_reply_recorded' and acting_person_id is null), 1, '異動紀錄記成系統');

select is(public.save_reply('T1', (select mail from args), 'f9000000-0000-4000-8000-000000000001', (select material from args), '2026-10-14', null)->>'duplicate',
  'true', '同一封第二次什麼都不做（NFR-01）');
select is((select count(*)::int from public.materials where case_id = 'f9000000-0000-4000-8000-000000000001'), 1, '素材仍只有一份');
reset role;

select ok(not app.tainted_email('f9000000-0000-4000-8000-000000000001', 'window@example.com'), '正常回信不會讓客戶窗口信箱變不安全（SEC-03）');

-- 重試中的信：先記次數，之後可以改成收下
set local role service_role;
select is(public.save_reply('T1', (select mail from args) || '{"gmail_message_id":"g-2","status":"retry","attempts":1}', 'f9000000-0000-4000-8000-000000000001', null, null, null)->>'status', 'retry', '檢查沒完成先記下');
select is((select attempts from public.inbound_mails where gmail_message_id = 'g-2'), 1, '記下試過幾次');
select is(public.save_reply('T1', (select mail from args) || '{"gmail_message_id":"g-2","status":"ignored","reason":"案件已結案"}', 'f9000000-0000-4000-8000-000000000001', null, null, null)->>'status', 'ignored', '重試中的可以改成最後結果');

-- 自動回覆：只記到案件備註，不算已回覆（INT-03）
select is(public.save_reply('T1', (select mail from args) || '{"gmail_message_id":"g-3","status":"auto_reply"}', 'f9000000-0000-4000-8000-000000000001', null, null, '【自動回覆】休假中')->>'status', 'auto_reply', '自動回覆');
select ok((select note like '%【自動回覆】休假中%' from public.cases where id = 'f9000000-0000-4000-8000-000000000001'), '寫進案件備註');
reset role;

-- 下一封催辦正在寄：這次什麼都不寫，下次再收
update public.followups set status = 'sent', replied_on = null, reply_version_no = null where id = 'f9000000-0000-4000-8000-000000000003';
insert into public.followups (id, client_code, case_id, seq, kind, status, send_claim)
values ('f9000000-0000-4000-8000-000000000005', 'T1', 'f9000000-0000-4000-8000-000000000001', 2, 'overdue', 'draft', 'f9000000-0000-4000-8000-000000000006');
set local role service_role;
select is(public.save_reply('T1', (select mail from args) || '{"gmail_message_id":"g-4"}', 'f9000000-0000-4000-8000-000000000001', (select material from args) || jsonb_build_object('sha256', repeat('b', 64)), '2026-10-14', null)->>'status', 'busy', '催辦寄送中先不收');
select is((select count(*)::int from public.inbound_mails where gmail_message_id = 'g-4'), 0, '忙碌時不留紀錄');
reset role;
update public.followups set send_claim = null where id = 'f9000000-0000-4000-8000-000000000005';

-- 回信日期早於寄出日（基準日被改早）：只記收下，不回填
set local role service_role;
select is(public.save_reply('T1', (select mail from args) || '{"gmail_message_id":"g-5"}', 'f9000000-0000-4000-8000-000000000001', (select material from args) || jsonb_build_object('sha256', repeat('c', 64)), '2026-10-13', null)->>'status', 'needs_confirm', '日期不合理交給業務看');
select is((select count(*)::int from public.materials where case_id = 'f9000000-0000-4000-8000-000000000001'), 1, '沒有回填素材');
reset role;

-- 同一份信有人先手動上傳、歸到別的地方：不能標已回覆（F11）
insert into public.material_batches (id, client_code, total, done, status) values ('f9000000-0000-4000-8000-000000000007', 'T1', 1, 1, 'done');
insert into public.materials (client_code, batch_id, kind, file_name, sha256, status) values ('T1', 'f9000000-0000-4000-8000-000000000007', 'email', '手動上傳.eml', repeat('d', 64), 'done');
set local role service_role;
select is(public.save_reply('T1', (select mail from args) || '{"gmail_message_id":"g-6"}', 'f9000000-0000-4000-8000-000000000001', (select material from args) || jsonb_build_object('sha256', repeat('d', 64)), '2026-10-14', null)->>'status', 'needs_confirm', '手動上傳過、沒歸到這案');
reset role;
select is((select status from public.followups where id = 'f9000000-0000-4000-8000-000000000003'), 'sent', '沒有素材就不標已回覆');

-- 重試中的信不能被別家公司接走（PERM-02）
insert into public.cases (id, client_code, case_no, customer_name, owner_person_id)
select 'f9000000-0000-4000-8000-000000000008', 'T2', 'T2-REPLY-SQL', '虛構他家公司', id from public.people where email = 't2-sales@example.test';
set local role service_role;
select is(public.save_reply('T1', (select mail from args) || '{"gmail_message_id":"g-7","status":"retry","attempts":1}', 'f9000000-0000-4000-8000-000000000001', null, null, null)->>'status', 'retry', '先記重試');
select is(public.save_reply('T2', (select mail from args) || '{"gmail_message_id":"g-7","status":"ignored"}', 'f9000000-0000-4000-8000-000000000008', null, null, null)->>'duplicate', 'true', '別家拿不走');
reset role;
select is((select client_code || ':' || status from public.inbound_mails where gmail_message_id = 'g-7'), 'T1:retry', '紀錄還是原公司的');

select * from finish();
rollback;
