-- 送信に2分以上かかる間、毎分のCronが残件を同じIDでQueueへ積み直していた。
-- Queueへ投入した時刻を記録し、猶予を過ぎても未claimの行だけを再投入できるようにする。
ALTER TABLE notification_push_deliveries ADD COLUMN enqueued_at TEXT;
