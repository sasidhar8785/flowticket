/**
 * Handshake authentication + tenant scoping for every Socket.IO server in the platform.
 *
 * Why: a Socket.IO server without a handshake check lets anybody connect, and `io.emit(...)` / a client supplied
 * "join room X" hands every tenant's events to them. Rules enforced here:
 *
 *  - A connection must present EITHER
 *      auth.token       an access token (also accepted as `Authorization: Bearer ...`), verified exactly like
 *                       the HTTP APIs (HS256 pinned, exp required, revocation checked when `isRevoked` is given), or
 *      auth.serviceKey  the shared SERVICE_KEY (also `X-Service-Key`) for backend services such as the
 *                       workflow- and notification-service. Compared in constant time; refused when SERVICE_KEY
 *                       is unset or shorter than 32 characters.
 *    Anything else is refused with one generic "Authentication error". Tokens are NEVER read from the URL.
 *  - The tenant always comes from the verified token. Clients cannot choose a room.
 *  - Staff sockets join only `tenant:<their tenant>` (and optionally a tenant-scoped user room). Customers (role
 *    viewer, or an unknown role) never join the tenant room: its events carry other requesters' data. They only get
 *    their own user room. Service sockets
 *    join the internal `service` room that receives every tenant's events (they process events for all tenants).
 *  - Emit with emitToTenant(): `tenant:<id>` + `service` only. Never io.emit() tenant data.
 *
 * Note: the token is checked at connect time only; a connected socket is not dropped when its access token
 * expires or is revoked later (clients re-authenticate on reconnect).
 */
import crypto from 'crypto';
import { createRequire } from 'module';

const { isCustomer } = createRequire(import.meta.url)('./roles.cjs');

export const SERVICE_ROOM = 'service';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BEARER_RE = /^Bearer\s+([A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*)$/;

export const tenantRoom = (tenantId) => `tenant:${tenantId}`;
export const userRoom = (tenantId, userId) => `tenant:${tenantId}:user:${userId}`;

/** Constant-time comparison of a presented service key against SERVICE_KEY. */
export function isValidServiceKey(presented, env = process.env) {
  const expected = env.SERVICE_KEY;
  if (!expected || expected.length < 32 || typeof presented !== 'string' || presented.length === 0) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Handshake `auth` object for backend services connecting to another service's Socket.IO server. */
export function serviceSocketAuth(env = process.env) {
  return { serviceKey: env.SERVICE_KEY || '' };
}

/**
 * Verifies a handshake. Resolves to a principal ({type:'user', userId, tenantId, role, email, sid, jti} or
 * {type:'service'}) or null.
 */
export async function authenticateHandshake(handshake, { jwt, jwtConfig, env = process.env, isRevoked = null, log = console } = {}) {
  const auth = handshake?.auth || {};
  const headers = handshake?.headers || {};

  const serviceKey = typeof auth.serviceKey === 'string' && auth.serviceKey ? auth.serviceKey : headers['x-service-key'];
  if (serviceKey) {
    return isValidServiceKey(String(serviceKey), env) ? { type: 'service' } : null;
  }

  let token = typeof auth.token === 'string' ? auth.token.trim() : '';
  if (!token) {
    const match = BEARER_RE.exec(String(headers.authorization || '').trim());
    token = match ? match[1] : '';
  }
  if (!token || token.length > 4096) return null;

  let decoded;
  try {
    decoded = jwtConfig.verifyJwt(jwt, token, jwtConfig.getJwtSecret(env));
  } catch {
    return null;
  }
  const userId = decoded.userId || decoded.id;
  // A token without a tenant must not end up in a shared "undefined" room.
  if (!userId || typeof decoded.tenantId !== 'string' || !UUID_RE.test(decoded.tenantId)) return null;

  if (isRevoked) {
    try {
      if (await isRevoked(decoded)) return null;
    } catch (error) {
      log.error?.('socket auth: revocation lookup failed:', error.message);
      return null;
    }
  }
  return {
    type: 'user',
    userId,
    tenantId: decoded.tenantId,
    role: decoded.role,
    email: decoded.email,
    sid: decoded.sid,
    jti: decoded.jti,
  };
}

/**
 * Installs the handshake check on `io` and joins every authenticated socket to its rooms.
 *   socket.data.principal   the verified principal
 *   socket.userId / tenantId / userEmail / userRole   (legacy fields, set for user sockets only)
 * @param {object} io Socket.IO server
 * @param {object} deps {jwt, jwtConfig, env?, isRevoked?, log?, joinUserRoom?, allowService?} - allowService:false
 *        refuses SERVICE_KEY connections (servers whose handlers assume a user socket)
 */
export function installSocketAuth(io, deps) {
  io.use(async (socket, next) => {
    try {
      const principal = await authenticateHandshake(socket.handshake, deps);
      if (!principal || (principal.type === 'service' && deps.allowService === false)) {
        return next(new Error('Authentication error'));
      }
      socket.data.principal = principal;
      if (principal.type === 'service') {
        socket.join(SERVICE_ROOM);
      } else {
        socket.userId = principal.userId;
        socket.tenantId = principal.tenantId;
        socket.userEmail = principal.email;
        socket.userRole = principal.role;
        if (!isCustomer({ role: principal.role })) socket.join(tenantRoom(principal.tenantId));
        if (deps.joinUserRoom) socket.join(userRoom(principal.tenantId, principal.userId));
      }
      return next();
    } catch (error) {
      deps.log?.error?.('socket auth error:', error.message);
      return next(new Error('Authentication error'));
    }
  });
}

/** Emits to the sockets of ONE tenant (+ backend services). Without a tenant only services receive it. */
export function emitToTenant(io, tenantId, event, payload) {
  if (typeof tenantId === 'string' && UUID_RE.test(tenantId.trim())) {
    io.to(tenantRoom(tenantId.trim())).to(SERVICE_ROOM).emit(event, payload);
  } else {
    io.to(SERVICE_ROOM).emit(event, payload);
  }
}

/** Emits to one user of one tenant (+ backend services). */
export function emitToUser(io, tenantId, userId, event, payload) {
  io.to(userRoom(tenantId, userId)).to(SERVICE_ROOM).emit(event, payload);
}
