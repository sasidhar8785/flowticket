import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const access = require('../../microservices/files-service/ticket-access.js');

const TENANT = 't-1';
const me = { userId: 'u-me', tenantId: TENANT, role: 'viewer', email: 'me@example.test' };
const agent = { userId: 'u-agent', tenantId: TENANT, role: 'agent' };
const admin = { userId: 'u-admin', tenantId: TENANT, role: 'tenant_admin' };

function db({ tickets = [], comments = [] } = {}) {
  return {
    query: vi.fn(async (sql, p) => {
      const q = sql.replace(/\s+/g, ' ');
      if (/FROM tickets t WHERE t\.id = \$1 AND t\.tenant_id = \$2/.test(q)) {
        return { rows: tickets.filter((t) => t.id === p[0] && t.tenant_id === p[1]) };
      }
      if (/SELECT is_internal FROM comments WHERE id = \$1/.test(q)) return { rows: comments.filter((c) => c.id === p[0]) };
      if (/SELECT id, user_id, is_internal FROM comments/.test(q)) {
        return { rows: comments.filter((c) => c.id === p[0] && c.ticket_id === p[1] && c.tenant_id === p[2]) };
      }
      if (/INSERT INTO ticket_activities/.test(q)) return { rows: [] };
      throw new Error(`unexpected SQL ${q}`);
    }),
  };
}
const tickets = [
  { id: 'T-MINE', tenant_id: TENANT, created_by: 'u-me', assigned_to: 'u-agent' },
  { id: 'T-THEIRS', tenant_id: TENANT, created_by: 'someone', assigned_to: null },
  { id: 'T-MAIL', tenant_id: TENANT, created_by: 'bot', requester_email: 'Me@Example.test' },
  { id: 'T-FOREIGN', tenant_id: 'other', created_by: 'u-me' },
];

describe('getTicketForUser', () => {
  it('lets staff reach any ticket of their tenant and nothing outside it', async () => {
    const d = db({ tickets });
    expect((await access.getTicketForUser(d, 'T-THEIRS', agent)).status).toBe('ok');
    expect((await access.getTicketForUser(d, 'T-MINE', admin)).status).toBe('ok');
    expect((await access.getTicketForUser(d, 'T-FOREIGN', agent)).status).toBe('not_found');
    expect((await access.getTicketForUser(d, 'NOPE', agent)).status).toBe('not_found');
  });

  it('restricts customers to tickets they requested (created_by or requester e-mail)', async () => {
    const d = db({ tickets });
    expect((await access.getTicketForUser(d, 'T-MINE', me)).status).toBe('ok');
    expect((await access.getTicketForUser(d, 'T-MAIL', me)).status).toBe('ok');
    expect((await access.getTicketForUser(d, 'T-THEIRS', me)).status).toBe('not_found');
    expect((await access.getTicketForUser(d, 'T-FOREIGN', me)).status).toBe('not_found');
  });

  it('treats a missing / unknown role as a customer', async () => {
    const d = db({ tickets });
    expect((await access.getTicketForUser(d, 'T-THEIRS', { userId: 'x', tenantId: TENANT })).status).toBe('not_found');
    expect((await access.getTicketForUser(d, 'T-THEIRS', { userId: 'x', tenantId: TENANT, role: 'customer' })).status).toBe('not_found');
  });
});

