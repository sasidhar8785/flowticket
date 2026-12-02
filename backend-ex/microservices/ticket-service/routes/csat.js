// CSAT: one rating (good / neutral / bad + optional comment) per resolved ticket.
//
// Public (signed e-mail link, no login - the token IS the credential, see shared/csat.js):
//   GET  /csat/respond?token=...      what the feedback page needs: ticket title, eligibility, existing rating
//   POST /csat/respond                body { token, rating, comment? }  single use per ticket
// Logged in:
//   GET  /tickets/:id/csat            rating of a ticket (agents/admins, or the requester)
//   POST /tickets/:id/csat            body { rating, comment? }  the requester only (may change their mind)
//   GET  /csat/summary?days=30        CSAT % and breakdown (agents/admins)
import express from 'express';
import rateLimit from 'express-rate-limit';
import { CSAT_RATINGS, verifyCsatToken } from '../../../shared/csat.js';
import { requireStaff, isStaff, tenantOf, userIdOf, ok, fail, handler, recordActivity, cleanText } from './common.js';

export const CSAT_COMMENT_MAX = 2000;
const RATABLE_STATUSES = ['resolved', 'closed'];

/** CSAT % = share of good ratings among all ratings (neutral counts against the score). */
export function csatPercent(good, total) {
  return total > 0 ? Math.round((good / total) * 1000) / 10 : null;
}

const TICKET_SQL = `
  SELECT t.id, t.title, t.status::text AS status, t.tenant_id, t.created_by, t.requester_email,
         EXISTS (SELECT 1 FROM ticket_links l WHERE l.source_ticket_id = t.id AND l.link_type = 'merged') AS merged
    FROM tickets t WHERE t.id = $1 AND t.tenant_id = $2`;

const isEligible = (ticket) => RATABLE_STATUSES.includes(ticket.status) && !ticket.merged;

const ratingDto = (row) => row && ({
  rating: row.rating,
  comment: row.comment,
  channel: row.channel,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  respondent: row.respondent_name || null,
});

function validateBody(body) {
  if (!CSAT_RATINGS.includes(body?.rating)) return { error: `rating must be one of: ${CSAT_RATINGS.join(', ')}` };
  if (body?.comment !== undefined && body?.comment !== null && typeof body.comment !== 'string') return { error: 'comment must be text' };
  const comment = cleanText(body?.comment ?? '', CSAT_COMMENT_MAX + 1);
  if (comment.length > CSAT_COMMENT_MAX) return { error: `comment is limited to ${CSAT_COMMENT_MAX} characters` };
  return { rating: body.rating, comment: comment || null };
}

const PRIVATE_PEER = /^(::1|::ffff:)?(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|fc|fd)|^::1$/i;

/**
 * Rate-limit key for the public endpoints. The service sits behind the gateway, which sets X-Forwarded-For from
 * the connection it saw; honour that header only when the direct peer is on a private / loopback address (the
 * gateway), otherwise every visitor would share the gateway's bucket.
 */
export function clientKey(req) {
  const peer = String(req.socket?.remoteAddress || '');
  const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded && PRIVATE_PEER.test(peer) ? forwarded : peer || 'unknown';
}

const publicError = (res, reason) =>
  reason === 'expired'
    ? fail(res, 410, 'This feedback link has expired.', { code: 'LINK_EXPIRED' })
    : fail(res, 400, 'This feedback link is not valid.', { code: 'LINK_INVALID' });

