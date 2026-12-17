-- 素材匯入的資料庫測試（步驟 2 里程碑 2-a；設計 AC-8、AC-9、INV-1、INV-6）
-- 規則：INT-11、TECH-03、PERM-02、NFR-01、NFR-05。跑法：supabase test db
-- 自己準備虛構公司 XM、XN，整個檔案在一個交易裡，最後 rollback。
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.clients (code, name, industry, config_file, domain) values
  ('XM', '測試甲公司', '示範', '示範設定', 'xm.example.test'), ('XN', '測試乙公司', '示範', '示範設定', 'xn.example.test');
insert into public.people (id, client_code, name, system_role, email) values
  ('0a000000-0000-4000-8000-0000000000a1', 'XM', '業務甲', 'sales', 'xm-s1@example.test'),
  ('0a000000-0000-4000-8000-0000000000b1', 'XN', '業務丙', 'sales', 'xn-s1@example.test');
insert into public.material_batches (id, client_code) values
  ('4a000000-0000-4000-8000-0000000000a1', 'XM'), ('4a000000-0000-4000-8000-0000000000b1', 'XN');

create function pg_temp.login(p_email text, p_role text default 'authenticated') returns void language sql as $$
  select set_config('role', p_role, true), set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'email', p_email, 'role', p_role)::text, true)
$$;
create function pg_temp.add(p_client text, p_sha text, p_status text default 'pending') returns void language sql as $$
  insert into public.materials (client_code, batch_id, file_name, sha256, status)
  values (p_client, case p_client when 'XM' then '4a000000-0000-4000-8000-0000000000a1' else '4a000000-0000-4000-8000-0000000000b1' end::uuid, 'a.txt', p_sha, p_status)
$$;

select col_type_is('public', 'materials', 'content', 'jsonb', '有解碼後的內文（INT-01）');
select col_type_is('public', 'materials', 'material_time', 'time without time zone', '有素材時間');
select col_type_is('public', 'materials', 'identity', 'jsonb', '有認人結果');
select col_type_is('public', 'materials', 'attempts', 'integer', '有試過幾次（TECH-03）');

-- 同一份檔案只算一次（INT-11、NFR-01），各家分開算（PERM-02）
select lives_ok($$ select pg_temp.add('XM', 'sha-1') $$, '第一次上傳，類型還不知道也能記');
select throws_ok($$ select pg_temp.add('XM', 'sha-1') $$, '23505', null, '同公司同一份檔案不能有第二列');
select lives_ok($$ select pg_temp.add('XN', 'sha-1') $$, '別家上傳一樣的檔案是另一份');
with i as (insert into public.materials (client_code, batch_id, file_name, sha256) values ('XM', '4a000000-0000-4000-8000-0000000000a1', 'b.txt', 'sha-1')
  on conflict (client_code, sha256) do nothing returning 1) select is(count(*), 0::bigint, '重複時安靜略過，不蓋掉原本的') from i;
select throws_ok($$ insert into public.materials (client_code, batch_id, file_name) values ('XM', '4a000000-0000-4000-8000-0000000000b1', 'c.txt') $$, '23503', null, '不能放進別家的批次');

-- 狀態只有六種
select lives_ok(format('select pg_temp.add(%L, %L, %L)', 'XM', 'st-' || s, s), '狀態 ' || s) from unnest(array['pending', 'parsed', 'identified', 'done', 'skipped', 'failed']) s;
select throws_ok($$ select pg_temp.add('XM', 'sha-9', 'unknown') $$, '23514', null, '其他狀態不接受');

-- 同一家同時只有一個在處理（TECH-03）：後端用的就是這個更新
create function pg_temp.lock(p_client text, p_now timestamptz) returns bigint language sql as $$
  with u as (update public.clients set intake_lease_id = gen_random_uuid(), intake_lease_until = p_now + interval '170 seconds'
    where code = p_client and (intake_lease_until is null or intake_lease_until < p_now) returning 1) select count(*) from u
$$;
select is(pg_temp.lock('XM', '2026-12-17 10:00+08'), 1::bigint, '沒有人在處理，拿得到');
select is(pg_temp.lock('XM', '2026-12-17 10:01+08'), 0::bigint, '有人在處理，拿不到');
select is(pg_temp.lock('XN', '2026-12-17 10:01+08'), 1::bigint, '別家不受影響');
select is(pg_temp.lock('XM', '2026-12-17 10:03+08'), 1::bigint, '當掉的過了 170 秒自動失效');

-- 登入者只能看自己公司的，不能寫（PERM-02、NFR-05）
select pg_temp.login('xm-s1@example.test');
select ok((select count(*) from public.materials) > 0, '自己公司的素材讀得到');
select is((select count(*) from public.materials where client_code = 'XN'), 0::bigint, '別家的素材讀不到');
select throws_ok($$ select pg_temp.add('XM', 'sha-hack') $$, '42501', null, '登入者不能自己新增素材');
with u as (update public.materials set content = '{}' where client_code = 'XM' returning 1) select is(count(*), 0::bigint, '登入者改不到素材') from u;
select throws_ok($$ update public.clients set intake_lease_until = now() where code = 'XM' $$, '42501', null, '登入者不能動處理中的記號');

select * from finish();
rollback;
