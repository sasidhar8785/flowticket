import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import http from 'http';
import fs from 'fs';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import { io as ioc } from 'socket.io-client';
import jwtConfig from '../../../shared/jwt-config.cjs';
import {
  SERVICE_ROOM, authenticateHandshake, emitToTenant, emitToUser, installSocketAuth, isValidServiceKey,
  serviceSocketAuth, tenantRoom, userRoom,
} from '../../../shared/socket-auth.js';
import { issueMfaChallenge } from '../../../shared/two-factor.js';

const SECRET = 'k8Qz!rT3vL0pX9mB2nC7dF5gH1jW6yUe-aS4oI8uP';
const SERVICE_KEY = crypto.randomBytes(32).toString('hex');
const env = { NODE_ENV: 'production', JWT_SECRET: SECRET, SERVICE_KEY };
const TENANT_A = '10000000-0000-0000-0000-00000000000a';
const TENANT_B = '10000000-0000-0000-0000-00000000000b';

const sign = (claims, secret = SECRET, opts = {}) =>
  jwt.sign({ userId: 'user-1', email: 'u@example.com', role: 'agent', jti: crypto.randomUUID(), sid: 's1', ...claims }, secret, { algorithm: 'HS256', expiresIn: '5m', ...opts });

let server;
let io;
let url;
let revokedJtis;
const clients = [];

beforeAll(async () => {
  revokedJtis = new Set();
  server = http.createServer();
  io = new Server(server, { cors: { origin: false } });
  // jwtConfig reads the secret through the injected env
  installSocketAuth(io, {
    jwt, jwtConfig, env, joinUserRoom: true,
    isRevoked: async (decoded) => revokedJtis.has(decoded.jti),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});

afterEach(() => {
  while (clients.length) clients.pop().close();
});

afterAll(async () => {
  io.close();
  await new Promise((resolve) => server.close(resolve));
});

/** Connects and resolves {connected, error, socket}. */
function connect(options = {}) {
  return new Promise((resolve) => {
    const socket = ioc(url, { transports: ['websocket'], reconnection: false, forceNew: true, timeout: 3000, ...options });
    clients.push(socket);
    socket.on('connect', () => resolve({ connected: true, socket }));
    socket.on('connect_error', (error) => resolve({ connected: false, error: error.message, socket }));
  });
}

/** Collects events of one name for `ms` milliseconds. */
const listen = (socket, event) => {
  const seen = [];
  socket.on(event, (payload) => seen.push(payload));
  return seen;
};
const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Socket.IO handshake authentication', () => {
  it('refuses connections without credentials, with garbage, wrongly signed, expired or tenant-less tokens', async () => {
    const attempts = [
      {},
      { auth: { token: 'garbage' } },
      { auth: { token: sign({ tenantId: TENANT_A }, 'another-secret-another-secret-another-secret') } },
      { auth: { token: sign({ tenantId: TENANT_A }, SECRET, { expiresIn: -10 }) } },
      { auth: { token: sign({ tenantId: undefined }) } },
      { auth: { token: sign({ tenantId: 'not-a-uuid' }) } },
      { auth: { token: jwt.sign({ userId: 'u', tenantId: TENANT_A }, SECRET, { algorithm: 'HS256' }) } }, // no exp
      { auth: { serviceKey: 'wrong-key' } },
      { auth: { token: { $ne: null } } },
    ];
    for (const options of attempts) {
      const r = await connect(options);
      expect(r.connected).toBe(false);
      expect(r.error).toBe('Authentication error');
    }
  });

  it('refuses a revoked token', async () => {
    const jti = crypto.randomUUID();
    revokedJtis.add(jti);
    const r = await connect({ auth: { token: sign({ tenantId: TENANT_A, jti }) } });
    expect(r.connected).toBe(false);
  });

  it('does not accept a 2FA mfa_token as a session token', async () => {
    const pool = { query: async () => ({ rows: [] }) };
    const mfa = await issueMfaChallenge({ pool, jwt, jwtConfig, env, userId: 'user-1' });
    expect((await connect({ auth: { token: mfa } })).connected).toBe(false);
  });

  it('accepts a valid access token in the handshake auth and as an Authorization header', async () => {
    const token = sign({ tenantId: TENANT_A });
    expect((await connect({ auth: { token } })).connected).toBe(true);
    const viaHeader = await connect({ transports: ['polling'], extraHeaders: { Authorization: `Bearer ${token}` } });
    expect(viaHeader.connected).toBe(true);
  });

  it('accepts the SERVICE_KEY, but never when SERVICE_KEY is unset or too short', async () => {
    expect((await connect({ auth: serviceSocketAuth(env) })).connected).toBe(true);
    expect((await connect({ transports: ['polling'], extraHeaders: { 'x-service-key': SERVICE_KEY } })).connected).toBe(true);
    expect(isValidServiceKey(SERVICE_KEY, env)).toBe(true);
    expect(isValidServiceKey(SERVICE_KEY, {})).toBe(false);
    expect(isValidServiceKey('short', { SERVICE_KEY: 'short' })).toBe(false);
    expect(isValidServiceKey('', env)).toBe(false);
    expect(await authenticateHandshake({ auth: { serviceKey: SERVICE_KEY }, headers: {} }, { jwt, jwtConfig, env: { ...env, SERVICE_KEY: '' } })).toBeNull();
  });

  it('allowService:false refuses SERVICE_KEY clients', async () => {
    const srv = http.createServer();
    const strict = new Server(srv);
    installSocketAuth(strict, { jwt, jwtConfig, env, allowService: false });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const client = ioc(`http://127.0.0.1:${srv.address().port}`, { transports: ['websocket'], reconnection: false, auth: { serviceKey: SERVICE_KEY } });
    const outcome = await new Promise((resolve) => {
      client.on('connect', () => resolve('connected'));
      client.on('connect_error', (e) => resolve(e.message));
    });
    expect(outcome).toBe('Authentication error');
    client.close();
    strict.close();
    await new Promise((resolve) => srv.close(resolve));
  });
});

