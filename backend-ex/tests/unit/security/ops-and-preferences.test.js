import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import jwt from 'jsonwebtoken';
import { createOpsAccessMiddleware } from '../../../shared/ops-access.js';
import { authorizePreferencesAccess } from '../../../microservices/notification-service/controllers/notificationController.js';
import { createMailer } from '../../../shared/mailer.js';

const require = createRequire(import.meta.url);
const jwtConfig = require('../../../shared/jwt-config.cjs');
const SECRET = 'k8Qz!rT3vL0pX9mB2nC7dF5gH1jW6yUe-aS4oI8uP';
const T1 = '10000000-0000-0000-0000-000000000001';
const U1 = '20000000-0000-0000-0000-000000000001';
const U2 = '20000000-0000-0000-0000-000000000002';

const fakeRes = () => {
  const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  return res;
};

describe('/metrics and /api/circuit-breakers access', () => {
  const mw = (env = {}) => createOpsAccessMiddleware({ jwt, jwtConfig, secret: SECRET, env });
  const call = (m, authorization) => {
    const res = fakeRes();
    let nexted = false;
    m({ headers: authorization ? { authorization } : {} }, res, () => { nexted = true; });
    return { res, nexted };
  };

  it('rejects anonymous requests', () => {
    expect(call(mw(), undefined).res.code).toBe(401);
  });
  it('accepts the Prometheus METRICS_TOKEN (constant-time), only when it is long enough', () => {
    const token = 'p'.repeat(32);
    expect(call(mw({ METRICS_TOKEN: token }), `Bearer ${token}`).nexted).toBe(true);
    expect(call(mw({ METRICS_TOKEN: token }), `Bearer ${'p'.repeat(31)}`).res.code).toBe(401);
    expect(call(mw({ METRICS_TOKEN: 'short' }), 'Bearer short').nexted).toBe(false);
  });
  it('accepts only a verified global_admin JWT', () => {
    const t = (role, secret = SECRET, opts = { expiresIn: '5m' }) => jwt.sign({ role }, secret, opts);
    expect(call(mw(), `Bearer ${t('global_admin')}`).nexted).toBe(true);
    expect(call(mw(), `Bearer ${t('tenant_admin')}`).res.code).toBe(403);
    expect(call(mw(), `Bearer ${t('agent')}`).res.code).toBe(403);
    expect(call(mw(), `Bearer ${t('global_admin', 'z'.repeat(40))}`).res.code).toBe(401);
    expect(call(mw(), `Bearer ${t('global_admin', SECRET, { expiresIn: -5 })}`).res.code).toBe(401);
  });
});

describe('notification preferences ownership', () => {
  const db = (members) => ({ query: async (sql, params) => ({ rows: members.includes(`${params[0]}|${params[1]}`) ? [{}] : [] }) });
  const run = async (user, target, members = []) => {
    const res = fakeRes();
    const req = { user, tenantId: user.tenantId, db: db(members), body: { tenantId: 'attacker-tenant' }, query: { tenantId: 'attacker-tenant' } };
    const access = await authorizePreferencesAccess(req, res, target);
    return { access, res };
  };

  it('lets a user access their own preferences, in the token tenant (never a client-supplied one)', async () => {
    const { access } = await run({ userId: U1, tenantId: T1, role: 'agent' }, U1);
    expect(access).toEqual({ tenantId: T1 });
  });
  it("forbids a non-admin from touching someone else's preferences", async () => {
    const { access, res } = await run({ userId: U1, tenantId: T1, role: 'agent' }, U2, [`${U2}|${T1}`]);
    expect(access).toBeNull();
    expect(res.code).toBe(403);
  });
  it('lets a tenant admin manage members of the same tenant only', async () => {
    const admin = { userId: U1, tenantId: T1, role: 'tenant_admin' };
    expect((await run(admin, U2, [`${U2}|${T1}`])).access).toEqual({ tenantId: T1 });
    const other = await run(admin, U2, []);
    expect(other.access).toBeNull();
    expect(other.res.code).toBe(404);
  });
  it('rejects malformed user ids', async () => {
    const { access, res } = await run({ userId: U1, tenantId: T1, role: 'tenant_admin' }, "x' OR 1=1 --");
    expect(access).toBeNull();
    expect(res.code).toBe(400);
  });
});

describe('shared mailer', () => {
  it('never throws and reports unavailability', async () => {
    const m = createMailer({ loader: async () => { throw new Error('boom'); } });
    expect(await m.sendEmail({ to: 'a@b.co' })).toMatchObject({ success: false, code: 'EMAIL_UNAVAILABLE' });
  });
  it('delegates to the email service', async () => {
    const m = createMailer({ loader: async () => ({ sendEmail: async (o) => ({ success: true, echoed: o.to }) }) });
    expect(await m.sendEmail({ to: 'a@b.co' })).toEqual({ success: true, echoed: 'a@b.co' });
  });
});
