-- 本機試用的虛構資料：只在 supabase db reset 時載入，不會部署到雲端。
-- 三家虛構公司 T1～T3，每家業務、業務主管、總經理各一人，外加一個展示帳號。
-- 只用 @example.test 信箱；不放素材裡的公司名、人名、信箱（TECH-03）。
-- 雲端的真實名單由 Mindy 在 Supabase 後台匯入（_private/seed/roster.sql，不進 repo）。

insert into public.clients (code, name, short_name, industry, config_file, domain) values
  ('T1', '虛構一號公司', '一號', '示範產業一', '示範設定一', 't1.example.test'),
  ('T2', '虛構二號公司', '二號', '示範產業二', '示範設定二', 't2.example.test'),
  ('T3', '虛構三號公司', '三號', '示範產業三', '示範設定三', 't3.example.test');

-- 虛構公司沒有追蹤表，不用等既有案件匯入（INT-05）
update public.clients set has_legacy_cases = false;

insert into public.people (client_code, name, title, system_role, email) values
  ('T1', '業務一號',   '業務專員', 'sales',   't1-sales@example.test'),
  ('T1', '主管一號',   '業務主管', 'manager', 't1-manager@example.test'),
  ('T1', '總經理一號', '總經理',   'gm',      't1-gm@example.test'),
  ('T2', '業務二號',   '業務專員', 'sales',   't2-sales@example.test'),
  ('T2', '主管二號',   '業務主管', 'manager', 't2-manager@example.test'),
  ('T2', '總經理二號', '總經理',   'gm',      't2-gm@example.test'),
  ('T3', '業務三號',   '業務專員', 'sales',   't3-sales@example.test'),
  ('T3', '主管三號',   '業務主管', 'manager', 't3-manager@example.test'),
  ('T3', '總經理三號', '總經理',   'gm',      't3-gm@example.test');

-- 展示帳號（DEMO-02）：登入後從頁首切換成上面任何一位
insert into public.demo_accounts (email, note) values ('demo@example.test', '本機展示帳號');
