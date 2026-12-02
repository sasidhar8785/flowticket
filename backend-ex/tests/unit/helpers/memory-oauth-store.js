// In-memory implementation of the OAuth store contract (microservices/mcp-service/lib/oauth/pg-store.js) for unit tests.
// It keeps the same semantics the PostgreSQL store gets from its statements: single use codes and requests, rotation of
// refresh tokens, grants that are only live once activated, and revocation that removes the grant's tokens.
export function createMemoryOAuthStore({ now = () => Date.now() } = {}) {
  const s = {
    clients: new Map(), requests: new Map(), grants: new Map(), codes: new Map(), tokens: new Map(), blocks: new Set(),
    members: new Map(), // `${tenantId}:${userId}` -> { id, name, email, storedRole, active }
    tenants: new Map(), audit: [],
  };
  const at = (v) => new Date(v).getTime();
  const key = (t, u) => `${t}:${u}`;
  const grantView = (g) => g && { ...g };

  const store = {
    state: s,
    // ---- test helpers
    addMember(tenantId, member) { s.members.set(key(tenantId, member.id), { active: true, ...member }); },
    setTenantName(tenantId, name) { s.tenants.set(tenantId, name); },

    // ---- clients
    async insertClient(c) { s.clients.set(c.clientId, { ...c, createdAt: new Date(now()) }); },
    async getClient(id) { return s.clients.get(id) || null; },

    // ---- requests
    async insertRequest(r) { s.requests.set(r.idHash, { ...r, csrfHash: null, userId: null, tenantId: null, consumedAt: null }); },
    async getRequest(h) { return s.requests.get(h) || null; },
    async bindRequest(h, { userId, tenantId }) {
      const r = s.requests.get(h);
      if (!r || r.consumedAt || at(r.expiresAt) <= now() || (r.userId && r.userId !== userId)) return false;
      r.userId = userId; r.tenantId = tenantId;
      return true;
    },
    async setRequestCsrf(h, csrfHash) { s.requests.get(h).csrfHash = csrfHash; },
    async consumeRequest(h, userId) {
      const r = s.requests.get(h);
      if (!r || r.userId !== userId || r.consumedAt || at(r.expiresAt) <= now()) return false;
      r.consumedAt = new Date(now());
      return true;
    },

    // ---- grants
    async createGrant(g) { s.grants.set(g.id, { ...g, createdAt: new Date(now()), activatedAt: null, lastUsedAt: null, revokedAt: null, revokedReason: null }); },
    async getGrant(id) { return grantView(s.grants.get(id)) || null; },
    async activateGrant(id) {
      const g = s.grants.get(id);
      if (!g || g.revokedAt) return null;
      g.activatedAt ||= new Date(now());
      return grantView(g);
    },
    async revokeGrant(id, { reason, by = null }) {
      const g = s.grants.get(id);
      if (g && !g.revokedAt) { g.revokedAt = new Date(now()); g.revokedReason = reason; g.revokedBy = by; }
      for (const [h, t] of s.tokens) if (t.grantId === id) s.tokens.delete(h);
    },
    async revokeGrantsForClient(tenantId, clientId, { by = null } = {}) {
      let n = 0;
      for (const g of s.grants.values()) {
        if (g.tenantId === tenantId && g.clientId === clientId && !g.revokedAt) {
          if (g.activatedAt) n += 1;
          await store.revokeGrant(g.id, { reason: 'admin_block', by });
        }
      }
      return n;
    },
    async listGrants({ tenantId, userId = null }) {
      return [...s.grants.values()]
        .filter((g) => g.tenantId === tenantId && g.activatedAt && !g.revokedAt && (!userId || g.userId === userId))
        .map((g) => {
          const c = s.clients.get(g.clientId);
          const m = s.members.get(key(g.tenantId, g.userId));
          return { ...g, clientName: c.clientName, redirectUris: c.redirectUris, userName: m?.name, userEmail: m?.email, userRole: m?.storedRole };
        });
    },
    async findGrantByToken(h) {
      const t = s.tokens.get(h);
      const g = t && s.grants.get(t.grantId);
      return g ? { grantId: g.id, clientId: g.clientId } : null;
    },

    // ---- codes
    async insertCode(c) { s.codes.set(c.codeHash, { ...c, usedAt: null }); },
    async redeemCode(h) {
      const c = s.codes.get(h);
      if (!c) return { status: 'missing' };
      if (c.usedAt) return { status: 'reused', code: { ...c } };
      c.usedAt = new Date(now());
      return { status: at(c.expiresAt) <= now() ? 'expired' : 'ok', code: { ...c } };
    },

    // ---- tokens
    async insertToken(t) { s.tokens.set(t.hash, { ...t, usedAt: null, createdAt: new Date(now()) }); },
    async redeemRefreshToken(h, { clientId }) {
      const t = s.tokens.get(h);
      if (!t || t.kind !== 'refresh') return { status: 'missing' };
      const g = s.grants.get(t.grantId);
      if (t.usedAt) return { status: 'reused', grantId: t.grantId };
      if (!g || g.revokedAt || !g.activatedAt) return { status: 'missing' };
      if (g.clientId !== clientId) return { status: 'client_mismatch' };
      t.usedAt = new Date(now());
      if (at(t.expiresAt) <= now()) return { status: 'expired' };
      return { status: 'ok', grant: grantView(g) };
    },
    /** What the gateway's lookup returns for an access token (pg: pgOAuthLookups.findAccessToken). */
    async findAccessToken(h) {
      const t = s.tokens.get(h);
      if (!t || t.kind !== 'access' || at(t.expiresAt) <= now()) return null;
      const g = s.grants.get(t.grantId);
      if (!g || g.revokedAt || !g.activatedAt) return null;
      const c = s.clients.get(g.clientId);
      return { grant_id: g.id, tenant_id: g.tenantId, user_id: g.userId, scopes: g.scopes, resource: g.resource, last_used_at: g.lastUsedAt, client_id: c.clientId, client_name: c.clientName };
    },

    // ---- organization
    async resolveActor(tenantId, userId) {
      const m = s.members.get(key(tenantId, userId));
      if (!m || !m.active) return null;
      const role = ['viewer', 'customer'].includes(m.storedRole) ? 'viewer' : 'agent';
      return { id: m.id, name: m.name, email: m.email, storedRole: m.storedRole, role };
    },
    async getTenantName(id) { return s.tenants.get(id) || null; },
    async isClientBlocked(tenantId, clientId) { return s.blocks.has(`${tenantId}:${clientId}`); },
    async blockClient(tenantId, clientId) { s.blocks.add(`${tenantId}:${clientId}`); },
    async unblockClient(tenantId, clientId) { s.blocks.delete(`${tenantId}:${clientId}`); },
    async listClientsForTenant(tenantId) {
      const out = [];
      for (const c of s.clients.values()) {
        const gs = [...s.grants.values()].filter((g) => g.tenantId === tenantId && g.clientId === c.clientId && g.activatedAt);
        const blocked = s.blocks.has(`${tenantId}:${c.clientId}`);
        if (gs.length || blocked) {
          out.push({ ...c, activeGrants: gs.filter((g) => !g.revokedAt).length, lastUsedAt: null, blockedAt: blocked ? new Date(now()) : null });
        }
      }
      return out;
    },
    async audit(e) { s.audit.push(e); },
  };
  return store;
}
