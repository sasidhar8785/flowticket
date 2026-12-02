/**
 * Tenant admin routes of Settings > AI assistant (mounted behind the role guard: all of these are admin level in
 * shared/service-permissions.cjs). The tenant always comes from the verified token (req.user.tenantId), never from a header
 * or the body. The API key goes in and never comes out: responses only say `keySet: true`.
 *
 *   GET    /ai/settings        provider, model, key status, active source, limits and usage right now
 *   PUT    /ai/settings        save provider / model / base URL / key / limits
 *   DELETE /ai/settings/key    remove the saved key
 *   POST   /ai/settings/test   a tiny real call on the active key, with the real result
 *   GET    /ai/usage?days=7|30 requests and tokens by feature and by day
 */
import express from 'express';
import { AiSettingsError } from './tenant-ai.js';
import { recordTenantAudit } from '../../../shared/tenant-audit.js';

export function createAiSettingsRoutes({ tenantAi, pool, rateLimit, rateLimitUserKey, logger = console }) {
  const router = express.Router();
  // A real model call per press: keep a runaway script from burning the tenant's quota or the shared key.
  const testLimiter = rateLimit({
    keyGenerator: rateLimitUserKey, validate: false, windowMs: 60 * 1000, max: 6,
    message: { success: false, error: 'Too many connection tests. Wait a minute and try again.' }
  });

  const tenantOf = (req) => req.user.tenantId;
  const audit = (req, action, details) => recordTenantAudit(pool, { tenantId: tenantOf(req), user: req.user, action, entityType: 'ai_settings', details, ip: req.ip }, logger);

  const fail = (res, error, fallback) => {
    if (error instanceof AiSettingsError) return res.status(error.status).json({ success: false, error: error.message });
    logger.error?.(`${fallback}: ${error.message}`);
    return res.status(500).json({ success: false, error: fallback });
  };

  router.get('/ai/settings', async (req, res) => {
    try {
      res.json({ success: true, data: await tenantAi.getSettings(tenantOf(req)) });
    } catch (error) { fail(res, error, 'AI settings could not be loaded'); }
  });

  router.put('/ai/settings', async (req, res) => {
    try {
      const { settings, audit: details } = await tenantAi.saveSettings(tenantOf(req), req.user.id, req.body);
      await audit(req, 'ai_settings.updated', details);
      res.json({ success: true, data: settings });
    } catch (error) { fail(res, error, 'AI settings could not be saved'); }
  });

  router.delete('/ai/settings/key', async (req, res) => {
    try {
      const settings = await tenantAi.removeKey(tenantOf(req), req.user.id);
      await audit(req, 'ai_settings.key_removed', { keyRemoved: true });
      res.json({ success: true, data: settings });
    } catch (error) { fail(res, error, 'The key could not be removed'); }
  });

  router.post('/ai/settings/test', testLimiter, async (req, res) => {
    try {
      const result = await tenantAi.testConnection(tenantOf(req), req.user.id);
      res.json({ success: true, data: result });
    } catch (error) { fail(res, error, 'The connection test could not run'); }
  });

  router.get('/ai/usage', async (req, res) => {
    try {
      const days = Number.parseInt(req.query.days, 10) === 30 ? 30 : 7;
      res.json({ success: true, data: await tenantAi.usage(tenantOf(req), days) });
    } catch (error) { fail(res, error, 'AI usage could not be loaded'); }
  });

  return router;
}
