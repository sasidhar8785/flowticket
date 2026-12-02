import { describe, it, expect } from 'vitest';
import {
  toDateInputValue, dueDateProblem, dueDateForSave, dueState, moveDestinations, canMoveToBoard, columnShowing, explainMove, alsoOnLabel, assignSummary,
} from './board-helpers';
import type { Board, BoardCard, BoardColumn } from '@/services/BoardService';

const col = (id: string, mappedStatus: string, over: Partial<BoardColumn> = {}): BoardColumn => ({ id, name: id, position: 0, mappedStatus, cards: [], ...over });
const board = (id: string, over: Partial<Board> = {}): Board => ({ id, name: id, columns: [], ...over });
const card = (over: Partial<BoardCard> = {}): BoardCard => ({ id: 'TICK-1', title: 'A ticket', position: 0, ticket_id: 'TICK-1', status: 'in_progress', ...over });

describe('due dates', () => {
  it('turns a stored instant into the local calendar day for the date field, and back', () => {
    const saved = dueDateForSave('2026-12-10');
    expect(saved).toBeTruthy();
    expect(toDateInputValue(saved)).toBe('2026-12-10');
    expect(dueDateForSave('')).toBeNull();
    expect(toDateInputValue(null)).toBe('');
    expect(toDateInputValue('not a date')).toBe('');
  });

  it('only accepts real calendar dates', () => {
    expect(dueDateProblem('')).toBeNull();
    expect(dueDateProblem('2026-12-31')).toBeNull();
    expect(dueDateProblem('2026-02-31')).toMatch(/does not exist/);
    expect(dueDateProblem('2026-13-01')).toMatch(/does not exist/);
    expect(dueDateProblem('1800-01-01')).toMatch(/1900 and 2200/);
    expect(dueDateProblem('tomorrow')).toMatch(/real date/);
    expect(dueDateProblem('', true)).toMatch(/real date/); // the browser says the typed text is not a date
  });

  it('is overdue from the day after, never for finished tickets, and "today" is still on time', () => {
    const now = new Date(2026, 11, 2, 15, 0, 0);
    expect(dueState(null, 'open', now)).toEqual({ tone: 'none', label: '' });
    expect(dueState(dueDateForSave('2026-12-01'), 'open', now).tone).toBe('overdue');
    expect(dueState(dueDateForSave('2026-12-01'), 'open', now).label).toMatch(/^Overdue since/);
    expect(dueState(dueDateForSave('2026-12-02'), 'open', now)).toEqual({ tone: 'today', label: 'Due today' });
    expect(dueState(dueDateForSave('2026-12-03'), 'open', now).tone).toBe('soon');
    expect(dueState(dueDateForSave('2026-12-20'), 'open', now).tone).toBe('later');
    expect(dueState(dueDateForSave('2026-11-01'), 'resolved', now).tone).toBe('done');
    expect(dueState(dueDateForSave('2026-11-01'), 'closed', now).label).toMatch(/^Due /);
  });

  it('updates the state when the date changes (a date moved to the future is no longer overdue)', () => {
    const now = new Date(2026, 11, 2, 9, 0, 0);
    expect(dueState(dueDateForSave('2026-11-20'), 'in_progress', now).tone).toBe('overdue');
    expect(dueState(dueDateForSave('2026-12-24'), 'in_progress', now).tone).toBe('later');
  });
});

