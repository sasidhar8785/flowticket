/**
 * Shared mail helper: thin lazy wrapper around the notification-service EmailService
 * (SendGrid or SMTP, configured through the usual SENDGRID_API_KEY / SMTP_* environment variables).
 *
 * `sendEmail()` never throws. When email is not configured it resolves
 * { success: false, code: 'EMAIL_NOT_CONFIGURED' } and callers decide what to do.
 */
export function createMailer({ env = process.env, loader } = {}) {
  let servicePromise;
  const load = loader || (async () => {
    const mod = await import('../microservices/notification-service/services/emailService.js');
    return new mod.default(env);
  });

  return {
    async sendEmail(options) {
      try {
        servicePromise = servicePromise || load();
        const service = await servicePromise;
        // account / security mail is exempt from the platform's "Email notifications" switch
        return await service.sendEmail({ ...options, transactional: true });
      } catch (error) {
        servicePromise = undefined; // allow a retry on the next call
        return { success: false, code: 'EMAIL_UNAVAILABLE', error: error.message };
      }
    },
  };
}

export default createMailer;
