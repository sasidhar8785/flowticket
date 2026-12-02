-- Microsoft Teams "Outgoing webhook" entry (a channel member writes "@FlowTicket <text>"): a fifth inbound channel type next to
-- e-mail, webhook, slack and form. It reuses the channel table (sealed security token, URL token), the message ledger
-- (de-duplication of Teams retries) and the admin UI of the other channels.
ALTER TABLE inbound_channels DROP CONSTRAINT IF EXISTS inbound_channels_channel_type_check;
ALTER TABLE inbound_channels
    ADD CONSTRAINT inbound_channels_channel_type_check CHECK (channel_type IN ('email', 'webhook', 'slack', 'form', 'teams'));
