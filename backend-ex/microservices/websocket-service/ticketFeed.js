/**
 * Live ticket feed: the database trigger (migration 203, channel `flowticket_ticket_events`) fires once for every real
 * ticket change from every code path (ticket page, board, workflows, API, SQL). This turns those notifications into
 * Socket.IO events for the staff of that tenant, so open boards and lists refresh without anybody reloading.
 *
 *   created -> ticket_created   updated -> ticket_updated   deleted -> ticket_deleted
 *
 * The payload carries ids and the names of the changed fields only (never titles or descriptions). Customers are not in
 * the tenant room (socket-auth keeps them out), so they never receive it. Events of the same ticket within a short
 * window are sent once.
 */
import pg from 'pg';

const EVENTS = { created: 'ticket_created', updated: 'ticket_updated', deleted: 'ticket_deleted' };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Notification payload -> { tenantId, event, data } for the room, or null when it is not a usable ticket event. */
export function toFeedEvent(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const event = EVENTS[payload.op];
  if (!event || !payload.ticket_id || !UUID_RE.test(String(payload.tenant_id || ''))) return null;
  return {
    tenantId: payload.tenant_id,
    event,
    data: {
      type: event,
      ticketId: String(payload.ticket_id),
      tenantId: payload.tenant_id,
      changedFields: Array.isArray(payload.changed_fields) ? payload.changed_fields : [],
      timestamp: new Date().toISOString(),
    },
  };
}

export function createTicketFeed({ io, tenantRoom, poolOptions, log = console, flushMs = 250 }) {
  let client = null;
  let stopped = false;
  const pending = new Map(); // `${tenant}|${event}|${ticket}` -> feed event
  let timer = null;

  const flush = () => {
    timer = null;
    for (const item of pending.values()) io.to(tenantRoom(item.tenantId)).emit(item.event, item.data);
    pending.clear();
  };

  const handle = (raw) => {
    let item;
    try { item = toFeedEvent(JSON.parse(raw)); } catch { return; }
    if (!item) return;
    pending.set(`${item.tenantId}|${item.event}|${item.data.ticketId}`, item);
    if (!timer) timer = setTimeout(flush, flushMs);
  };

  async function start() {
    if (stopped) return;
    const next = new pg.Client(poolOptions);
    client = next;
    let retrying = false;
    const retry = (why) => {
      if (retrying || stopped) return;
      retrying = true;
      log.warn?.(`ticket feed lost (${why}); reconnecting in 5 s`);
      next.removeAllListeners();
      next.end().catch(() => {});
      setTimeout(() => start().catch(() => {}), 5000).unref?.();
    };
    next.on('error', (e) => retry(e.message));
    next.on('end', () => retry('connection closed'));
    next.on('notification', (msg) => handle(msg.payload));
    try {
      await next.connect();
      await next.query('LISTEN flowticket_ticket_events');
      log.log?.('ticket feed: listening for ticket changes');
    } catch (e) {
      retry(e.message);
    }
  }

  return {
    start,
    handle, // exported for tests
    stop: async () => { stopped = true; if (timer) clearTimeout(timer); await client?.end().catch(() => {}); },
  };
}
