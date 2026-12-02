/**
 * POST /internal/events - service-to-service event intake (sla-service: sla_breach, escalation_due; any backend
 * service may raise comment_added, assignee_changed, customer_tier_changed the same way).
 *
 * Authentication is the shared SERVICE_KEY (`X-Service-Key`, compared in constant time); the route is marked `public` in
 * shared/service-permissions.cjs because it authenticates itself, and the API gateway has no route to it, so it is only
 * reachable inside the cluster / host. The tenant comes from `tenantId` in the body or `X-Tenant-Id`.
 *
 * Body: { type, tenantId?, ticketId, eventKey?, event?: {...} } -> 200 { success, matched, fired, skipped, failures }.
 * Callers treat it as best effort: they must never fail a ticket request because workflows could not be started.
 */

import express from 'express';
import { isValidServiceKey } from '../../shared/socket-auth.js';
import { DOMAIN_EVENT_TYPES } from './triggerTypes.js';

export function createEventRouter({ dispatcher, env = process.env }) {
  const router = express.Router();

  router.post('/internal/events', express.json({ limit: '64kb' }), async (req, res) => {
    const presented = req.header('x-service-key');
    if (!presented) return res.status(401).json({ success: false, error: 'Service authentication required' });
    if (!env.SERVICE_KEY || env.SERVICE_KEY.length < 32) return res.status(503).json({ success: false, error: 'Service authentication is not configured' });
    if (!isValidServiceKey(presented, env)) return res.status(403).json({ success: false, error: 'Service authentication failed' });

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const type = String(body.type || '');
    if (!DOMAIN_EVENT_TYPES.includes(type)) {
      return res.status(400).json({ success: false, error: `type must be one of: ${DOMAIN_EVENT_TYPES.join(', ')}` });
    }
    const tenantId = body.tenantId || req.header('x-tenant-id');
    try {
      const out = await dispatcher.dispatch({
        type,
        tenantId,
        ticketId: body.ticketId,
        event: body.event,
        eventKey: typeof body.eventKey === 'string' && body.eventKey ? body.eventKey.slice(0, 200) : null
      });
      return res.json({ success: true, ...out });
    } catch (e) {
      if (/required|valid|Unknown event/.test(e.message)) return res.status(400).json({ success: false, error: e.message });
      console.error('[workflow] /internal/events failed:', e.message);
      return res.status(500).json({ success: false, error: 'Could not process the event' });
    }
  });

  return router;
}
