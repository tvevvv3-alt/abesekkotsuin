-- 既存の川西売上を「川西院」集計バケットに寄せる（過去分の付け替え）。
--  これまで施術50/30分の川西予約の売上が担当者側に保存されていたため、
--  川西院カードに入っていなかった。川西予約に紐づく売上の staff_id を、
--  アプリが川西バケットに使う代表サービス（川西整体院カテゴリーで active かつ
--  sort_order 最小）の id に付け替える。
update sales s
  set staff_id = (
    select id from services
    where category = '川西整体院' and active = true
    order by sort_order
    limit 1
  )
  where s.appointment_id in (
    select a.id from appointments a
    join services sv on sv.id = a.service_id
    where sv.category = '川西整体院'
  )
  and s.staff_id is distinct from (
    select id from services
    where category = '川西整体院' and active = true
    order by sort_order
    limit 1
  );
