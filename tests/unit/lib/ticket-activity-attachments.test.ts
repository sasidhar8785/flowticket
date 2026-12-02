import { describe, it, expect } from 'vitest';
import type { TicketActivity } from '@/services/ticketService';
import { describeActivity, describeByline, withCreatedEvent } from '@/lib/ticket-activity';
import { formatFileSize, isPreviewable, previewKind, safeFileName, validateUploads, looksLikePdf } from '@/lib/attachments';

const activity = (over: Partial<TicketActivity>): TicketActivity => ({
  id: 'a', type: 'status_changed', createdAt: '2026-12-01T10:00:00Z', actor: { id: 'u1', name: 'Ann Agent', email: null },
  source: 'user', workflow: null, field: null, from: null, to: null, comment: null, attachment: null, changes: null, ...over,
});

describe('describeActivity', () => {
  it('status and priority changes show from -> to with readable labels', () => {
    expect(describeActivity(activity({ type: 'status_changed', from: 'open', to: 'in_progress' })).title).toBe('Status changed from Open to In progress');
    expect(describeActivity(activity({ type: 'status_changed', from: 'in_progress', to: 'waiting' })).title).toBe('Status changed from In progress to Waiting for customer');
    expect(describeActivity(activity({ type: 'priority_changed', from: 'medium', to: 'critical' })).title).toBe('Priority changed from Medium to Critical');
  });

  it('assignee changes read naturally', () => {
    expect(describeActivity(activity({ type: 'assignee_changed', from: null, to: { id: 'u2', name: 'Bob' } })).title).toBe('Assigned to Bob');
    expect(describeActivity(activity({ type: 'assignee_changed', from: { id: 'u1', name: 'Ann' }, to: { id: 'u2', name: 'Bob' } })).title).toBe('Reassigned from Ann to Bob');
    expect(describeActivity(activity({ type: 'assignee_changed', from: { id: 'u1', name: 'Ann' }, to: null })).title).toBe('Unassigned (was Ann)');
  });

  it('comments, internal notes and attachments', () => {
    const reply = describeActivity(activity({ type: 'comment_added', comment: { id: 1, excerpt: 'Hello there', isInternal: false } }));
    expect(reply).toMatchObject({ kind: 'comment', title: 'Replied', detail: 'Hello there', internal: false });
    const note = describeActivity(activity({ type: 'comment_added', comment: { id: 2, excerpt: 'Call vendor', isInternal: true } }));
    expect(note).toMatchObject({ kind: 'internal-note', title: 'Added an internal note', internal: true });
    const file = describeActivity(activity({ type: 'attachment_added', attachment: { id: 'f', name: 'log.txt', size: 3, mimeType: 'text/plain' } }));
    expect(file).toMatchObject({ kind: 'attachment', title: 'Attached a file', detail: 'log.txt' });
  });

  it('workflow actions are attributed "by Workflow X"', () => {
    const wf = activity({ type: 'status_changed', source: 'workflow', workflow: { id: 'w1', name: 'Auto triage' }, actor: null, from: 'open', to: 'waiting' });
    expect(describeByline(wf)).toBe('by Workflow Auto triage');
    expect(describeActivity(wf)).toMatchObject({ kind: 'workflow', byline: 'by Workflow Auto triage' });
    expect(describeByline(activity({ source: 'workflow', workflow: { id: 'x', name: null } }))).toBe('by a workflow');
    expect(describeByline(activity({ source: 'system' }))).toBe('Automatic update');
    expect(describeByline(activity({ actor: null }))).toBe('by someone');
  });

  it('bulk updates and unknown types do not crash', () => {
    expect(describeActivity(activity({ type: 'ticket_updated', changes: { status: 'closed', assigned_to: 'u1' } })).title).toBe('Updated in bulk: status to Closed, assigned to to u1');
    expect(describeActivity(activity({ type: 'something_new' })).title).toBe('Something new');
    expect(describeActivity(activity({ type: 'ticket_created' })).title).toBe('Ticket created');
  });
});

describe('withCreatedEvent', () => {
  it('appends a synthetic created event for tickets without one, once', () => {
    const list = [activity({ id: '1' })];
    const out = withCreatedEvent(list, { id: 'T-1', createdAt: '2026-11-01T00:00:00Z', created_by_name: 'Cora' });
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({ type: 'ticket_created', actor: { name: 'Cora' } });
    expect(withCreatedEvent(out, { id: 'T-1', createdAt: '2026-11-01T00:00:00Z' })).toHaveLength(2);
    expect(withCreatedEvent(list, { id: 'T-1' })).toHaveLength(1);
  });
});

describe('attachment helpers', () => {
  it('previews only safe image types and PDF', () => {
    expect(previewKind('image/png')).toBe('image');
    expect(previewKind('IMAGE/JPEG; charset=binary')).toBe('image');
    expect(previewKind('application/pdf')).toBe('pdf');
    for (const type of ['image/svg+xml', 'text/html', 'application/zip', 'text/plain', '', null, undefined]) expect(isPreviewable(type as never), String(type)).toBe(false);
  });

  it('formats sizes', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(2048)).toBe('2.0 KB');
    expect(formatFileSize(15 * 1024 * 1024)).toBe('15 MB');
    expect(formatFileSize('abc')).toBe('0 B');
  });

  it('makes safe download names', () => {
    expect(safeFileName('../../etc/passwd')).toBe('.._.._etc_passwd');
    expect(safeFileName('a"b<c>.pdf')).toBe('a_b_c_.pdf');
    expect(safeFileName('line\nbreak')).toBe('line_break');
    expect(safeFileName('')).toBe('download');
    expect(safeFileName('x'.repeat(500))).toHaveLength(200);
  });

  it('validates uploads against the server limits', () => {
    const file = (name: string, type: string, size = 10) => new File([new Uint8Array(size)], name, { type });
    const { ok, problems } = validateUploads([file('a.png', 'image/png'), file('b.exe', 'application/x-msdownload'), file('c.pdf', 'application/pdf')]);
    expect(ok.map((f) => f.name)).toEqual(['a.png', 'c.pdf']);
    expect(problems).toHaveLength(1);
    const many = validateUploads(Array.from({ length: 12 }, (_, i) => file(`f${i}.txt`, 'text/plain')), 10);
    expect(many.ok).toHaveLength(10);
    expect(many.problems[0]).toMatch(/Only 10 files/);
  });

  it('recognises real PDFs by their signature', async () => {
    expect(await looksLikePdf(new Blob(['%PDF-1.7 ...']))).toBe(true);
    expect(await looksLikePdf(new Blob(['<html><script>alert(1)</script>']))).toBe(false);
  });
});
