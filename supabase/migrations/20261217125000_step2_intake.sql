-- 步驟 2 里程碑 2-a：素材上傳、解碼結果、重複只算一次、分批進度
-- 規則：INT-01、INT-08、INT-11、TECH-03、PERM-02、NFR-01；設計 A-072 R-1、R-12
-- 只加欄位與限制，不動已有的資料；列級權限不變（登入者只能讀自己公司的素材，寫入只有後端）

alter table public.materials
  add column material_time time,   -- 素材時間（台灣）；筆記沒有
  add column content  jsonb,       -- 解碼後：text 內文、from 寄件人、subject 主旨、author 錄音者／記錄者、forward_note 轉寄人寫的話…
  add column identity jsonb,       -- 認人結果：companies 公司寫法、contact 窗口、email 信箱
  add column attempts int not null default 0;  -- 這一步試過幾次（三次才算失敗）
-- 剛上傳時還不知道是錄音還是筆記；格式不支援的（INT-08）永遠不知道
alter table public.materials alter column kind drop not null;

-- pending 已收 → parsed 已讀 → identified 已認人 → done 已歸戶／skipped 已略過；failed 處理失敗
alter table public.materials add constraint materials_status_check
  check (status in ('pending', 'parsed', 'identified', 'done', 'skipped', 'failed'));
-- 同一家公司、同一份檔案只有一列（INT-11、NFR-01）
alter table public.materials add constraint materials_once unique (client_code, sha256);
create index materials_waiting on public.materials (client_code, created_at) where status in ('pending', 'parsed');

-- 同一家同時只有一個處理程序；當掉時過了 intake_lease_until 自動失效（TECH-03）
alter table public.clients
  add column intake_lease_id    uuid,
  add column intake_lease_until timestamptz;