describe('tenant scoping of emitted events', () => {
  it('delivers a tenant event to that tenant and to backend services only', async () => {
    const a1 = (await connect({ auth: { token: sign({ tenantId: TENANT_A, userId: 'a1' }) } })).socket;
    const a2 = (await connect({ auth: { token: sign({ tenantId: TENANT_A, userId: 'a2' }) } })).socket;
    const b1 = (await connect({ auth: { token: sign({ tenantId: TENANT_B, userId: 'b1' }) } })).socket;
    const svc = (await connect({ auth: serviceSocketAuth(env) })).socket;
    const seen = { a1: listen(a1, 'ticket_created'), a2: listen(a2, 'ticket_created'), b1: listen(b1, 'ticket_created'), svc: listen(svc, 'ticket_created') };

    emitToTenant(io, TENANT_A, 'ticket_created', { ticketId: 'T-A', tenantId: TENANT_A });
    emitToTenant(io, TENANT_B, 'ticket_created', { ticketId: 'T-B', tenantId: TENANT_B });
    await settle();

    expect(seen.a1.map((e) => e.ticketId)).toEqual(['T-A']);
    expect(seen.a2.map((e) => e.ticketId)).toEqual(['T-A']);
    expect(seen.b1.map((e) => e.ticketId)).toEqual(['T-B']);
    // the service sees every tenant, exactly once per event (it sits in the service room only)
    expect(seen.svc.map((e) => e.ticketId).sort()).toEqual(['T-A', 'T-B']);
  });

  it('a service socket that is also addressed via two rooms still receives each event once', async () => {
    const svc = (await connect({ auth: serviceSocketAuth(env) })).socket;
    const seen = listen(svc, 'x');
    io.to(tenantRoom(TENANT_A)).to(SERVICE_ROOM).to(SERVICE_ROOM).emit('x', 1);
    await settle();
    expect(seen).toEqual([1]);
  });

  it('events without a (valid) tenant reach backend services only, never user sockets', async () => {
    const a1 = (await connect({ auth: { token: sign({ tenantId: TENANT_A }) } })).socket;
    const svc = (await connect({ auth: serviceSocketAuth(env) })).socket;
    const seenA = listen(a1, 'ticket_updated');
    const seenSvc = listen(svc, 'ticket_updated');
    emitToTenant(io, undefined, 'ticket_updated', { n: 1 });
    emitToTenant(io, 'not-a-uuid', 'ticket_updated', { n: 2 });
    emitToTenant(io, null, 'ticket_updated', { n: 3 });
    await settle();
    expect(seenA).toEqual([]);
    expect(seenSvc).toHaveLength(3);
  });

  it('clients cannot join a tenant room by asking for it', async () => {
    const b1 = (await connect({ auth: { token: sign({ tenantId: TENANT_B }) } })).socket;
    const seen = listen(b1, 'ticket_created');
    for (const evt of ['join_tenant', 'join-tenant', 'subscribe', 'join']) b1.emit(evt, TENANT_A);
    await settle(50);
    emitToTenant(io, TENANT_A, 'ticket_created', { ticketId: 'secret' });
    await settle();
    expect(seen).toEqual([]);
  });

  it('customers (viewer, or an unknown role) never join the tenant room: they only get their own user room', async () => {
    const staff = (await connect({ auth: { token: sign({ tenantId: TENANT_A, userId: 'agent-1', role: 'agent' }) } })).socket;
    const customer = (await connect({ auth: { token: sign({ tenantId: TENANT_A, userId: 'cust-1', role: 'viewer' }) } })).socket;
    const legacy = (await connect({ auth: { token: sign({ tenantId: TENANT_A, userId: 'cust-2', role: 'customer' }) } })).socket;
    const unknown = (await connect({ auth: { token: sign({ tenantId: TENANT_A, userId: 'x-1', role: 'something-else' }) } })).socket;
    const seen = { staff: listen(staff, 'ticket_created'), customer: listen(customer, 'ticket_created'), legacy: listen(legacy, 'ticket_created'), unknown: listen(unknown, 'ticket_created') };
    const own = { customer: listen(customer, 'notification'), legacy: listen(legacy, 'notification') };

    emitToTenant(io, TENANT_A, 'ticket_created', { ticketId: 'T-OTHER-REQUESTER' });
    emitToUser(io, TENANT_A, 'cust-1', 'notification', { for: 'cust-1' });
    emitToUser(io, TENANT_A, 'cust-2', 'notification', { for: 'cust-2' });
    await settle();

    expect(seen.staff).toHaveLength(1);
    expect(seen.customer).toEqual([]);
    expect(seen.legacy).toEqual([]);
    expect(seen.unknown).toEqual([]);
    expect(own.customer).toEqual([{ for: 'cust-1' }]);
    expect(own.legacy).toEqual([{ for: 'cust-2' }]);
  });

  it('user rooms are tenant scoped: the same user id in another tenant does not receive the message', async () => {
    const sameIdA = (await connect({ auth: { token: sign({ tenantId: TENANT_A, userId: 'shared-id' }) } })).socket;
    const sameIdB = (await connect({ auth: { token: sign({ tenantId: TENANT_B, userId: 'shared-id' }) } })).socket;
    const seenA = listen(sameIdA, 'notification');
    const seenB = listen(sameIdB, 'notification');
    emitToUser(io, TENANT_A, 'shared-id', 'notification', { for: 'A' });
    await settle();
    expect(seenA).toEqual([{ for: 'A' }]);
    expect(seenB).toEqual([]);
    expect(userRoom(TENANT_A, 'u')).not.toBe(userRoom(TENANT_B, 'u'));
  });
});

