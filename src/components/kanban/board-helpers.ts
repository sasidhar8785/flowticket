/**
 * Pure helpers of the board's card actions (due dates, moving a card to another board). No React, no network:
 * board-helpers.test.ts covers them. The move rules mirror describeTicketMove in
 * backend-ex/microservices/board-service/lib/board-logic.js, which is what the server applies.
 */
import type { Board, BoardCard, BoardColumn } from '@/services/BoardService';
import { ticketStatusLabel } from '@/lib/ticket-meta';

const DONE = ['resolved', 'closed', 'cancelled', 'completed', 'done'];

// ---------------------------------------------------------------------------------------------------------------------
// Due dates
// ---------------------------------------------------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, '0');
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The calendar day (local time) of a stored due date, as the value of an <input type="date">; '' when empty or invalid. */
export function toDateInputValue(due: string | null | undefined): string {
  if (!due) return '';
  const d = new Date(due);
  return Number.isNaN(d.getTime()) ? '' : localDay(d);
}

/**
 * Checks what the date field holds. `badInput` is the browser's flag for text that is not a date (the field's value is ''
 * then). Returns a sentence for the person, or null when the value is empty (= no due date) or a real date.
 */
export function dueDateProblem(value: string, badInput = false): string | null {
  if (badInput) return 'Enter a real date, like 2026-12-31.';
  if (value === '') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return 'Enter a real date, like 2026-12-31.';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(y, mo - 1, d);
  if (check.getFullYear() !== y || check.getMonth() !== mo - 1 || check.getDate() !== d) return 'That day does not exist. Pick a real date.';
  if (y < 1900 || y > 2200) return 'Pick a date between the years 1900 and 2200.';
  return null;
}

/**
 * What is sent to the server for a chosen day: noon on that day in the person's time zone (an instant), so the same
 * calendar day shows for everyone within twelve hours of them. Empty input clears the due date (null).
 */
export function dueDateForSave(value: string): string | null {
  if (!value) return null;
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0).toISOString();
}

export type DueTone = 'none' | 'overdue' | 'today' | 'soon' | 'later' | 'done';
export interface DueState {
  tone: DueTone;
  /** "Due Dec 10", "Overdue since Dec 1", "Due today" ... */
  label: string;
}

/**
 * How a due date reads on a card. A date is overdue from the day AFTER it (due today is still on time) and never for
 * finished tickets. `now` is injectable for tests.
 */
export function dueState(due: string | null | undefined, status?: string | null, now: Date = new Date()): DueState {
  if (!due) return { tone: 'none', label: '' };
  const d = new Date(due);
  if (Number.isNaN(d.getTime())) return { tone: 'none', label: '' };
  const shown = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
  if (status && DONE.includes(status)) return { tone: 'done', label: `Due ${shown}` };
  const today = localDay(now);
  const day = localDay(d);
  if (day < today) return { tone: 'overdue', label: `Overdue since ${shown}` };
  if (day === today) return { tone: 'today', label: 'Due today' };
  const inDays = Math.round((new Date(`${day}T00:00:00`).getTime() - new Date(`${today}T00:00:00`).getTime()) / 86400000);
  return { tone: inDays <= 2 ? 'soon' : 'later', label: `Due ${shown}` };
}

// ---------------------------------------------------------------------------------------------------------------------
// Moving a card to another board
// ---------------------------------------------------------------------------------------------------------------------

/** Boards a card can be moved to, with the reason when it cannot (shown next to the board in the chooser). */
export interface Destination {
  board: Board;
  allowed: boolean;
  reason?: string;
}

/**
 * Destination boards for a card. Board-only cards can go to any other board. A ticket belongs on the boards that show
 * tickets by status (the Tickets Board and filter boards) on its own; only boards filled by hand can take it on.
 */
export function moveDestinations(card: Pick<BoardCard, 'ticket_id'>, boards: Board[], currentBoardId: string | undefined): Destination[] {
  return boards
    .filter((b) => b.id !== currentBoardId)
    .map((board) => {
      if (card.ticket_id && !board.isManual) {
        return { board, allowed: false, reason: 'Shows tickets by status. This ticket appears there on its own when it matches.' };
      }
      return { board, allowed: true };
    });
}

