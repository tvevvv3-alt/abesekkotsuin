-- 川西整体院：13:00〜16:00を昼休み（予約不可）にする。
--  ・開始時刻リスト(class_starts)から 13/14/15時(780/840/900分)を除外
--    → 以降「予約枠に反映」しても昼休みが維持される
--  ・すでに作成済みの 13〜16時手前の解放枠(openings)を削除
--    → 再反映しなくても今すぐ予約画面に反映される
-- 開始時刻: 10,11,12,(昼休み),16,17,18,19,20 時
update services
  set class_starts = '600,660,720,960,1020,1080,1140,1200'
  where category = '川西整体院';

delete from openings o
  using services sv
  where o.service_id = sv.id
    and sv.category = '川西整体院'
    and o.start_min >= 780 and o.start_min < 960;  -- 13:00〜15:59 開始の枠を削除
