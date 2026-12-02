import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import {
  planAssignments, parseStatusFilter, needsStatusChange, describeTicketMove, statusWord, MAX_ASSIGN_BATCH,
} from '../../microservices/board-service/lib/board-logic.js';
import { validate } from '../../shared/validate.js';
import { updateTicketSchema } from '../../microservices/ticket-service/lib/input.js';
import { diffTicketChanges } from '../../microservices/ticket-service/lib/activity.js';

const columns = [
  { id: 'todo', name: 'To do', mapped_status: 'open' },
  { id: 'doing', name: 'Doing', mapped_status: 'in_progress', wipLimit: 2 },
  { id: 'done', name: 'Done', mapped_status: 'resolved' },
];

describe('adding existing tickets to a board you fill by hand', () => {
  it('puts each ticket in the column that shows its status', () => {
    const { add, skipped } = planAssignments({
      tickets: [{ id: 'T-1', status: 'open' }, { id: 'T-2', status: 'in_progress' }, { id: 'T-3', status: 'closed' }],
      columns, counts: new Map(), onBoard: new Set(),
    });
    expect(add.map((a) => [a.id, a.columnId])).toEqual([['T-1', 'todo'], ['T-2', 'doing'], ['T-3', 'done']]);
    expect(skipped).toEqual([]);
  });

  it('skips tickets that are already on the board, with a reason', () => {
    const { add, skipped } = planAssignments({ tickets: [{ id: 'T-1', status: 'open' }], columns, counts: new Map(), onBoard: new Set(['T-1']) });
    expect(add).toEqual([]);
    expect(skipped[0]).toMatchObject({ id: 'T-1', reason: 'already' });
  });

  it('skips tickets no column shows and says which status', () => {
    const { add, skipped } = planAssignments({ tickets: [{ id: 'T-9', status: 'waiting' }], columns, counts: new Map(), onBoard: new Set() });
    expect(add).toEqual([]);
    expect(skipped[0].reason).toBe('no_column');
    expect(skipped[0].message).toMatch(/waiting for customer/);
  });

  it('counts the tickets added earlier in the same batch against the work-in-progress limit', () => {
    const { add, skipped } = planAssignments({
      tickets: [{ id: 'A', status: 'in_progress' }, { id: 'B', status: 'in_progress' }, { id: 'C', status: 'in_progress' }, { id: 'D', status: 'open' }],
      columns, counts: new Map([['doing', 1]]), onBoard: new Set(),
    });
    expect(add.map((a) => a.id)).toEqual(['A', 'D']);
    expect(skipped.map((s) => [s.id, s.reason])).toEqual([['B', 'full'], ['C', 'full']]);
    expect(skipped[0].message).toMatch(/"Doing" is full \(2 of 2\)/);
  });

  it('caps a batch and parses the status filter', () => {
    expect(MAX_ASSIGN_BATCH).toBe(50);
    expect(parseStatusFilter('')).toEqual([]);
    expect(parseStatusFilter(undefined)).toEqual([]);
    expect(parseStatusFilter('any')).toEqual([]);
    expect(parseStatusFilter('open, in_progress,open')).toEqual(['open', 'in_progress']);
    expect(parseStatusFilter('open,banana')).toBeNull();
  });
});

describe('moving a ticket card to a column of another board', () => {
  const target = { id: 'b2', name: 'Sprint' };
  const cols = [{ id: 'a', mapped_status: 'open' }, { id: 'b', mapped_status: 'in_progress' }, { id: 'c', mapped_status: 'resolved' }];

  it('changes the status when the column shows a different one, and keeps it when the column already shows it', () => {
    expect(needsStatusChange(cols, 'b', 'open')).toBe(true);
    expect(needsStatusChange(cols, 'a', 'open')).toBe(false);
    expect(needsStatusChange(cols, 'c', 'closed')).toBe(false); // closed tickets already show in the done column
    expect(needsStatusChange(cols, 'a', 'waiting')).toBe(true); // no column shows it: landing here sets the status
  });

  it('a hand-filled source board loses the reference; a status board keeps showing the ticket', () => {
    const fromHand = describeTicketMove({ source: { id: 'b1', name: 'Mine', isManual: true }, target, columns: cols, targetColumn: cols[1], fromStatus: 'open' });
    expect(fromHand.statusChange).toBe(true);
    expect(fromHand.toStatus).toBe('in_progress');
    expect(fromHand.lines).toEqual(['Its status changes from Open to In progress.', 'It leaves "Mine".']);

    const fromStatusBoard = describeTicketMove({ source: { id: 'tb', name: 'Tickets Board', isManual: false }, target, columns: cols, targetColumn: cols[0], fromStatus: 'open' });
    expect(fromStatusBoard.statusChange).toBe(false);
    expect(fromStatusBoard.lines).toEqual(['Its status stays the same.', 'It stays on "Tickets Board", which shows tickets by status.']);
  });

  it('names statuses in plain words', () => {
    expect(statusWord('waiting')).toBe('Waiting for customer');
    expect(statusWord('in_progress')).toBe('In progress');
  });
});

