-- notification-service analytics queries group by notification_queue.delivery_method, but the queue stores the
-- delivery channel in "channel" (email / sms / in_app / webhook). Expose the same value under the name the
-- analytics code uses instead of rewriting a dozen queries.
ALTER TABLE notification_queue ADD COLUMN IF NOT EXISTS delivery_method VARCHAR(20) GENERATED ALWAYS AS (channel) STORED;
