/**
 * Maintenance mode for the API gateway.
 *
 * While `maintenance_mode.enabled` is on (Admin > Settings), every /api request is answered with 503 + Retry-After,
 * except:
 *   - sign-in and session housekeeping (/auth/*, /sso/*) so administrators can still get in,
 *   - GET /platform/status (the UI reads the state from it),
 *   - requests with a valid global_admin token (the people who switch maintenance off again).
 * Browsers that navigate to the API directly (Accept: text/html) get a small friendly page, API clients get JSON
 * { code: 'MAINTENANCE_MODE', message }.
 */
const BEARER = /^Bearer\s+([A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*)$/;
const ALWAYS_OPEN = [/^\/auth(\/|$)/, /^\/sso(\/|$)/, /^\/platform\/status\/?$/];
const RETRY_AFTER_SECONDS = 120;

const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function maintenancePage(message) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Back soon - FlowTicket</title>
<style>
:root{color-scheme:light dark;--bg:#f5f5f7;--fg:#1d1d1f;--muted:#6e6e73;--card:#fff;--border:#d2d2d7}
@media (prefers-color-scheme:dark){:root{--bg:#000;--fg:#f5f5f7;--muted:#a1a1a6;--card:#1c1c1e;--border:#38383a}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;padding:16px}
main{max-width:440px;background:var(--card);border:1px solid var(--border);border-radius:16px;padding:32px;text-align:center}
h1{font-size:22px;margin:0 0 8px}p{color:var(--muted);margin:0 0 20px}
a{display:inline-flex;align-items:center;min-height:44px;padding:0 20px;border-radius:10px;background:#0a84ff;color:#fff;text-decoration:none;font-weight:600}
</style></head><body><main role="main"><h1>We'll be right back</h1><p>${escapeHtml(message)}</p><a href="">Try again</a></main></body></html>`;
}

export function createMaintenanceMiddleware({ jwt, jwtConfig, secret, settings, log = console }) {
  return async function maintenance(req, res, next) {
    // mounted with app.use('/api', ...): req.path has no /api prefix
    if (req.method === 'OPTIONS' || ALWAYS_OPEN.some((re) => re.test(req.path))) return next();

    let state;
    try {
      state = await settings.get('maintenance_mode');
    } catch (error) {
      log.warn?.('GATEWAY: maintenance lookup failed:', error.message);
      return next();
    }
    if (!state?.enabled) return next();

    const match = BEARER.exec(String(req.headers.authorization || '').trim());
    if (match) {
      try {
        const decoded = jwtConfig.verifyJwt(jwt, match[1], secret);
        if (decoded.role === 'global_admin') return next();
      } catch { /* invalid token: treated like anyone else */ }
    }

    const message = state.message || 'FlowTicket is undergoing scheduled maintenance.';
    res.set('Retry-After', String(RETRY_AFTER_SECONDS));
    if (String(req.headers.accept || '').includes('text/html')) {
      return res.status(503).type('html').send(maintenancePage(message));
    }
    return res.status(503).json({ success: false, code: 'MAINTENANCE_MODE', error: message, message, maintenance: true });
  };
}
