-- notification_analytics rows are written both for queue notifications and (when a user opens one) for in-app
-- notifications, whose ids live in in_app_notifications, not notification_queue. The foreign key to
-- notification_queue made "mark as read" answer 500 for every in-app notification.
ALTER TABLE notification_analytics DROP CONSTRAINT IF EXISTS notification_analytics_notification_id_fkey;
