-- POST/PUT /api/notifications/:id/read upserts into notification_analytics with ON CONFLICT (notification_id),
-- which needs a unique index (marking a notification as read answered 500: "no unique or exclusion constraint").
DELETE FROM notification_analytics a USING notification_analytics b
 WHERE a.ctid < b.ctid AND a.notification_id = b.notification_id;
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_analytics_notification ON notification_analytics (notification_id);
