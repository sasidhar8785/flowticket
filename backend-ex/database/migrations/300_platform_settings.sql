-- Platform-wide switches managed by global administrators (Admin > Settings > Quick settings).
-- One row per setting; the value is JSON so a setting can carry more than a flag (e.g. the maintenance message).
--   maintenance_mode         {"enabled": false, "message": "..."}   enforced by the API gateway (503 for everyone but global admins)
--   debug_mode               {"enabled": false}                       verbose logging in every service (shared/logger.js, shared/platform-settings.js)
--   email_notifications      {"enabled": true}                        global switch of the notification-service e-mail channel
--   auto_approve_users       {"enabled": true}                        open sign-ups become users at once (off: they wait in User approvals); only used with SIGNUP_MODE=open
-- Read by shared/platform-settings.js (5 second cache) from the gateway, notification-service and auth-service.

CREATE TABLE IF NOT EXISTS platform_settings (
    setting_key VARCHAR(100) PRIMARY KEY,
    value       JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_by  UUID,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO platform_settings (setting_key, value) VALUES
    ('maintenance_mode',    '{"enabled": false, "message": "FlowTicket is undergoing scheduled maintenance. Please try again in a few minutes."}'::jsonb),
    ('debug_mode',          '{"enabled": false}'::jsonb),
    ('email_notifications', '{"enabled": true}'::jsonb),
    ('auto_approve_users',  '{"enabled": true}'::jsonb)
ON CONFLICT (setting_key) DO NOTHING;
