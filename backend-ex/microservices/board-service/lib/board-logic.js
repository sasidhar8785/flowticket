/**
 * Pure board logic (no database, no HTTP): which column a ticket belongs in, how cards are ordered, where a dropped
 * card lands and the plain-language messages the board shows. server.js feeds it rows; tests/unit/board-logic.test.js
 * covers it.
 */

/** Ticket statuses (ticket_status enum) and the board column ("mapped status") each one is shown in. */
export const COLUMN_STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed', 'cancelled'];

// A column mapped to one of the first four statuses also shows the related statuses; closed / cancelled tickets belong in
// the "done" column unless the board has a column of their own. Legacy spellings stay for boards created by older code.
const BUCKETS = {
  open: ['open', 'new'],
  in_progress: ['in_progress', 'working'],
  waiting: ['waiting', 'review', 'pending', 'blocked'],
  resolved: ['resolved', 'closed', 'cancelled', 'completed', 'done'],
  deleted: ['deleted'],
};

/** Statuses of finished work: the board only shows the recent ones by default (see DONE_WINDOW_DAYS). */
export const DONE_STATUSES = ['resolved', 'closed', 'cancelled', 'completed', 'done'];
export const DONE_WINDOW_DAYS = 30;

export const statusesOfColumn = (mappedStatus) => BUCKETS[mappedStatus] || [mappedStatus];

/**
 * The column a ticket is shown in: a column mapped to exactly the ticket's status wins, otherwise the first column whose
 * group of statuses contains it. Every ticket therefore appears in at most one column of a board. Columns are in order.
 */
export function columnForStatus(columns, status) {
  const exact = columns.find((c) => c.mapped_status === status);
  if (exact) return exact;
  return columns.find((c) => statusesOfColumn(c.mapped_status).includes(status)) || null;
}

/**
 * Orders the cards of one column. Cards that were never placed by hand keep the default order they came in (priority,
 * newest first) and sit on top; cards with a saved position follow in that order. `position` is null when unset.
 */
export function orderCards(cards) {
  const placed = cards.filter((c) => c.position != null).sort((a, b) => a.position - b.position);
  const unplaced = cards.filter((c) => c.position == null);
  return [...unplaced, ...placed];
}

/**
 * New order of a column after `movedId` is dropped. `ids` is the column as the user saw it (without the moved card).
 * `beforeId` (the card now below the dropped one) wins over `index`; neither means "at the end".
 */
export function insertCard(ids, movedId, { beforeId = null, index = null } = {}) {
  const rest = ids.filter((id) => id !== movedId);
  let at = rest.length;
  if (beforeId != null && rest.includes(beforeId)) at = rest.indexOf(beforeId);
  else if (Number.isInteger(index)) at = Math.max(0, Math.min(index, rest.length));
  return [...rest.slice(0, at), movedId, ...rest.slice(at)];
}

/** Message for a full column; the same wording is used for ticket moves, card moves and card creation. */
export function wipMessage(columnName, count, limit) {
  return `"${columnName}" is full (${count} of ${limit}). Finish or move a card out of it first, or ask an admin to raise its limit.`;
}

/** True when a drop onto `column` needs room the column does not have (moves inside the column are always fine). */
export function exceedsWip({ wipLimit, count, alreadyInColumn }) {
  return Boolean(wipLimit) && !alreadyInColumn && count >= wipLimit;
}

