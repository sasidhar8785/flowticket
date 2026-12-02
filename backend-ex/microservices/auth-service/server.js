import express from 'express';
import helmet from 'helmet';
import bcryptjs from 'bcryptjs';
import jsonwebtoken from 'jsonwebtoken';
import { createRequire } from 'module';
import { createDatabasePool, testConnection } from '../shared/database.js';
import { createAuthRouter, ensureAuthSchema } from './auth-router.js';
import { createInviteRouter } from './invite-routes.js';
import { createMailer } from '../../shared/mailer.js';
import { getTwoFactorKey } from '../../shared/two-factor.js';
import { resolveTrustProxy } from '../../shared/trust-proxy.js';
import { createErrorHandler } from '../../shared/validate.js';

const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');
const { startActiveSessionGauge } = require('../../shared/business-metrics.cjs');
const jwtConfig = require('../../shared/jwt-config.cjs');

console.log('Starting Auth Service...');

// Refuse to start in production with a missing / default / weak JWT_SECRET.
jwtConfig.assertJwtConfig();

// Two-step verification needs TWO_FACTOR_ENCRYPTION_KEY (32 bytes: 64 hex chars or base64) to store TOTP secrets
// encrypted. Without it 2FA is simply unavailable (setup answers 503, accounts that already enabled it cannot
// sign in); there is no fallback key outside NODE_ENV=development/test.
if (!getTwoFactorKey()) {
  console.warn('AUTH: TWO_FACTOR_ENCRYPTION_KEY is missing or invalid - two-step verification is DISABLED. ' +
    'Generate one with: openssl rand -hex 32');
}

const app = express();
const pool = createDatabasePool();

// The gateway is the only expected peer; trust its X-Forwarded-For (from loopback / private addresses) so that
// per-IP throttling and the tenant IP allowlist see the real client. Override for other topologies
// (e.g. AUTH_TRUST_PROXY=2, or a CIDR list). Never "true" on an internet-facing port.
app.set('trust proxy', resolveTrustProxy(process.env.AUTH_TRUST_PROXY));
app.disable('x-powered-by');

app.use(helmet());
app.use(express.json({ limit: '100kb' }));

const metricsMiddleware = setupMetrics(app, 'auth-service');
app.use(metricsMiddleware);

// Minimal request logging: never log credentials, tokens or e-mail addresses.
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - AUTH: ${req.method} ${req.path}`);
  next();
});

app.use(
  createAuthRouter({
    pool,
    jwt: jsonwebtoken,
    bcrypt: bcryptjs,
    jwtConfig,
    mailer: createMailer(),
  })
);

// Public invitation endpoints (POST /invite/info, /invite/accept)
app.use(createInviteRouter({ pool, jwt: jsonwebtoken, bcrypt: bcryptjs, jwtConfig }));

// 404 / error handling (no internals leaked)
app.use((req, res) => res.status(404).json({ success: false, error: 'Not found' }));
app.use(createErrorHandler({ service: 'auth' }));

const PORT = process.env.AUTH_SERVICE_PORT || 3001;

(async () => {
  await testConnection(pool);
  try {
    await ensureAuthSchema(pool); // idempotent: refresh-token, revocation, password-reset and two-factor tables
  } catch (error) {
    console.error('Could not ensure auth tables (run database/migrations/021_auth_token_security.sql):', error.message);
  }
  startActiveSessionGauge(pool); // auth_active_sessions, refreshed every 30s
  app.listen(PORT, () => {
    console.log(`Auth Service running on port ${PORT}`);
  });
})();

export default app;
