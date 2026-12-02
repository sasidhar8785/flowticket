/**
 * Tenant admin routes of Settings > Email (all admin level in shared/service-permissions.cjs). The tenant always comes from the
 * verified token (req.user.tenantId), never from a header or the body. Passwords and keys go in and never come out: responses
 * only say `passwordSet` / `keySet`.
 *
 *   GET    /api/email/settings        the tenant's settings and which configuration is active (tenant / server / none)
 *   PUT    /api/email/settings        save provider, sender and the sealed password / key
 *   DELETE /api/email/settings        remove the tenant's own settings (mail goes through the shared server again, if there is one)
 *   POST   /api/email/settings/test   send a real test email to the signed-in admin's own address and report the real result
 */
import express from 'express';
import { EmailSettingsError, redactSecrets } from '../../../shared/tenant-email.js';
import { recordTenantAudit } from '../../../shared/tenant-audit.js';

const LABELS = {
  tenant_smtp: 'Using your server',
  tenant_sendgrid: 'Using your SendGrid account',
  server: 'Using the shared server',
  none: 'Not set up'
};
const labelOf = (status) => (status.source === 'tenant' ? LABELS[`tenant_${status.provider}`] || LABELS.tenant_smtp : LABELS[status.source] || LABELS.none);
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export function createEmailSettingsRoutes({ emailService, pool, rateLimit, rateLimitUserKey, logger = console }) {
  const router = express.Router();
  const testLimiter = rateLimit({
    keyGenerator: rateLimitUserKey, validate: false, windowMs: 60 * 1000, max: 6,
    message: { success: false, error: 'Too many test emails. Wait a minute and try again.' }
  });
  const store = () => {
    if (!emailService.tenantEmail) throw new EmailSettingsError('Per-organization email settings are not available in this environment', 503);
    return emailService.tenantEmail;
  };
  const tenantOf = (req) => req.user.tenantId;
  const audit = (req, action, details) => recordTenantAudit(pool, { tenantId: tenantOf(req), user: req.user, action, entityType: 'email_settings', details, ip: req.ip }, logger);
  const fail = (res, error, fallback) => {
    if (error instanceof EmailSettingsError) return res.status(error.status).json({ success: false, error: error.message });
    logger.error?.(`${fallback}: ${error.message}`);
    return res.status(500).json({ success: false, error: fallback });
  };

  async function view(tenantId) {
    const settings = await store().getSettings(tenantId);
    const status = await emailService.getStatusFor(tenantId);
    const server = emailService.getStatus();
    return {
      settings,
      active: { source: status.source, label: labelOf(status), provider: status.provider, from: status.from },
      server: { available: server.configured, provider: server.provider }
    };
  }

  router.get('/api/email/settings', async (req, res) => {
    try { res.json({ success: true, data: await view(tenantOf(req)) }); } catch (error) { fail(res, error, 'Email settings could not be loaded'); }
  });

  router.put('/api/email/settings', async (req, res) => {
    try {
      const { audit: details } = await store().save(tenantOf(req), req.user.id, req.body);
      await audit(req, 'email_settings.updated', details);
      res.json({ success: true, data: await view(tenantOf(req)) });
    } catch (error) { fail(res, error, 'Email settings could not be saved'); }
  });

  router.delete('/api/email/settings', async (req, res) => {
    try {
      await store().remove(tenantOf(req));
      await audit(req, 'email_settings.removed', { removed: true });
      res.json({ success: true, data: await view(tenantOf(req)) });
    } catch (error) { fail(res, error, 'Email settings could not be removed'); }
  });

  router.post('/api/email/settings/test', testLimiter, async (req, res) => {
    try {
      const tenantId = tenantOf(req);
      const to = String(req.user.email || '').trim();
      if (!EMAIL_RE.test(to)) return res.status(400).json({ success: false, error: 'Your account has no email address to send the test to' });
      const status = await emailService.getStatusFor(tenantId);
      if (!status.configured) {
        return res.json({ success: true, data: { ok: false, source: 'none', label: LABELS.none, error: 'Email is not set up yet. Save your settings first.' } });
      }
      const subject = 'FlowTicket test email';
      const text = `This is a test email from FlowTicket. If you can read it, outgoing email works.\n\nSent: ${new Date().toISOString()}`;
      const html = `<p>This is a test email from FlowTicket. If you can read it, outgoing email works.</p><p style="color:#6b7280;font-size:12px">Sent ${new Date().toISOString()}</p>`;
      const result = await emailService.sendEmail({ tenantId, to, subject, text, html, transactional: true });
      if (status.source === 'tenant') await store().recordTest(tenantId, result.success === true, result.error);
      res.json({
        success: true,
        data: {
          ok: result.success === true, source: result.source || status.source, label: labelOf({ source: result.source === 'tenant' ? 'tenant' : status.source, provider: result.provider }),
          provider: result.provider, to,
          ...(result.success ? { messageId: result.provider_message_id || null } : { error: redactSecrets(result.error || 'The test email could not be delivered', []) })
        }
      });
    } catch (error) { fail(res, error, 'The test email could not be sent'); }
  });

  return router;
}