/** Validates a column payload; returns an error sentence or null. `partial` skips missing fields (updates). */
export function validateColumn(input, { partial = false } = {}) {
  const { name, mapped_status: mapped, wipLimit, color } = input || {};
  if (!partial || name !== undefined) {
    if (typeof name !== 'string' || name.trim() === '') return 'Give the column a name.';
    if (name.trim().length > 100) return 'Column names can be at most 100 characters.';
  }
  if (mapped !== undefined && mapped !== null && !COLUMN_STATUSES.includes(mapped)) {
    return `Pick a ticket status for the column: ${COLUMN_STATUSES.join(', ')}.`;
  }
  if (wipLimit !== undefined && wipLimit !== null && wipLimit !== '') {
    const n = Number(wipLimit);
    if (!Number.isInteger(n) || n < 0 || n > 999) return 'The work-in-progress limit must be a whole number from 1 to 999, or empty for no limit.';
  }
  if (color !== undefined && color !== null && !/^#[0-9a-fA-F]{6}$/.test(color)) return 'Pick a colour as a 6-digit hex code like #3B82F6.';
  return null;
}

/** 0, '' and null all mean "no limit". */
export const normalizeWip = (value) => {
  if (value === undefined) return undefined;
  if (value === null || value === '' || Number(value) === 0) return null;
  return Number(value);
};

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUS_WORDS = {
  open: 'Open', in_progress: 'In progress', waiting: 'Waiting for customer', resolved: 'Resolved', closed: 'Closed', cancelled: 'Cancelled',
};
export const statusWord = (status) => STATUS_WORDS[status] || String(status ?? '').replace(/_/g, ' ');

/** Most tickets the picker adds in one go. */
export const MAX_ASSIGN_BATCH = 50;

/** The picker's status filter: a comma separated list of ticket statuses ('' = any). Returns null for an invalid list. */
export function parseStatusFilter(value) {
  if (value === undefined || value === null || value === '' || value === 'any') return [];
  const list = String(value).split(',').map((s) => s.trim()).filter(Boolean);
  return list.every((s) => COLUMN_STATUSES.includes(s)) ? [...new Set(list)] : null;
}

/**
 * Decides which of `tickets` ({ id, status }) can be added to a board you fill by hand. Every ticket lands in the column
 * that shows its status (see columnForStatus); a ticket is skipped, with a reason, when
 *  - it is already on the board ('already'),
 *  - no column of the board shows its status ('no_column'),
 *  - its column is full ('full': the work-in-progress limit counts the tickets added earlier in the same batch).
 * `counts` maps column id -> cards the board already shows; `onBoard` is a Set of ticket ids already on it.
 */
export function planAssignments({ tickets, columns, counts, onBoard }) {
  const used = new Map(counts instanceof Map ? counts : Object.entries(counts || {}));
  const add = [];
  const skipped = [];
  for (const ticket of tickets) {
    if (onBoard.has(ticket.id)) { skipped.push({ id: ticket.id, reason: 'already', message: 'It is already on this board.' }); continue; }
    const column = columnForStatus(columns, ticket.status);
    if (!column) {
      skipped.push({ id: ticket.id, reason: 'no_column', message: `No column on this board shows tickets that are ${statusWord(ticket.status).toLowerCase()}. Add a column for that status in Board settings, or change the ticket's status first.` });
      continue;
    }
    const count = used.get(column.id) || 0;
    const limit = column.wipLimit ?? column.wip_limit;
    if (limit && count >= limit) {
      skipped.push({ id: ticket.id, reason: 'full', message: wipMessage(column.name, count, limit) });
      continue;
    }
    used.set(column.id, count + 1);
    add.push({ id: ticket.id, columnId: column.id, columnName: column.name });
  }
  return { add, skipped };
}

/** True when landing in `targetColumnId` changes the ticket's status: its current status is not one that column shows. */
export function needsStatusChange(columns, targetColumnId, status) {
  const shownIn = columnForStatus(columns, status);
  return !shownIn || shownIn.id !== targetColumnId;
}

/**
 * What happens to a ticket that is moved to a column of another board, in the words the board shows.
 * `source` / `target` are { id, name, isManual } (isManual = filled by hand), `columns` the target board's columns
 * ({ id, mapped_status }) and `targetColumn` the chosen one. Rules (this is the one place they are written down; the
 * move-to-board route follows them and the card's "Move to another board" dialog mirrors them):
 *  - the ticket always stays on the Tickets Board and on filter boards it matches (they fill themselves from tickets);
 *  - a board filled by hand only holds a reference to it: moving from one takes the reference off the source board;
 *  - the destination column decides the status: landing in a column that shows a different status changes the status.
 */
export function describeTicketMove({ source, target, columns, targetColumn, fromStatus }) {
  const toStatus = targetColumn?.mapped_status || null;
  const statusChange = Boolean(toStatus) && needsStatusChange(columns, targetColumn.id, fromStatus);
  const lines = [statusChange
    ? `Its status changes from ${statusWord(fromStatus)} to ${statusWord(toStatus)}.`
    : 'Its status stays the same.'];
  if (source?.id && source.id !== target.id) {
    lines.push(source.isManual ? `It leaves "${source.name}".` : `It stays on "${source.name}", which shows tickets by status.`);
  }
  return { statusChange, toStatus, lines };
}
