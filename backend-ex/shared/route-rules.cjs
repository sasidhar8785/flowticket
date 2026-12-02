'use strict';
/**
 * Declarative role guard shared by the microservices (see docs/guides/ROLES.md).
 *
 * Each service keeps one RULES table (backend-ex/shared/service-permissions.cjs):
 *   [method ('*' = any), path pattern, level]
 * and mounts createRouteGuard() ONCE before its routes. The guard
 *   - authenticates the request for every route that is not 'public',
 *   - answers 403 when the caller's role is below the route's level,
 *   - applies `defaultLevel` to routes that have no rule (fail closed: a route added later without a rule is
 *     admin-only, or whatever level the service chose, instead of "any signed-in tenant member").
 *
 * Levels: public (no authentication here, the route authenticates itself: API key, signed token, OAuth flow, health),
 *         any (every signed-in member, data scoping stays in the handler), staff, admin, global.
 *
 * Patterns: ':name' matches one segment, a trailing '*' matches one or more further segments. Matching is
 * case-insensitive and ignores trailing slashes because Express routing does too.
 */
const roles = require('./roles.cjs');

const LEVELS = Object.freeze(['public', 'any', 'staff', 'admin', 'global']);

const splitPath = (p) => String(p || '').split('?')[0].split('/').filter((s) => s.length > 0);

function matchPattern(pattern, segments) {
  const pat = splitPath(pattern);
  const wildcard = pat[pat.length - 1] === '*';
  const fixed = wildcard ? pat.slice(0, -1) : pat;
  if (wildcard ? segments.length <= fixed.length : segments.length !== fixed.length) return null;
  const params = {};
  for (let i = 0; i < fixed.length; i += 1) {
    if (fixed[i].startsWith(':')) {
      try { params[fixed[i].slice(1)] = decodeURIComponent(segments[i]); } catch { return null; }
    } else if (fixed[i].toLowerCase() !== segments[i].toLowerCase()) {
      return null;
    }
  }
  return params;
}

/** First matching rule: { method, pattern, level, params } or null. */
function matchRule(method, path, rules) {
  const segments = splitPath(path);
  const m = String(method || '').toUpperCase();
  for (const [ruleMethod, pattern, level] of rules) {
    if (ruleMethod !== '*' && ruleMethod !== m && !(m === 'HEAD' && ruleMethod === 'GET')) continue;
    const params = matchPattern(pattern, segments);
    if (params) return { method: ruleMethod, pattern, level, params };
  }
  return null;
}

/** Level that applies to a request: the matching rule's level, else `defaultLevel` (null = no rule at all). */
function levelFor(method, path, rules, defaultLevel = null) {
  const rule = matchRule(method, path, rules);
  return rule ? rule.level : defaultLevel;
}

/**
 * Express middleware factory.
 *   authenticate  the service's authenticateToken (sets req.user)
 *   rules         the service's RULES table
 *   defaultLevel  level for routes without a rule (default 'admin'); null lets them through untouched
 *   allowRoles    extra role names accepted at every level (e.g. 'service' for service-key callers a service's
 *                 own authenticate already verified)
 *   trusted       optional (req) => boolean, evaluated after `authenticate`: true skips the role check (callers
 *                 `authenticate` verified by other means than a user token, e.g. an assignment API key)
 */
function createRouteGuard({ authenticate, rules, defaultLevel = 'admin', allowRoles = [], trusted = null }) {
  if (typeof authenticate !== 'function') throw new Error('createRouteGuard: authenticate is required');
  for (const [, , level] of rules) {
    if (!LEVELS.includes(level)) throw new Error(`createRouteGuard: unknown level "${level}"`);
  }
  if (defaultLevel !== null && !LEVELS.includes(defaultLevel)) throw new Error(`createRouteGuard: unknown level "${defaultLevel}"`);

  return (req, res, next) => {
    const level = levelFor(req.method, req.path, rules, defaultLevel);
    if (level === null || level === 'public') return next();
    return authenticate(req, res, (authError) => {
      if (authError) return next(authError);
      const role = req.user && (req.user.role || req.user.user_role);
      if (allowRoles.includes(role) || (trusted && trusted(req))) return next();
      if (!roles.hasLevel(req.user, level)) {
        return res.status(403).json({ success: false, error: 'You do not have permission to do that.' });
      }
      return next();
    });
  };
}

/**
 * Test helper: the `app.get('/path'` / `router.post('/path'` style routes declared in a source file.
 * Returns [{ method, path }]; `*` and regex paths are skipped.
 */
function extractRoutes(source, { objects = ['app', 'router', 'publicRouter', 'adminRouter'] } = {}) {
  const re = new RegExp(`\\b(?:${objects.join('|')})\\.(get|post|put|patch|delete)\\(\\s*(['"\`])([^'"\`]+)\\2`, 'g');
  const out = [];
  for (const m of source.matchAll(re)) out.push({ method: m[1].toUpperCase(), path: m[3] });
  return out;
}

module.exports = { LEVELS, splitPath, matchPattern, matchRule, levelFor, createRouteGuard, extractRoutes };
