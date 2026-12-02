/**
 * POST /internal/push: backend services (workflow-service "push" notifications) publish a toast to ONE user of ONE tenant.
 * Authenticated with the shared SERVICE_KEY; only the `notification` event is accepted, so a service cannot forge
 * ticket / SLA relay events, and the target is always a tenant-scoped user room.
 */
export const PUSH_EVENTS = new Set(['notification']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY = 16 * 1024;

export function createInternalPushHandler({ io, isValidServiceKey, userRoom }) {
  return function handleInternalPush(req, res) {
    const reply = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!isValidServiceKey(String(req.headers['x-service-key'] || ''))) return reply(403, { success: false, error: 'Service authentication failed' });
    let raw = '';
    let tooLarge = false;
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > MAX_BODY) { tooLarge = true; raw = ''; }
    });
    req.on('end', () => {
      if (tooLarge) return reply(413, { success: false, error: 'Body too large' });
      let body;
      try { body = JSON.parse(raw); } catch { return reply(400, { success: false, error: 'Invalid JSON' }); }
      const { tenantId, userId, event, payload } = body || {};
      if (!UUID_RE.test(String(tenantId || '')) || !UUID_RE.test(String(userId || ''))) return reply(400, { success: false, error: 'tenantId and userId must be UUIDs' });
      if (!PUSH_EVENTS.has(event)) return reply(400, { success: false, error: 'Event not allowed' });
      io.to(userRoom(tenantId, userId)).emit(event, { ...(payload && typeof payload === 'object' ? payload : {}), timestamp: new Date() });
      return reply(200, { success: true });
    });
  };
}
