// Mounts the ticket-service feature routers: ticket merge + links, canned responses and CSAT.
// server.js calls this once, right before its error handler:
//   (await import('./routes/index.js')).installTicketFeatures(app, { pool, authenticateToken, notificationHelper, emit, onStatusChanged });
import { createMergeRouter } from './merge.js';
import { createCannedRouter } from './canned.js';
import { createCsatRouters } from './csat.js';

export function installTicketFeatures(app, deps) {
  const csat = createCsatRouters(deps);
  app.use('/tickets', createMergeRouter(deps));      // POST /tickets/:id/merge, /tickets/:id/links...
  app.use('/tickets', csat.tickets);                 // GET|POST /tickets/:id/csat
  app.use('/csat', csat.csat);                       // public: GET|POST /csat/respond; staff: GET /csat/summary
  app.use('/canned-responses', createCannedRouter(deps));
}
