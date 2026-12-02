-- notification_queue / in_app_notifications.source_entity_id was UUID, but the entity most notifications point at is
-- a ticket whose id is text ('TICK-001'). Every ticket event notification therefore failed with
-- "invalid input syntax for type uuid" (HTTP 500 from POST /api/notifications). Store the id as text.
ALTER TABLE notification_queue ALTER COLUMN source_entity_id TYPE VARCHAR(100) USING source_entity_id::text;
ALTER TABLE in_app_notifications ALTER COLUMN source_entity_id TYPE VARCHAR(100) USING source_entity_id::text;
