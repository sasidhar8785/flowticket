/**
 * Public invitation endpoints (mounted by server.js next to the auth router; the gateway lists both as public paths):
 *
 *   POST /invite/info    { token }                      -> tenant name, invited e-mail, role, expiry, whether the account exists
 *   POST /invite/accept  { token, name?, password? }    -> consumes the token and creates the tenant membership
 *
 * The token is a bearer secret, so it travels in the request BODY (never in a URL that proxies would log) and is
 * only ever compared by its SHA-256 hash. Both endpoints are rate limited per IP and answer an unknown, expired,
 * revoked or already used token identically.
 *
 *  - new e-mail address : `name` + `password` create the account (tenant password policy applies) and the membership
 *  - existing account   : the invitee must be signed in as that account (Authorization: Bearer <access token>); the
 *                         membership is added with the invited role. Without a session the token is NOT consumed and
 *                         the answer is 401 { code: 'SIGN_IN_REQUIRED' }.
 */
import express from 'express';
import rateLimit from 'express-rate-limit';
import { acceptInvitation, lookupInvitation } from '../../shared/invitations.js';
import { createPolicyStore, validatePasswordAgainstPolicy } from '../../shared/security-policy.js';

const BEARER_RE = /^Bearer\s+([A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*)$/;
const INVALID_MESSAGE = 'This invitation is invalid or has expired. Ask your administrator to send a new one.';
const MAX_PASSWORD_LENGTH = 128;

const cleanName = (value) => {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const v = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return v.length >= 1 && v.length <= 200 ? v : null;
};

export function createInviteRouter({ pool, jwt, bcrypt, jwtConfig, env = process.env, log = console, policyStore = createPolicyStore({ pool, log }) }) {
  const router = express.Router();
  const rounds = Math.min(14, Math.max(10, parseInt(env.BCRYPT_ROUNDS || '12', 10) || 12));

  const limiter = (max) => rateLimit({
    windowMs: 15 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.ip || 'unknown',
    message: { success: false, error: 'Too many attempts, please try again later.' },
  });
  const infoLimiter = limiter(parseInt(env.INVITE_INFO_MAX_PER_IP || '30', 10));
  const acceptLimiter = limiter(parseInt(env.INVITE_ACCEPT_MAX_PER_IP || '20', 10));

  /** User id from an optional bearer token (verified + not revoked); null when absent or invalid. */
  async function signedInUserId(req) {
    const match = BEARER_RE.exec(String(req.headers.authorization || '').trim());
    if (!match) return null;
    let decoded;
    try {
      decoded = jwtConfig.verifyJwt(jwt, match[1], jwtConfig.getJwtSecret(env));
    } catch {
      return null;
    }
    if (!decoded?.userId) return null;
    try {
      const ids = [decoded.jti, decoded.sid ? `sid:${decoded.sid}` : null].filter(Boolean);
      const revoked = await pool.query(
        `SELECT 1 FROM auth_revoked_tokens
          WHERE expires_at > NOW()
            AND (jti = ANY($1::text[]) OR (jti = $2 AND revoked_at > to_timestamp($3)))
          LIMIT 1`,
        [ids, `uid:${decoded.userId}`, Number.isFinite(decoded.iat) ? decoded.iat : 0]
      );
      if (revoked.rows.length > 0) return null;
    } catch (error) {
      log.error('AUTH: invite revocation lookup failed:', error.message);
      return null;
    }
    return decoded.userId;
  }

  router.post('/invite/info', infoLimiter, async (req, res) => {
    try {
      const invitation = await lookupInvitation(pool, req.body?.token);
      if (!invitation) return res.status(404).json({ success: false, error: INVALID_MESSAGE });
      return res.json({
        success: true,
        data: {
          tenant_name: invitation.tenant_name,
          email: invitation.email,
          role: invitation.role,
          expires_at: invitation.expires_at,
          account_exists: invitation.account_exists,
        },
      });
    } catch (error) {
      log.error('AUTH: invite info error:', error.message);
      return res.status(500).json({ success: false, error: 'Could not load this invitation. Please try again.' });
    }
  });

  router.post('/invite/accept', acceptLimiter, async (req, res) => {
    try {
      const { token, password } = req.body || {};
      const invitation = await lookupInvitation(pool, token);
      if (!invitation) return res.status(400).json({ success: false, error: INVALID_MESSAGE });

      let outcome;
      if (invitation.account_exists) {
        const userId = await signedInUserId(req);
        if (!userId) {
          return res.status(401).json({ success: false, code: 'SIGN_IN_REQUIRED', error: 'Sign in with the invited email address to accept this invitation.' });
        }
        outcome = await acceptInvitation(pool, { token, signedInUserId: userId });
      } else {
        const name = cleanName(req.body?.name);
        if (!name) return res.status(400).json({ success: false, code: 'NAME_REQUIRED', error: 'Enter your name.' });
        if (typeof password !== 'string' || password.length > MAX_PASSWORD_LENGTH) {
          return res.status(400).json({ success: false, code: 'WEAK_PASSWORD', error: `Choose a password of up to ${MAX_PASSWORD_LENGTH} characters.` });
        }
        const policy = await policyStore.get(invitation.tenant_id);
        const weak = validatePasswordAgainstPolicy(password, policy, { email: invitation.email, name });
        if (weak) return res.status(400).json({ success: false, code: 'WEAK_PASSWORD', error: weak });
        const passwordHash = await bcrypt.hash(password, rounds);
        outcome = await acceptInvitation(pool, { token, name, passwordHash });
      }

      if (!outcome.ok) {
        if (outcome.code === 'SIGN_IN_REQUIRED') {
          return res.status(401).json({ success: false, code: 'SIGN_IN_REQUIRED', error: 'Sign in with the invited email address to accept this invitation.' });
        }
        return res.status(400).json({ success: false, error: INVALID_MESSAGE });
      }

      log.log?.(`AUTH: invitation accepted (${outcome.createdAccount ? 'new account' : 'existing account'}, role ${outcome.role})`);
      return res.status(outcome.createdAccount ? 201 : 200).json({
        success: true,
        message: outcome.createdAccount ? 'Your account is ready. Sign in to continue.' : 'You have joined the organization.',
        data: { tenant_name: invitation.tenant_name, role: outcome.role, created_account: outcome.createdAccount, email: invitation.email },
      });
    } catch (error) {
      log.error('AUTH: invite accept error:', error.message);
      return res.status(500).json({ success: false, error: 'Could not accept this invitation. Please try again.' });
    }
  });

  return router;
}
