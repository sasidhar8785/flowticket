-- Internal notes, comment editing, attachments linked to comments and a faster ticket timeline.
--
-- comments.is_internal   true = internal note: visible to staff (agent, tenant_admin, global_admin) only.
--                        Customers (role viewer) never receive internal comments from any endpoint.
-- comments.edited_at     set when the author (or an admin) edits the comment text.
-- ticket_attachments.comment_id
--                        optional link from an attachment to the reply / internal note it was sent with.
--                        Attachments of an internal note are hidden from customers like the note itself.

ALTER TABLE comments ADD COLUMN IF NOT EXISTS is_internal BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE comments ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;

-- Comments created by workflows used to record "internal" only inside the activity row (the comments table had no
-- visibility column), so a customer could read them. Carry that choice over to the new column.
UPDATE comments c
   SET is_internal = true
  FROM ticket_activities a
 WHERE a.ticket_id = c.ticket_id
   AND a.action = 'comment_added'
   AND a.details ->> 'commentType' = 'internal'
   AND a.details ->> 'commentId' = c.id::text
   AND c.is_internal = false;

CREATE INDEX IF NOT EXISTS idx_comments_ticket_visibility ON comments (ticket_id, is_internal, created_at);

ALTER TABLE ticket_attachments ADD COLUMN IF NOT EXISTS comment_id INTEGER REFERENCES comments(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_ticket_attachments_comment_id ON ticket_attachments (comment_id) WHERE comment_id IS NOT NULL;

-- Timeline: newest-first pages per ticket.
CREATE INDEX IF NOT EXISTS idx_ticket_activities_ticket_created ON ticket_activities (ticket_id, created_at DESC);

-- Customer scoping: "my tickets" within a tenant.
CREATE INDEX IF NOT EXISTS idx_tickets_tenant_created_by ON tickets (tenant_id, created_by);
