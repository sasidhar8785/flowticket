-- Custom field data sources of type "webhook": the encrypted signing secret and delivery counters of the push endpoint
-- (POST /api/custom-field-hooks/:id). Database and file sources keep their settings in the existing db_config / file_config.
ALTER TABLE custom_field_data_sources ADD COLUMN IF NOT EXISTS webhook_config JSONB DEFAULT '{}';