/** Where a card dropped onto a board tab may go: the same rule as moveDestinations for one board. */
export const canMoveToBoard = (card: Pick<BoardCard, 'ticket_id'>, board: Pick<Board, 'id' | 'isManual'>, currentBoardId: string | undefined): boolean =>
  board.id !== currentBoardId && (!card.ticket_id || Boolean(board.isManual));

/** The column a ticket with this status is shown in (a column mapped to exactly the status wins, then the first of its group). */
const GROUPS: Record<string, string[]> = {
  open: ['open', 'new'],
  in_progress: ['in_progress', 'working'],
  waiting: ['waiting', 'review', 'pending', 'blocked'],
  resolved: ['resolved', 'closed', 'cancelled', 'completed', 'done'],
};
export function columnShowing(columns: Pick<BoardColumn, 'id' | 'mappedStatus'>[], status: string | null | undefined) {
  if (!status) return null;
  return columns.find((c) => c.mappedStatus === status) || columns.find((c) => (GROUPS[c.mappedStatus || ''] || [c.mappedStatus]).includes(status)) || null;
}

export interface MoveExplanation {
  /** Plain sentences telling what the move will do. */
  lines: string[];
  statusChange: boolean;
  toStatus: string | null;
  /** The destination column is full (the server refuses the move too). */
  blocked: string | null;
}

/** What moving `card` into `column` of `target` does, before the person confirms. */
export function explainMove(opts: {
  card: Pick<BoardCard, 'id' | 'ticket_id' | 'status' | 'title'>;
  source?: Pick<Board, 'id' | 'name' | 'isManual'> | null;
  target: Pick<Board, 'id' | 'name' | 'isManual' | 'columns'>;
  column: Pick<BoardColumn, 'id' | 'name' | 'mappedStatus' | 'wipLimit' | 'cards'>;
}): MoveExplanation {
  const { card, source, target, column } = opts;
  const blocked = column.wipLimit && column.cards.length >= column.wipLimit && !column.cards.some((c) => c.id === card.id)
    ? `"${column.name}" is full (${column.cards.length} of ${column.wipLimit}). Finish or move a card out of it first, or ask an admin to raise its limit.`
    : null;
  if (!card.ticket_id) {
    return { lines: [`The card moves to "${column.name}" on "${target.name}" and leaves "${source?.name || 'this board'}".`], statusChange: false, toStatus: null, blocked };
  }
  const shownIn = columnShowing(target.columns, card.status);
  const toStatus = column.mappedStatus || null;
  const statusChange = Boolean(toStatus) && shownIn?.id !== column.id;
  const lines = [statusChange
    ? `The ticket's status changes from ${ticketStatusLabel(card.status)} to ${ticketStatusLabel(toStatus)}, because "${column.name}" shows ${ticketStatusLabel(toStatus).toLowerCase()} tickets.`
    : 'The ticket keeps its status.'];
  if (source && source.id !== target.id) {
    lines.push(source.isManual
      ? `It leaves "${source.name}" and is added to "${target.name}". The ticket itself is not copied.`
      : `It stays on "${source.name}", which shows tickets by status, and is also added to "${target.name}".`);
  }
  return { lines, statusChange, toStatus, blocked };
}

// ---------------------------------------------------------------------------------------------------------------------
// Ticket picker
// ---------------------------------------------------------------------------------------------------------------------

export interface OtherBoardRef { id: string; name: string; kind: 'custom' | 'filtered' }

/** "Also on: Sprint board, Security queue" for the picker rows; '' when only the Tickets Board shows it. */
export function alsoOnLabel(boards: OtherBoardRef[]): string {
  if (boards.length === 0) return '';
  const names = boards.map((b) => b.name);
  return names.length <= 2 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}

/** Summary line after adding tickets through the picker. */
export function assignSummary(addedCount: number, skipped: { message: string }[], boardName: string): { title: string; description?: string } {
  const noun = (n: number) => (n === 1 ? 'ticket' : 'tickets');
  if (addedCount === 0) {
    return { title: 'No tickets were added', description: skipped[0]?.message };
  }
  return {
    title: `${addedCount} ${noun(addedCount)} added to "${boardName}"`,
    description: skipped.length > 0 ? `${skipped.length} ${noun(skipped.length)} not added. ${skipped[0].message}` : undefined,
  };
}
