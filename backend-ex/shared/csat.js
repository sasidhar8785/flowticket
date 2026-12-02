/**
 * CSAT (customer satisfaction) helpers shared by ticket-service and the notification pipeline.
 *
 * A CSAT link is a stateless, signed token (HMAC-SHA256) that proves "whoever holds this link received the
 * resolved-ticket e-mail for ticket X of tenant Y". It carries no rating - the customer picks the rating on the
 * public page (src/pages/CsatFeedback.tsx), which POSTs it to /api/csat/respond. Single use is enforced by the
 * database (one ticket_csat row per ticket), expiry by the `exp` claim.
 *
 * Wiring into the "ticket resolved" e-mail (microservices/shared/notificationHelper.js):
 *
 *   import { buildCsatLinks, csatEmailHtml } from '../../shared/csat.js';
 *   const links = buildCsatLinks({ id: ticket.id, tenant_id: tenantId });   // { good, neutral, bad }
 *   html += csatEmailHtml({ id: ticket.id, tenant_id: tenantId });          // ready-made 3-button block
 *
 * Secret: CSAT_LINK_SECRET (>= 32 chars) when set, otherwise a key derived from JWT_SECRET (domain-separated,
 * so a CSAT token can never be replayed as a session token). Rotating the secret voids outstanding links.
 */
import crypto from 'node:crypto';
import jwtConfig from './jwt-config.cjs';

export const CSAT_RATINGS = Object.freeze(['good', 'neutral', 'bad']);
export const CSAT_DEFAULT_TTL_DAYS = 14;
export const CSAT_PAGE_PATH = '/csat';

const TOKEN_VERSION = 1;

function signingKey(env = process.env) {
  const explicit = env.CSAT_LINK_SECRET;
  if (typeof explicit === 'string' && explicit.length >= 32) return explicit;
  return jwtConfig.getDerivedSecret('csat-link-v1', env);
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const hmac = (data, env) => crypto.createHmac('sha256', signingKey(env)).update(data).digest();

function ttlDays(env = process.env) {
  const n = parseFloat(env.CSAT_LINK_TTL_DAYS);
  return Number.isFinite(n) && n > 0 ? n : CSAT_DEFAULT_TTL_DAYS;
}

/** Create a signed token for (tenant, ticket). `now` (ms) and `ttlDays` are overridable for tests. */
export function signCsatToken({ ticketId, tenantId }, { now = Date.now(), ttlDays: ttl, env = process.env } = {}) {
  if (!ticketId || !tenantId) throw new Error('signCsatToken requires ticketId and tenantId');
  const exp = Math.floor(now / 1000) + Math.round((ttl ?? ttlDays(env)) * 86400);
  const payload = b64url(JSON.stringify({ v: TOKEN_VERSION, tid: String(ticketId), tn: String(tenantId), exp }));
  return `${payload}.${b64url(hmac(payload, env))}`;
}

/**
 * Verify a token. Returns { ok: true, ticketId, tenantId, exp } or { ok: false, reason: 'malformed' | 'signature' | 'expired' }.
 */
export function verifyCsatToken(token, { now = Date.now(), env = process.env } = {}) {
  if (typeof token !== 'string' || token.length > 1024) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };

  const expected = hmac(parts[0], env);
  let given;
  try { given = Buffer.from(parts[1], 'base64url'); } catch { return { ok: false, reason: 'malformed' }; }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return { ok: false, reason: 'signature' };

  let payload;
  try { payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch { return { ok: false, reason: 'malformed' }; }
  if (!payload || payload.v !== TOKEN_VERSION || typeof payload.tid !== 'string' || typeof payload.tn !== 'string' || typeof payload.exp !== 'number') {
    return { ok: false, reason: 'malformed' };
  }
  if (payload.exp * 1000 <= now) return { ok: false, reason: 'expired' };
  return { ok: true, ticketId: payload.tid, tenantId: payload.tn, exp: payload.exp };
}

function publicBaseUrl(env = process.env) {
  return String(env.APP_URL || env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
}

/**
 * Link to the public feedback page for a ticket.
 * @param {{id: string, tenant_id?: string, tenantId?: string}} ticket
 * @param {{rating?: 'good'|'neutral'|'bad', baseUrl?: string, ttlDays?: number, now?: number, env?: object}} [opts]
 *        `rating` pre-selects a rating on the page (used by the three buttons in the e-mail).
 */
export function buildCsatLink(ticket, opts = {}) {
  const env = opts.env || process.env;
  const tenantId = ticket?.tenant_id ?? ticket?.tenantId;
  const token = signCsatToken({ ticketId: ticket?.id, tenantId }, { now: opts.now, ttlDays: opts.ttlDays, env });
  const url = new URL(`${(opts.baseUrl || publicBaseUrl(env)).replace(/\/+$/, '')}${CSAT_PAGE_PATH}`);
  url.searchParams.set('token', token);
  if (opts.rating) {
    if (!CSAT_RATINGS.includes(opts.rating)) throw new Error(`Invalid CSAT rating: ${opts.rating}`);
    url.searchParams.set('rating', opts.rating);
  }
  return url.toString();
}

/** { good, neutral, bad } links (same token, different pre-selected rating). */
export function buildCsatLinks(ticket, opts = {}) {
  const env = opts.env || process.env;
  const tenantId = ticket?.tenant_id ?? ticket?.tenantId;
  const token = signCsatToken({ ticketId: ticket?.id, tenantId }, { now: opts.now, ttlDays: opts.ttlDays, env });
  const base = (opts.baseUrl || publicBaseUrl(env)).replace(/\/+$/, '');
  const out = {};
  for (const rating of CSAT_RATINGS) {
    const url = new URL(`${base}${CSAT_PAGE_PATH}`);
    url.searchParams.set('token', token);
    url.searchParams.set('rating', rating);
    out[rating] = url.toString();
  }
  return out;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Ready-made HTML block (three buttons) for the "ticket resolved" e-mail. */
export function csatEmailHtml(ticket, opts = {}) {
  const links = buildCsatLinks(ticket, opts);
  const button = (href, label, color) =>
    `<a href="${esc(href)}" style="display:inline-block;padding:12px 20px;margin:0 6px 8px 0;border-radius:10px;background:${color};color:#ffffff;font-weight:600;text-decoration:none;font-family:-apple-system,Segoe UI,Roboto,sans-serif">${label}</a>`;
  return [
    '<div style="margin-top:24px;padding-top:16px;border-top:1px solid #e5e5ea">',
    '<p style="margin:0 0 12px 0;font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px">How did we do?</p>',
    button(links.good, 'Good', '#248a3d'),
    button(links.neutral, 'Okay', '#8e8e93'),
    button(links.bad, 'Bad', '#d70015'),
    '</div>',
  ].join('');
}

export default { CSAT_RATINGS, signCsatToken, verifyCsatToken, buildCsatLink, buildCsatLinks, csatEmailHtml };