describe('services use the helper (source guards)', () => {
  const read = (rel) => fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8');
  const code = (rel) => read(rel).split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');

  it('ticket-service authenticates sockets and never io.emit()s tenant events', () => {
    const src = code('microservices/ticket-service/server.js');
    expect(src).toContain('installSocketAuth(io');
    expect(src).not.toMatch(/\bio\.emit\(/);
  });

  it('service clients (workflow-service, notification-service) send the service key to ticket-service', () => {
    expect(read('microservices/workflow-service/server.js')).toMatch(/auth: serviceSocketAuth\(\)/);
    expect(read('microservices/notification-service/server.js').match(/auth: serviceSocketAuth\(\)/g)).toHaveLength(2);
  });

  it('no server lets a client pick the tenant room', () => {
    for (const f of [
      'microservices/workflow-service/server.js',
      'microservices/intelligent-ops-center/server.js',
      'microservices/advanced-analytics-service/server.js',
      'microservices/websocket-service/server.js',
      'microservices/notification-service/server.js',
      'microservices/ticket-service/server.js',
    ]) {
      const src = read(f);
      expect(src, f).not.toMatch(/socket\.join\(`tenant[-_:]\$\{(?!socket\.)/);
      // workflow-service creates (and secures) its Socket.IO server in enterprise-security.js
      if (!f.includes('workflow-service')) expect(src, f).toContain('installSocketAuth(');
    }
    expect(read('microservices/workflow-service/enterprise-security.js')).toContain('installSocketAuth(io');
  });

  it('websocket-service only lets a global admin broadcast to every tenant', () => {
    const src = code('microservices/websocket-service/server.js');
    expect(src).toMatch(/userRole === 'global_admin'\) \{\s*io\.emit\('system:maintenance'/);
    expect(src.match(/\bio\.emit\(/g)).toHaveLength(1);
  });
});
