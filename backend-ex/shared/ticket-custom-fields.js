/**
 * The one way for anything other than the ticket form to set custom field values on a ticket: workflow steps, inbound
 * channels (e-mail, web form, webhook), imports. The values go through the same server rules as the ticket API
 * (microservices/ticket-service/lib/custom-field-values.js): type, required, options, ranges, tenant, staff-only, inactive
 * and unknown fields. A value that does not pass is never written, and the result says why in plain language.
 *
 *   const r = await setTicketCustomFieldValues(db, { tenantId, ticketId, values: { 'Office location': 'Berlin' } });
 *   r.ok ? r.changed : r.reason      // changed: [{ row, from, to }] with from / to as stored text
 *
 * `db` is a pg pool, or a client that is already inside a transaction (then the caller decides about COMMIT).
 */

import {
  loadFieldRows, validateSuppliedValues, writeTicketValues, describeFieldErrors, errorSummary, customFieldActivityDetails, customFieldActivityDetailsFor,
} from '../microservices/ticket-service/lib/custom-field-values.js';

export { customFieldActivityDetails, customFieldActivityDetailsFor };

/**
 * @param {object} args
 * @param {string} args.tenantId  every lookup and write is scoped to this tenant
 * @param {string} args.ticketId
 * @param {Record<string, unknown>} args.values  { field id or name: value }; an empty value clears the field
 * @param {boolean} [args.customer]  the writer is a customer (staff-only fields do not exist for them)
 * @param {boolean} [args.ignoreUnknown]  skip names that match no field instead of failing
 * @param {boolean} [args.validateOnly]  check only, write nothing (workflow test runs)
 * @param {string} [args.category]  the ticket's category when the caller already knows it (otherwise it is read)
 * @returns {Promise<{ ok: true, changed: Array<{row, from, to}>, skipped: string[] } | { ok: false, code: string, reason: string, errors: object, fieldErrors: Array }>}
 */
export async function setTicketCustomFieldValues(db, { tenantId, ticketId, values, customer = false, ignoreUnknown = false, validateOnly = false, category }) {
  let ticketCategory = category;
  if (ticketCategory === undefined) {
    const t = await db.query('SELECT category FROM tickets WHERE id = $1 AND tenant_id = $2', [ticketId, tenantId]);
    if (!t.rows[0]) return { ok: false, code: 'TICKET_NOT_FOUND', reason: 'Ticket not found in this tenant', errors: {}, fieldErrors: [] };
    ticketCategory = t.rows[0].category;
  }
  const rows = await loadFieldRows(db, tenantId);
  const { errors, changes, skipped } = validateSuppliedValues(rows, values, { category: ticketCategory, customer, ignoreUnknown });
  if (Object.keys(errors).length > 0) {
    return { ok: false, code: 'INVALID_CUSTOM_FIELD', reason: describeFieldErrors(rows, errors), errors, fieldErrors: errorSummary(rows, errors) };
  }
  if (validateOnly) return { ok: true, changed: changes.map(({ row, stored }) => ({ row, from: null, to: stored })), skipped, dryRun: true };
  const changed = await writeTicketValues(db, tenantId, ticketId, changes);
  return { ok: true, changed, skipped };
}