describe('canViewAttachment', () => {
  const file = (over = {}) => ({ id: 'f1', ticket_id: 'T-MINE', tenant_id: TENANT, comment_id: null, ...over });
  const comments = [{ id: 1, ticket_id: 'T-MINE', tenant_id: TENANT, user_id: 'u-agent', is_internal: true }, { id: 2, ticket_id: 'T-MINE', tenant_id: TENANT, user_id: 'u-agent', is_internal: false }];

  it('staff see everything in the tenant, including attachments of internal notes', async () => {
    const d = db({ tickets, comments });
    expect(await access.canViewAttachment(d, agent, file({ comment_id: 1 }))).toBe(true);
    expect(await access.canViewAttachment(d, agent, file({ ticket_id: 'T-THEIRS' }))).toBe(true);
  });

  it('never crosses tenants', async () => {
    expect(await access.canViewAttachment(db({ tickets, comments }), agent, file({ tenant_id: 'other' }))).toBe(false);
  });

  it('customers see attachments of their own tickets unless they belong to an internal note', async () => {
    const d = db({ tickets, comments });
    expect(await access.canViewAttachment(d, me, file())).toBe(true);
    expect(await access.canViewAttachment(d, me, file({ comment_id: 2 }))).toBe(true);
    expect(await access.canViewAttachment(d, me, file({ comment_id: 1 }))).toBe(false);
    expect(await access.canViewAttachment(d, me, file({ ticket_id: 'T-THEIRS' }))).toBe(false);
  });
});

describe('getCommentForAttachment', () => {
  const comments = [
    { id: 1, ticket_id: 'T-MINE', tenant_id: TENANT, user_id: 'u-agent', is_internal: true },
    { id: 2, ticket_id: 'T-MINE', tenant_id: TENANT, user_id: 'u-me', is_internal: false },
  ];
  it('only the comment author (or an admin) may attach files to a comment', async () => {
    const d = db({ tickets, comments });
    expect(await access.getCommentForAttachment(d, { commentId: '1', ticketId: 'T-MINE', user: agent })).toMatchObject({ id: 1 });
    expect(await access.getCommentForAttachment(d, { commentId: 1, ticketId: 'T-MINE', user: admin })).toMatchObject({ id: 1 });
    expect(await access.getCommentForAttachment(d, { commentId: 2, ticketId: 'T-MINE', user: me })).toMatchObject({ id: 2 });
    expect(await access.getCommentForAttachment(d, { commentId: 2, ticketId: 'T-MINE', user: agent })).toBeNull();
  });

  it('customers cannot target internal notes; ids must belong to the ticket', async () => {
    const d = db({ tickets, comments });
    expect(await access.getCommentForAttachment(d, { commentId: 1, ticketId: 'T-MINE', user: me })).toBeNull();
    expect(await access.getCommentForAttachment(d, { commentId: 2, ticketId: 'T-THEIRS', user: me })).toBeNull();
    expect(await access.getCommentForAttachment(d, { commentId: 'abc', ticketId: 'T-MINE', user: me })).toBeNull();
    expect(await access.getCommentForAttachment(d, { commentId: -3, ticketId: 'T-MINE', user: me })).toBeNull();
  });
});

describe('recordAttachmentActivity', () => {
  it('records the internal flag of the comment and never throws', async () => {
    const d = db();
    await access.recordAttachmentActivity(d, {
      action: 'attachment_added', ticketId: 'T-MINE', userId: 'u-agent',
      file: { id: 'f', name: 'a.pdf', size: '12', mimeType: 'application/pdf' }, commentRow: { id: 7, is_internal: true },
    });
    const details = JSON.parse(d.query.mock.calls[0][1][3]);
    expect(details).toEqual({ fileId: 'f', filename: 'a.pdf', size: 12, mimeType: 'application/pdf', commentId: 7, is_internal: true });
    d.query.mockRejectedValueOnce(new Error('db down'));
    await expect(access.recordAttachmentActivity(d, { action: 'attachment_removed', ticketId: 'T', userId: 'u', file: { id: 'f' }, commentRow: null })).resolves.toBeUndefined();
  });
});

describe('files-service wiring', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('../../microservices/files-service/server.js', import.meta.url)), 'utf8');
  it('routes that serve or list ticket files go through the access rules', () => {
    expect(source).toContain("access.getTicketForUser(db, ticketId, req.user)");
    expect(source.match(/access\.canViewAttachment\(db, req\.user, result\.rows\[0\]\)/g)?.length).toBeGreaterThanOrEqual(2);
    expect(source).toContain('comment_id IS NULL OR NOT EXISTS');
    expect(source).toContain("res.setHeader('X-Content-Type-Options', 'nosniff')");
  });
});