describe('board-service routes (source checks)', () => {
  const source = fs.readFileSync(new URL('../../microservices/board-service/server.js', import.meta.url), 'utf8');

  it('does not require a uuid for cardId: ticket cards are ticket ids such as TICK-123', () => {
    const line = source.split('\n').find((l) => l.startsWith('uuidParams(app'));
    expect(line).toBeTruthy();
    expect(line).not.toContain('cardId');
    expect(line).not.toContain('ticketId');
  });

  it('the picker and the bulk add are staff routes', () => {
    const picker = source.split('\n').find((l) => l.startsWith("app.get('/api/boards/:boardId/ticket-picker'"));
    const bulk = source.split('\n').find((l) => l.startsWith("app.post('/api/boards/:boardId/assign-tickets'"));
    expect(picker).toContain('requireStaff');
    expect(bulk).toContain('requireStaff');
  });

  it('changes the ticket status before touching the board, so a refusal leaves nothing half done', () => {
    const route = source.slice(source.indexOf("app.patch('/api/boards/cards/:cardId/move-to-board'"));
    expect(route.indexOf("callTicketService(req, 'PUT'")).toBeGreaterThan(0);
    expect(route.indexOf("callTicketService(req, 'PUT'")).toBeLessThan(route.indexOf('INSERT INTO ticket_board_assignments'));
  });

  it('forwards a ticket card due date to ticket-service (history, notifications, live update)', () => {
    expect(source).toContain("changes.due_date = body.due_date || null");
  });
});

describe('ticket due date (PUT /tickets/:id)', () => {
  it('accepts a real date, clears with null or empty text, and refuses anything else', () => {
    expect(validate({ due_date: '2026-12-10T12:00:00.000Z' }, updateTicketSchema).due_date).toBe('2026-12-10T12:00:00.000Z');
    expect(validate({ due_date: null }, updateTicketSchema)).toEqual({ due_date: null });
    expect(validate({ due_date: '' }, updateTicketSchema)).toEqual({ due_date: null });
    expect(validate({}, updateTicketSchema)).toEqual({});
    expect(() => validate({ due_date: '2026-02-31' }, updateTicketSchema)).toThrow(/not a real date/);
    expect(() => validate({ due_date: 'soon' }, updateTicketSchema)).toThrow(/Due date must be a date/);
    expect(() => validate({ due_date: '1800-01-01' }, updateTicketSchema)).toThrow(/out of range/);
  });

  it('is recorded in the history as due_date_changed with the old and new instant', () => {
    const before = { title: 'A', status: 'open', due_date: null };
    const after = { ...before, due_date: new Date('2026-12-10T12:00:00Z') };
    expect(diffTicketChanges(before, after)).toEqual([['due_date_changed', { field: 'due_date', from: null, to: '2026-12-10T12:00:00.000Z' }]]);
    expect(diffTicketChanges(after, { ...after, due_date: null })).toEqual([['due_date_changed', { field: 'due_date', from: '2026-12-10T12:00:00.000Z', to: null }]]);
    expect(diffTicketChanges(after, { ...after, due_date: '2026-12-10T12:00:00.000Z' })).toEqual([]); // the same instant is no change
  });

  it('is not compared when the caller did not load it (no false history entries)', () => {
    expect(diffTicketChanges({ status: 'open' }, { status: 'open', due_date: '2026-12-10T12:00:00.000Z' })).toEqual([]);
  });
});
