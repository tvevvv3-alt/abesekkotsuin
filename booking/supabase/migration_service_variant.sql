-- =====================================================================
--  メニューの「時間バリエーション」対応
--   同じ variant_group を持つメニューを、患者の予約画面で 1 カードにまとめ、
--   タップすると variant_label（例: 20分 / 40分）で選べるようにする。
--   予約エンジン・料金・工程・サーバRPCは各メニュー単体のまま（＝無改修で安全）。
-- =====================================================================
alter table public.services add column if not exists variant_group text; -- 同じ値同士を1カードにまとめる（空=通常メニュー）
alter table public.services add column if not exists variant_label text; -- カード内の時間選択の表示（例: 20分 / 40分）
