/**
 * Who is calling. Built from a VERIFIED access token only (signature, expiry and revocation checked in auth.js):
 *   - an API key: the gateway turned `Authorization: Bearer ft_...` into a 2 minute token for the key's tenant and
 *     member, with the key's scopes (authType 'api_key'). The role is the member's role: customer (viewer) or agent.
 *   - an OAuth connection (claude.ai, ChatGPT ... after the person approved it): the gateway turned `fto_...` into the same kind
 *     of token (authType 'oauth') for the approving person, with the scopes of the grant narrowed to their CURRENT role.
 *   - a normal user token: the user's own role, no scope limits (scopes === null).
 * The tenant always comes from the token, never from a header or a tool argument.
 */
import { createRequire } from 'node:module';
import { scopeAllows } from '../../../shared/api-key-auth.js';

const roles = createRequire(import.meta.url)('../../../shared/roles.cjs');

export function principalFromClaims(claims, token) {
  const isKey = claims.authType === 'api_key';
  const isOauth = claims.authType === 'oauth';
  return Object.freeze({
    userId: claims.userId || claims.id || null,
    tenantId: claims.tenantId || null,
    role: roles.normalizeRole(claims.role),
    name: claims.name || null,
    email: claims.email || null,
    authType: isKey ? 'api_key' : isOauth ? 'oauth' : 'user',
    keyId: isKey ? claims.apiKeyId || null : isOauth ? claims.oauthGrantId || null : null,
    keyName: isKey ? claims.apiKeyName || null : isOauth ? claims.oauthClientName || null : null,
    // null = unrestricted (a user token). A key or OAuth token without scopes can do nothing.
    scopes: isKey || isOauth ? Object.freeze(Array.isArray(claims.scopes) ? [...claims.scopes] : []) : null,
    token,
  });
}

export const isStaff = (principal) => roles.isStaff(principal);
export const isCustomer = (principal) => roles.isCustomer(principal);

/** Does the caller hold `scope`? tickets:write implies tickets:read. User tokens hold every scope. */
export const hasScope = (principal, scope) => principal.scopes === null || scopeAllows(principal.scopes, scope);

/** May the caller use a tool / resource that needs `scope` and role level `level` ('any' | 'staff')? */
export const canUse = (principal, { scope, level = 'any' }) => hasScope(principal, scope) && roles.hasLevel(principal, level);

/** One line for logs and the server instructions: who this connection is. */
export function describePrincipal(principal) {
  const who = principal.authType === 'api_key'
    ? `API key "${principal.keyName || principal.keyId}"`
    : principal.authType === 'oauth' ? `OAuth sign-in of "${principal.keyName || 'an assistant'}"` : 'user token';
  return `${who} as ${principal.role === 'viewer' ? 'a customer' : principal.role.replace('_', ' ')}`;
}
