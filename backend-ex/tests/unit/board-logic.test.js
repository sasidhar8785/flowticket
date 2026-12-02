import { describe, it, expect } from 'vitest';
import {
  columnForStatus, statusesOfColumn, orderCards, insertCard, wipMessage, exceedsWip, validateColumn, normalizeWip, COLUMN_STATUSES,
} from '../../microservices/board-service/lib/board-logic.js';

const cols = (...statuses) => statuses.map((s, i) => ({ id: `c${i}`, mapped_status: s }));

describe('board logic: which column shows a ticket', () => {
  it('maps the four standard columns and puts closed / cancelled tickets in the done column', () => {
    const board = cols('open', 'in_progress', 'waiting', 'resolved');
    expect(columnForStatus(board, 'open').id).toBe('c0');
    expect(columnForStatus(board, 'in_progress').id).toBe('c1');
    expect(columnForStatus(board, 'waiting').id).toBe('c2');
    for (const s of ['resolved', 'closed', 'cancelled']) expect(columnForStatus(board, s).id).toBe('c3');
  });

  it('a column mapped to exactly the status wins, so a ticket is never in two columns', () => {
    const board = cols('open', 'resolved', 'closed');
    expect(columnForStatus(board, 'closed').id).toBe('c2');
    expect(columnForStatus(board, 'resolved').id).toBe('c1');
    expect(columnForStatus(board, 'cancelled').id).toBe('c1'); // falls back to the done group
  });

  it('returns null when no column shows the status (the board reports these tickets as not shown)', () => {
    expect(columnForStatus(cols('open', 'in_progress'), 'waiting')).toBeNull();
  });

  it('unknown mapped statuses only match themselves', () => {
    expect(statusesOfColumn('custom')).toEqual(['custom']);
    expect(COLUMN_STATUSES).toContain('cancelled');
  });
});

describe('board logic: card order', () => {
  it('keeps unplaced cards on top in their default order, then the saved order', () => {
    const cards = [
      { id: 'a', position: 2 }, { id: 'new1', position: null }, { id: 'b', position: 0 }, { id: 'new2', position: null }, { id: 'c', position: 1 },
    ];
    expect(orderCards(cards).map((c) => c.id)).toEqual(['new1', 'new2', 'b', 'c', 'a']);
  });

  it('inserts a dropped card before the card below it, at an index, or at the end', () => {
    const ids = ['a', 'b', 'c'];
    expect(insertCard(ids, 'x', { beforeId: 'b' })).toEqual(['a', 'x', 'b', 'c']);
    expect(insertCard(ids, 'x', { index: 1 })).toEqual(['a', 'x', 'b', 'c']);
    expect(insertCard(ids, 'x', {})).toEqual(['a', 'b', 'c', 'x']);
    expect(insertCard(ids, 'x', { index: 99 })).toEqual(['a', 'b', 'c', 'x']);
    expect(insertCard(ids, 'x', { beforeId: 'gone', index: 0 })).toEqual(['x', 'a', 'b', 'c']);
  });

  it('reordering inside a column moves the card instead of duplicating it', () => {
    expect(insertCard(['a', 'b', 'c'], 'a', { beforeId: null, index: 2 })).toEqual(['b', 'c', 'a']);
    expect(insertCard(['a', 'b', 'c'], 'c', { beforeId: 'a' })).toEqual(['c', 'a', 'b']);
  });
});

describe('board logic: WIP limits', () => {
  it('a full column refuses new cards but moves inside the column are fine', () => {
    expect(exceedsWip({ wipLimit: 3, count: 3, alreadyInColumn: false })).toBe(true);
    expect(exceedsWip({ wipLimit: 3, count: 3, alreadyInColumn: true })).toBe(false);
    expect(exceedsWip({ wipLimit: 3, count: 2, alreadyInColumn: false })).toBe(false);
    expect(exceedsWip({ wipLimit: null, count: 99, alreadyInColumn: false })).toBe(false);
  });

  it('explains what to do', () => {
    expect(wipMessage('In Progress', 12, 12)).toBe('"In Progress" is full (12 of 12). Finish or move a card out of it first, or ask an admin to raise its limit.');
  });

  it('treats empty and 0 as no limit', () => {
    expect(normalizeWip(undefined)).toBeUndefined();
    expect(normalizeWip(null)).toBeNull();
    expect(normalizeWip('')).toBeNull();
    expect(normalizeWip(0)).toBeNull();
    expect(normalizeWip('5')).toBe(5);
  });
});

describe('board logic: column validation', () => {
  it('requires a name, a known status, a sane limit and a hex colour', () => {
    expect(validateColumn({ name: '  ' })).toMatch(/name/);
    expect(validateColumn({ name: 'Ok', mapped_status: 'bogus' })).toMatch(/status/);
    expect(validateColumn({ name: 'Ok', wipLimit: -1 })).toMatch(/limit/);
    expect(validateColumn({ name: 'Ok', wipLimit: 2.5 })).toMatch(/limit/);
    expect(validateColumn({ name: 'Ok', color: 'red' })).toMatch(/colour/);
    expect(validateColumn({ name: 'Ok', mapped_status: 'waiting', wipLimit: '', color: '#3B82F6' })).toBeNull();
  });

  it('partial updates may leave fields out', () => {
    expect(validateColumn({ wipLimit: 4 }, { partial: true })).toBeNull();
    expect(validateColumn({ name: '' }, { partial: true })).toMatch(/name/);
  });
});

describe('board-service writes tickets only through ticket-service', () => {
  it('never updates the ticket status column itself (history, notifications, SLA and live updates would be skipped)', async () => {
    const fs = await import('node:fs');
    const source = fs.readFileSync(new URL('../../microservices/board-service/server.js', import.meta.url), 'utf8');
    expect(source).not.toMatch(/UPDATE\s+tickets/i);
    expect(source).toContain("callTicketService(req, 'PUT'");
  });
});
