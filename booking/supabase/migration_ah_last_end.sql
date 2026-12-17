-- 時間外予約の「受付終了時刻」。終了がこの時刻(分)を超える枠は患者に出さない。
-- 既定 1320=22:00。null にすると制限なし。超えた枠を受け付けたい時はボードの「予約可」で開放する。
alter table public.settings add column if not exists ah_last_end_min int default 1320;
update public.settings set ah_last_end_min = 1320 where ah_last_end_min is null and id = 1;