describe('moving a card to another board', () => {
  const boards = [board('tickets', { isManual: false }), board('mine', { isManual: true }), board('sprint', { isManual: true }), board('filtered', { isManual: false })];

  it('lists every other board for a board-only card', () => {
    const list = moveDestinations({ ticket_id: undefined }, boards, 'mine');
    expect(list.map((d) => d.board.id)).toEqual(['tickets', 'sprint', 'filtered']);
    expect(list.every((d) => d.allowed)).toBe(true);
  });

  it('lets a ticket go to boards filled by hand only and says why for the others', () => {
    const list = moveDestinations({ ticket_id: 'TICK-1' }, boards, 'mine');
    expect(list.filter((d) => d.allowed).map((d) => d.board.id)).toEqual(['sprint']);
    const blocked = list.find((d) => d.board.id === 'tickets');
    expect(blocked?.allowed).toBe(false);
    expect(blocked?.reason).toMatch(/on its own/);
  });

  it('the same rule decides what a card can be dropped on', () => {
    expect(canMoveToBoard({ ticket_id: 'TICK-1' }, board('sprint', { isManual: true }), 'mine')).toBe(true);
    expect(canMoveToBoard({ ticket_id: 'TICK-1' }, board('tickets', { isManual: false }), 'mine')).toBe(false);
    expect(canMoveToBoard({ ticket_id: undefined }, board('tickets', { isManual: false }), 'mine')).toBe(true);
    expect(canMoveToBoard({ ticket_id: undefined }, board('mine', { isManual: true }), 'mine')).toBe(false);
  });

  it('finds the column that shows a status (an exact column wins, closed and cancelled fall into the done column)', () => {
    const columns = [col('a', 'open'), col('b', 'in_progress'), col('c', 'resolved')];
    expect(columnShowing(columns, 'in_progress')?.id).toBe('b');
    expect(columnShowing(columns, 'closed')?.id).toBe('c');
    expect(columnShowing(columns, 'waiting')).toBeNull();
    expect(columnShowing([col('a', 'resolved'), col('b', 'closed')], 'closed')?.id).toBe('b');
  });

  it('explains a status change, what happens to the source board and a full column', () => {
    const target = board('sprint', { name: 'Sprint', isManual: true, columns: [col('todo', 'open'), col('doing', 'in_progress', { name: 'Doing', wipLimit: 1, cards: [card({ id: 'TICK-9' })] })] });
    const fromHand = explainMove({ card: card({ status: 'open' }), source: board('mine', { name: 'Mine', isManual: true }), target, column: target.columns[1] });
    expect(fromHand.statusChange).toBe(true);
    expect(fromHand.toStatus).toBe('in_progress');
    expect(fromHand.lines.join(' ')).toMatch(/changes from Open to In progress/);
    expect(fromHand.lines.join(' ')).toMatch(/leaves "Mine"/);
    expect(fromHand.blocked).toMatch(/is full \(1 of 1\)/);

    const same = explainMove({ card: card({ status: 'open' }), source: board('tickets', { name: 'Tickets Board', isManual: false }), target, column: target.columns[0] });
    expect(same.statusChange).toBe(false);
    expect(same.lines.join(' ')).toMatch(/keeps its status/);
    expect(same.lines.join(' ')).toMatch(/stays on "Tickets Board"/);
    expect(same.blocked).toBeNull();
  });

  it('a card that is already in a full column is not blocked by it', () => {
    const inColumn = card({ id: 'TICK-9', status: 'in_progress' });
    const target = board('sprint', { isManual: true, columns: [col('doing', 'in_progress', { wipLimit: 1, cards: [inColumn] })] });
    expect(explainMove({ card: inColumn, source: board('mine'), target, column: target.columns[0] }).blocked).toBeNull();
  });

  it('board-only cards move without a status', () => {
    const target = board('sprint', { name: 'Sprint', isManual: true, columns: [col('x', 'open')] });
    const result = explainMove({ card: card({ ticket_id: undefined, status: null }), source: board('mine', { name: 'Mine' }), target, column: target.columns[0] });
    expect(result.statusChange).toBe(false);
    expect(result.lines[0]).toMatch(/moves to "x" on "Sprint"/);
  });
});

describe('ticket picker labels', () => {
  it('names the other boards a ticket is on', () => {
    expect(alsoOnLabel([])).toBe('');
    expect(alsoOnLabel([{ id: '1', name: 'Sprint', kind: 'custom' }])).toBe('Sprint');
    expect(alsoOnLabel([{ id: '1', name: 'A', kind: 'custom' }, { id: '2', name: 'B', kind: 'filtered' }, { id: '3', name: 'C', kind: 'custom' }])).toBe('A, B and 1 more');
  });

  it('summarises what was added and why the rest was not', () => {
    expect(assignSummary(2, [], 'Sprint')).toEqual({ title: '2 tickets added to "Sprint"', description: undefined });
    expect(assignSummary(1, [{ message: 'It is full.' }], 'Sprint').description).toBe('1 ticket not added. It is full.');
    expect(assignSummary(0, [{ message: 'Already there.' }], 'Sprint')).toEqual({ title: 'No tickets were added', description: 'Already there.' });
  });
});
