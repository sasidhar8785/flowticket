-- The notification worker records the provider message id and the delivery time on the queue row, but notification_queue
-- never had those columns. The UPDATE failed for every failed delivery, so the row stayed in "processing" forever and was
-- never retried (seen with SLA-breach e-mails).
ALTER TABLE notification_queue ADD COLUMN IF NOT EXISTS provider_message_id VARCHAR(255);
ALTER TABLE notification_queue ADD COLUMN IF NOT EXISTS delivery_time_ms INTEGER;
