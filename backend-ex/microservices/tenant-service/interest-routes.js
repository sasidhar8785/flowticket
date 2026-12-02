/**
 * "I'm interested" sign-ups from the public landing page.
 *
 *   POST   /interest                      public: anyone can leave name + e-mail (rate limited, honeypot, no IP stored)
 *   GET    /tenant/admin/interest         platform administrators: the list + counts
 *   DELETE /tenant/admin/interest/:id     platform administrators: remove one person (privacy request)
 *
 * Role levels live in shared/service-permissions.cjs. Table: interest_signups (migration 400).
 */
import { createRequire } from 'node:module';
import { rateLimit } from 'express-rate-limit';

const require = createRequire(import.meta.url);
const { rateLimitUserKey } = require('../../shared/service-rate-limit.cjs');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]{2,}$/;

export const TEAM_SIZES = ['just-me', '2-10', '11-50', '51-200', '200+'];
export const DEPLOYMENTS = ['self-host', 'hosted', 'evaluating'];

const clean = (value, max) => {
  if (value === undefined || value === null) return null;
  // eslint-disable-next-line no-control-regex
  const text = String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  return text ? text.slice(0, max) : null;
};

/** Validate a sign-up body. Returns { value } or { error } (a message safe to show the visitor). */
export function parseInterest(body) {
  const b = body && typeof body === 'object' ? body : {};
  const name = clean(b.name, 120);
  const email = clean(b.email, 254)?.toLowerCase() ?? null;
  if (!name) return { error: 'Please tell us your name.' };
  if (!email || !EMAIL.test(email)) return { error: 'Please enter a valid e-mail address.' };
  if (b.consent !== true) return { error: 'Please confirm that we may contact you about FlowTicket.' };
  const teamSize = clean(b.teamSize, 40);
  const deployment = clean(b.deployment, 40);
  return {
    value: {
      name,
      email,
      company: clean(b.company, 160),
      roleTitle: clean(b.roleTitle, 120),
      teamSize: TEAM_SIZES.includes(teamSize) ? teamSize : null,
      deployment: DEPLOYMENTS.includes(deployment) ? deployment : null,
      message: clean(b.message, 2000),
      source: clean(b.source, 80),
    },
  };
}

export function registerInterestRoutes(app, { pool, authenticateToken, isGlobalAdmin }) {
  // 5 sign-ups per address per hour is plenty for a person and stops a script flooding the table.
  const limiter = rateLimit({
    windowMs: Number(process.env.INTEREST_RATE_WINDOW_MS) || 60 * 60 * 1000,
    max: Number(process.env.INTEREST_RATE_LIMIT) || 5,
    keyGenerator: rateLimitUserKey,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    handler: (_req, res) => res.status(429).json({ success: false, error: 'Too many sign-ups from this connection. Please try again later.' }),
  });

  app.post('/interest', limiter, async (req, res) => {
    // Hidden "website" field: people never fill it in, bots do. Answer 200 so the bot learns nothing.
    if (req.body && typeof req.body.website === 'string' && req.body.website.trim() !== '') {
      return res.status(201).json({ success: true, data: { received: true } });
    }
    const parsed = parseInterest(req.body);
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const v = parsed.value;
    try {
      await pool.query(
        `INSERT INTO interest_signups (email, name, company, role_title, team_size, deployment, message, source, consent_contact)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
         ON CONFLICT (LOWER(email)) DO UPDATE SET
           name = EXCLUDED.name,
           company = COALESCE(EXCLUDED.company, interest_signups.company),
           role_title = COALESCE(EXCLUDED.role_title, interest_signups.role_title),
           team_size = COALESCE(EXCLUDED.team_size, interest_signups.team_size),
           deployment = COALESCE(EXCLUDED.deployment, interest_signups.deployment),
           message = COALESCE(EXCLUDED.message, interest_signups.message),
           source = COALESCE(EXCLUDED.source, interest_signups.source),
           updated_at = NOW()`,
        [v.email, v.name, v.company, v.roleTitle, v.teamSize, v.deployment, v.message, v.source],
      );
      return res.status(201).json({ success: true, data: { received: true } });
    } catch (error) {
      console.error('TENANT interest: save failed:', error?.message || error);
      return res.status(500).json({ success: false, error: 'We could not save that just now. Please try again.' });
    }
  });

  const globalOnly = (req, res) => {
    if (isGlobalAdmin(req.user)) return true;
    res.status(403).json({ success: false, error: 'Platform administrators only' });
    return false;
  };

  app.get('/tenant/admin/interest', authenticateToken, async (req, res) => {
    if (!globalOnly(req, res)) return;
    try {
      const rows = (await pool.query(
        `SELECT id, email, name, company, role_title AS "roleTitle", team_size AS "teamSize", deployment, message, source,
                created_at AS "createdAt", updated_at AS "updatedAt"
           FROM interest_signups ORDER BY created_at DESC LIMIT 5000`,
      )).rows;
      const countBy = (key) => rows.reduce((acc, r) => {
        const k = r[key] || 'not-said';
        acc[k] = (acc[k] || 0) + 1;
        return acc;
      }, {});
      const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
      return res.json({
        success: true,
        data: {
          total: rows.length,
          lastSevenDays: rows.filter((r) => new Date(r.createdAt).getTime() >= weekAgo).length,
          byDeployment: countBy('deployment'),
          byTeamSize: countBy('teamSize'),
          signups: rows,
        },
      });
    } catch (error) {
      console.error('TENANT interest: list failed:', error?.message || error);
      return res.status(500).json({ success: false, error: 'Failed to load the interest list' });
    }
  });

  app.delete('/tenant/admin/interest/:id', authenticateToken, async (req, res) => {
    if (!globalOnly(req, res)) return;
    if (!UUID.test(req.params.id)) return res.status(400).json({ success: false, error: 'Invalid id' });
    try {
      const result = await pool.query('DELETE FROM interest_signups WHERE id = $1', [req.params.id]);
      if (!result.rowCount) return res.status(404).json({ success: false, error: 'Not found' });
      return res.json({ success: true, data: { deleted: true } });
    } catch (error) {
      console.error('TENANT interest: delete failed:', error?.message || error);
      return res.status(500).json({ success: false, error: 'Failed to delete' });
    }
  });
}