export function createCsatRouters({ pool, authenticateToken, publicRateLimit = { windowMs: 15 * 60 * 1000, max: 60 } }) {
  // ------------------------------------------------------------------ /csat (public + summary)
  const csat = express.Router();
  const limiter = publicRateLimit
    ? rateLimit({
      ...publicRateLimit,
      keyGenerator: clientKey,
      validate: { trustProxy: false, xForwardedForHeader: false },
      standardHeaders: true,
      legacyHeaders: false,
      message: { success: false, error: 'Too many requests, please try again later.' },
    })
    : (req, res, next) => next();

  csat.get('/respond', limiter, handler('Load feedback request', async (req, res) => {
    const verified = verifyCsatToken(req.query.token);
    if (!verified.ok) return publicError(res, verified.reason);
    const ticketRes = await pool.query(TICKET_SQL, [verified.ticketId, verified.tenantId]);
    if (ticketRes.rows.length === 0) return publicError(res, 'malformed');
    const ticket = ticketRes.rows[0];
    const existing = await pool.query('SELECT rating, comment, channel, created_at, updated_at FROM ticket_csat WHERE ticket_id = $1', [ticket.id]);
    ok(res, {
      ticketId: ticket.id,
      ticketTitle: ticket.title,
      eligible: isEligible(ticket),
      alreadyRated: existing.rows.length > 0,
      rating: existing.rows[0]?.rating || null,
    });
  }));

  csat.post('/respond', limiter, handler('Submit feedback', async (req, res) => {
    const verified = verifyCsatToken(req.body?.token);
    if (!verified.ok) return publicError(res, verified.reason);
    const v = validateBody(req.body);
    if (v.error) return fail(res, 400, v.error);

    const ticketRes = await pool.query(TICKET_SQL, [verified.ticketId, verified.tenantId]);
    if (ticketRes.rows.length === 0) return publicError(res, 'malformed');
    const ticket = ticketRes.rows[0];
    if (!isEligible(ticket)) return fail(res, 409, 'This ticket is not resolved yet, so it cannot be rated.', { code: 'NOT_RESOLVED' });

    // Single use: the unique(ticket_id) constraint decides who wins a race.
    const inserted = await pool.query(
      `INSERT INTO ticket_csat (tenant_id, ticket_id, rating, comment, channel)
       VALUES ($1, $2, $3, $4, 'email_link') ON CONFLICT (ticket_id) DO NOTHING RETURNING id`,
      [ticket.tenant_id, ticket.id, v.rating, v.comment]
    );
    if (inserted.rows.length === 0) return fail(res, 409, 'Feedback for this ticket was already submitted. Thank you!', { code: 'ALREADY_RATED' });

    await recordActivity(pool, ticket.id, null, 'csat_submitted', { rating: v.rating, channel: 'email_link', hasComment: Boolean(v.comment) });
    ok(res, { ticketId: ticket.id, rating: v.rating }, { status: 201, message: 'Thank you for your feedback' });
  }));

  csat.get('/summary', authenticateToken, requireStaff, handler('Load CSAT summary', async (req, res) => {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
    const tenantId = tenantOf(req);
    const counts = await pool.query(
      `SELECT rating, COUNT(*)::int AS n FROM ticket_csat
        WHERE tenant_id = $1 AND created_at >= NOW() - ($2::int * INTERVAL '1 day') GROUP BY rating`,
      [tenantId, days]
    );
    const by = Object.fromEntries(counts.rows.map((r) => [r.rating, r.n]));
    const good = by.good || 0; const neutral = by.neutral || 0; const bad = by.bad || 0;
    const total = good + neutral + bad;
    const recent = await pool.query(
      `SELECT c.ticket_id, c.rating, c.comment, c.created_at, t.title
         FROM ticket_csat c JOIN tickets t ON t.id = c.ticket_id
        WHERE c.tenant_id = $1 AND c.created_at >= NOW() - ($2::int * INTERVAL '1 day') AND c.comment IS NOT NULL
        ORDER BY c.created_at DESC LIMIT 5`,
      [tenantId, days]
    );
    ok(res, {
      days, total, good, neutral, bad,
      csatPercent: csatPercent(good, total),
      recent: recent.rows.map((r) => ({ ticketId: r.ticket_id, ticketTitle: r.title, rating: r.rating, comment: r.comment, createdAt: r.created_at })),
    });
  }));

  // ------------------------------------------------------------------ /tickets/:id/csat (logged in)
  const tickets = express.Router();

  const isRequester = (ticket, user) =>
    (ticket.created_by && ticket.created_by === (user?.userId || user?.id)) ||
    (ticket.requester_email && user?.email && ticket.requester_email.toLowerCase() === String(user.email).toLowerCase());

  tickets.get('/:id/csat', authenticateToken, handler('Load ticket rating', async (req, res) => {
    const ticketRes = await pool.query(TICKET_SQL, [req.params.id, tenantOf(req)]);
    const ticket = ticketRes.rows[0];
    // A customer only learns about their own tickets (same answer as "not found" for anything else).
    if (!ticket || (!isStaff(req.user) && !isRequester(ticket, req.user))) return fail(res, 404, 'Ticket not found');
    const row = await pool.query(
      `SELECT c.rating, c.comment, c.channel, c.created_at, c.updated_at, u.name AS respondent_name
         FROM ticket_csat c LEFT JOIN users u ON u.id = c.respondent_user_id WHERE c.ticket_id = $1`,
      [ticket.id]
    );
    ok(res, {
      eligible: isEligible(ticket),
      canRate: isEligible(ticket) && !isStaff(req.user) && Boolean(isRequester(ticket, req.user)),
      rating: ratingDto(row.rows[0]) || null,
    });
  }));

  tickets.post('/:id/csat', authenticateToken, handler('Rate ticket', async (req, res) => {
    const ticketRes = await pool.query(TICKET_SQL, [req.params.id, tenantOf(req)]);
    const ticket = ticketRes.rows[0];
    if (!ticket || !isRequester(ticket, req.user) || isStaff(req.user)) {
      return ticket && isStaff(req.user) ? fail(res, 403, 'Only the requester can rate a ticket') : fail(res, 404, 'Ticket not found');
    }
    if (!isEligible(ticket)) return fail(res, 409, 'This ticket is not resolved yet, so it cannot be rated.', { code: 'NOT_RESOLVED' });
    const v = validateBody(req.body);
    if (v.error) return fail(res, 400, v.error);

    const userId = userIdOf(req);
    const upsert = await pool.query(
      `INSERT INTO ticket_csat (tenant_id, ticket_id, rating, comment, respondent_user_id, channel)
       VALUES ($1, $2, $3, $4, $5, 'app')
       ON CONFLICT (ticket_id) DO UPDATE SET rating = EXCLUDED.rating, comment = EXCLUDED.comment,
         respondent_user_id = EXCLUDED.respondent_user_id, channel = 'app', updated_at = NOW()
       RETURNING (xmax = 0) AS created`,
      [ticket.tenant_id, ticket.id, v.rating, v.comment, userId]
    );
    await recordActivity(pool, ticket.id, userId, upsert.rows[0].created ? 'csat_submitted' : 'csat_updated', { rating: v.rating, channel: 'app', hasComment: Boolean(v.comment) });
    ok(res, { ticketId: ticket.id, rating: v.rating }, { status: upsert.rows[0].created ? 201 : 200, message: 'Thank you for your feedback' });
  }));

  return { csat, tickets };
}
