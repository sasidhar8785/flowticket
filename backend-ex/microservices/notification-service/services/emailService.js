import nodemailer from 'nodemailer';
import sgMail from '@sendgrid/mail';
import { createPlatformSettings, createSettingsPool } from '../../../shared/platform-settings.js';
import { createTenantEmailStore, resolveSmtpTarget, emailPolicy, redactSecrets } from '../../../shared/tenant-email.js';

const SENDGRID_RETRYABLE = new Set([429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Several components each create an EmailService; keep start-up logging to one line per message.
const logged = new Set();
const logOnce = (level, message) => {
    if (logged.has(message)) return;
    logged.add(message);
    console[level](message);
};

// The platform-wide "Email notifications" switch (Admin > Settings > Quick settings, table platform_settings).
// One lazily created reader per process; it fails open (a settings lookup error never silences e-mail).
let sharedPlatformSettings;
const defaultPlatformSettings = () => {
    sharedPlatformSettings = sharedPlatformSettings || createPlatformSettings({ pool: createSettingsPool() });
    return sharedPlatformSettings;
};

// One lazily created reader of the tenants' own email settings per process (same idea as the platform switch above).
let sharedTenantEmail;
const defaultTenantEmail = () => {
    sharedTenantEmail = sharedTenantEmail || createTenantEmailStore({ pool: createSettingsPool() });
    return sharedTenantEmail;
};

const TENANT_TRANSPORT_TTL_MS = 5 * 60 * 1000;

/**
 * Email delivery via SendGrid or SMTP (SMTP also covers AWS SES, Mailgun, Postmark, Gmail, ...).
 *
 * Mail that belongs to a tenant (`sendEmail({ tenantId, ... })`) goes out through the tenant's own settings when it has
 * saved some (Settings > Email, shared/tenant-email.js); otherwise, and for mail without a tenant (password reset by address),
 * the server-wide configuration below is used.
 *
 * Server-wide provider selection:
 *   EMAIL_PROVIDER=sendgrid|smtp  (optional; otherwise SendGrid if SENDGRID_API_KEY is set,
 *                                  else SMTP if SMTP_HOST is set, else email is "not configured")
 *
 * When nothing is configured the service still starts, logs one line, and every send/verify returns
 * { success: false, code: 'EMAIL_NOT_CONFIGURED' } instead of attempting a connection to localhost.
 */
class EmailService {
    constructor(env = process.env, deps = {}) {
        this.env = env;
        this.nodemailer = deps.nodemailer || nodemailer;
        this.sgMail = deps.sgMail || sgMail;
        // Only the real process environment consults the platform switch; instances built with a custom env (tests) do not.
        this.platformSettings = deps.platformSettings || (env === process.env && process.env.NODE_ENV !== 'test' ? defaultPlatformSettings() : null);
        // Tenant settings are only read for the real process environment (instances built with a custom env, as in tests, inject their own).
        this.tenantEmail = deps.tenantEmail || (env === process.env && process.env.NODE_ENV !== 'test' ? defaultTenantEmail() : null);
        this.resolveSmtpTarget = deps.resolveSmtpTarget || resolveSmtpTarget;
        this.tenantTransports = new Map(); // `${tenantId}:${updatedAt}` -> { at, client }
        this.provider = null; // 'sendgrid' | 'smtp' | null (not configured)
        this.transporter = null;
        this.initializeProvider();
    }

    /** True when a delivery provider is configured. */
    get configured() {
        return this.provider !== null;
    }

    getStatus() {
        return {
            configured: this.configured,
            provider: this.provider,
            from: this.getFromAddress() || null
        };
    }

    initializeProvider() {
        const requested = (this.env.EMAIL_PROVIDER || '').toLowerCase();
        const hasSendGrid = Boolean(this.env.SENDGRID_API_KEY);
        const hasSmtp = Boolean(this.env.SMTP_HOST);

        if (requested === 'aws-ses') {
            logOnce('warn', 'EMAIL_PROVIDER=aws-ses is no longer a separate mode: use SMTP with your SES SMTP credentials (SMTP_HOST=email-smtp.<region>.amazonaws.com)');
        }

        let chosen = null;
        if (requested === 'sendgrid') chosen = hasSendGrid ? 'sendgrid' : null;
        else if (requested === 'smtp') chosen = hasSmtp ? 'smtp' : null;
        else if (hasSendGrid) chosen = 'sendgrid';
        else if (hasSmtp) chosen = 'smtp';

        if (chosen === 'sendgrid') {
            this.initializeSendGrid();
        } else if (chosen === 'smtp') {
            this.initializeSMTP();
        } else {
            logOnce('warn', 'Email not configured: set SENDGRID_API_KEY or SMTP_HOST (see .env.example). Email notifications are disabled.');
        }
    }

    initializeSendGrid() {
        this.sgMail.setApiKey(this.env.SENDGRID_API_KEY);
        this.sgMail.setTimeout(parseInt(this.env.EMAIL_TIMEOUT_MS, 10) || 15000);
        this.provider = 'sendgrid';
        logOnce('log', 'Email provider: SendGrid');
    }

    initializeSMTP() {
        const port = parseInt(this.env.SMTP_PORT, 10) || 587;
        const config = {
            host: this.env.SMTP_HOST,
            port,
            // Implicit TLS on 465, STARTTLS elsewhere (nodemailer upgrades automatically when offered).
            secure: this.env.SMTP_SECURE ? this.env.SMTP_SECURE === 'true' : port === 465,
            requireTLS: this.env.SMTP_REQUIRE_TLS === 'true',
            connectionTimeout: parseInt(this.env.EMAIL_TIMEOUT_MS, 10) || 15000,
            greetingTimeout: parseInt(this.env.EMAIL_TIMEOUT_MS, 10) || 15000,
            socketTimeout: 30000
        };
        const user = this.env.SMTP_USER;
        const pass = this.env.SMTP_PASS || this.env.SMTP_PASSWORD;
        if (user && pass) config.auth = { user, pass };

        this.transporter = this.nodemailer.createTransport(config);
        this.provider = 'smtp';
        logOnce('log', `Email provider: SMTP (${config.host}:${config.port}${config.auth ? ', authenticated' : ', no auth'})`);
    }

    getFromAddress(override) {
        const candidate = override || this.env.EMAIL_FROM || (this.env.SMTP_USER && this.env.SMTP_USER.includes('@') ? this.env.SMTP_USER : '');
        return candidate || null;
    }

    notConfiguredResult(startTime) {
        return {
            success: false,
            provider: null,
            code: 'EMAIL_NOT_CONFIGURED',
            error: 'Email is not configured. An administrator can set it up in Settings > Email (or the server operator can set SENDGRID_API_KEY or SMTP_HOST).',
            delivery_time_ms: Date.now() - startTime
        };
    }

    /** Settings of the tenant, or null (no tenant, no settings of its own). Throws when they cannot be read. */
    async tenantConfigFor(tenantId) {
        if (!tenantId || !this.tenantEmail) return null;
        return await this.tenantEmail.resolve(tenantId);
    }

    /**
     * Which configuration mail of this tenant goes through, for the settings pages:
     * { source: 'tenant' | 'server' | 'none', configured, provider, from }
     */
    async getStatusFor(tenantId) {
        const own = await this.tenantConfigFor(tenantId);
        if (own) {
            const from = own.from.name ? `${own.from.name} <${own.from.address}>` : own.from.address;
            return { source: 'tenant', configured: true, provider: own.provider, from };
        }
        const server = this.getStatus();
        return { source: server.configured ? 'server' : 'none', configured: server.configured, provider: server.provider, from: server.from };
    }

    tenantFromHeader(config) {
        const { name, address } = config.from;
        return name ? `${name} <${address}>` : address;
    }

    /** SendGrid client or SMTP transporter of a tenant; rebuilt when its settings change and every few minutes (DNS may move). */
    async tenantClient(config) {
        const cacheKey = `${config.tenantId}:${config.updatedAt}`;
        const hit = this.tenantTransports.get(cacheKey);
        if (hit && Date.now() - hit.at < TENANT_TRANSPORT_TTL_MS) return hit.client;
        const timeout = parseInt(this.env.EMAIL_TIMEOUT_MS, 10) || 15000;
        let client;
        if (config.provider === 'sendgrid') {
            // a MailService per tenant: the default export keeps ONE api key for the whole process
            client = new this.sgMail.MailService();
            client.setApiKey(config.sendgridKey);
            client.setTimeout(timeout);
        } else {
            const { host, port, security, user, pass } = config.smtp;
            const target = await this.resolveSmtpTarget(host, { allowPrivate: emailPolicy(this.env).allowPrivateHosts });
            const options = {
                host: target.address, port,
                secure: security === 'tls', requireTLS: security === 'starttls', ignoreTLS: security === 'none',
                connectionTimeout: timeout, greetingTimeout: timeout, socketTimeout: 30000
            };
            // connect to the address that passed the SSRF check, but verify the certificate against the name the admin typed
            if (target.address !== target.host) options.tls = { servername: target.host };
            if (user && pass) options.auth = { user, pass };
            client = this.nodemailer.createTransport(options);
        }
        for (const [k, v] of this.tenantTransports) if (Date.now() - v.at >= TENANT_TRANSPORT_TTL_MS) this.tenantTransports.delete(k);
        this.tenantTransports.set(cacheKey, { at: Date.now(), client });
        return client;
    }

    tenantSecrets(config) {
        return [config.smtp?.pass, config.sendgridKey];
    }

    /**
     * Send email
     * @param {object} options - { to, subject, text, html, from, replyTo, attachments, tenantId }
     *   `tenantId`: the tenant's own email settings are used when it has some, else the server-wide ones.
     * @returns {object} - Delivery result (never throws); `source` is 'tenant' or 'server'
     */
    async sendEmail(options) {
        const startTime = Date.now();

        let tenantConfig = null;
        try {
            tenantConfig = await this.tenantConfigFor(options?.tenantId);
        } catch (error) {
            console.error(`Email settings of tenant ${options.tenantId} could not be read: ${error.message}`);
            return { success: false, provider: null, code: 'EMAIL_SETTINGS_UNAVAILABLE', error: "The organization's email settings could not be read. Try again in a moment.", delivery_time_ms: Date.now() - startTime };
        }
        if (tenantConfig?.unreadable || (tenantConfig && !(tenantConfig.provider === 'sendgrid' ? tenantConfig.sendgridKey : true))) {
            return { success: false, provider: tenantConfig.provider, source: 'tenant', code: 'EMAIL_SECRET_UNREADABLE', error: 'The saved email password or key can no longer be read. Enter it again in Settings > Email.', delivery_time_ms: Date.now() - startTime };
        }

        if (!tenantConfig && !this.configured) return this.notConfiguredResult(startTime);
        const provider = tenantConfig ? tenantConfig.provider : this.provider;
        const source = tenantConfig ? 'tenant' : 'server';

        // Account and security mail (password reset, invitations, 2FA: shared/mailer.js sets `transactional`) always goes out;
        // notification e-mail honours the platform switch.
        if (!options?.transactional && this.platformSettings) {
            let allowed = true;
            try { allowed = await this.platformSettings.isEnabled('email_notifications', true); } catch { /* fail open */ }
            if (!allowed) {
                return {
                    success: false,
                    skipped: true,
                    code: 'EMAIL_DISABLED_BY_ADMIN',
                    provider,
                    source,
                    error: 'E-mail notifications are turned off by a platform administrator (Admin > Settings).',
                    delivery_time_ms: Date.now() - startTime
                };
            }
        }

        try {
            const { to, subject, text, html, from, replyTo, attachments, headers, messageId } = options;

            if (!to || !subject || (!text && !html)) {
                throw new Error('Missing required email parameters: to, subject, and text/html');
            }

            let fromHeader;
            if (tenantConfig) {
                fromHeader = this.tenantFromHeader(tenantConfig);
            } else {
                const fromAddress = this.getFromAddress(from);
                if (!fromAddress) {
                    throw new Error('No sender address: set EMAIL_FROM');
                }
                const fromName = this.env.EMAIL_FROM_NAME || 'Flow Ticket Verse';
                fromHeader = fromAddress.includes('<') ? fromAddress : `${fromName} <${fromAddress}>`;
            }

            const payload = { to, from: fromHeader, subject, text, html, replyTo: replyTo || tenantConfig?.replyTo || undefined, attachments, headers, messageId };
            let result;
            if (tenantConfig) {
                const client = await this.tenantClient(tenantConfig);
                result = provider === 'sendgrid' ? await this.sendViaSendGrid(payload, client) : await this.sendViaSMTP(payload, client);
            } else {
                result = provider === 'sendgrid' ? await this.sendViaSendGrid(payload) : await this.sendViaSMTP(payload);
            }

            const deliveryTime = Date.now() - startTime;
            console.log(`Email sent via ${provider} (${source}, ${deliveryTime}ms)`);

            return {
                success: true,
                provider,
                source,
                provider_message_id: result.messageId || result.id,
                delivery_time_ms: deliveryTime,
                response_data: { messageId: result.messageId || result.id }
            };
        } catch (error) {
            const deliveryTime = Date.now() - startTime;
            const message = tenantConfig ? redactSecrets(error.message, this.tenantSecrets(tenantConfig)) : error.message;
            console.error(`Email delivery failed via ${provider} (${source}): ${message}`);

            return {
                success: false,
                provider,
                source,
                error: message,
                delivery_time_ms: deliveryTime,
                response_code: error.code || error.statusCode,
                // Never return the raw provider response/transport (may contain credentials).
                response_data: { message, code: error.code || error.statusCode }
            };
        }
    }

    /**
     * Send email via SendGrid (retries 429/5xx twice with backoff)
     */
    async sendViaSendGrid(emailData, client = this.sgMail) {
        const msg = {
            to: emailData.to,
            from: emailData.from,
            subject: emailData.subject,
            text: emailData.text,
            html: emailData.html
        };

        if (emailData.replyTo) {
            msg.replyTo = emailData.replyTo;
        }

        // Custom headers (threading / loop protection). SendGrid assigns the Message-ID itself, so messageId is SMTP only.
        if (emailData.headers && Object.keys(emailData.headers).length > 0) {
            msg.headers = emailData.headers;
        }

        if (emailData.attachments && emailData.attachments.length > 0) {
            msg.attachments = emailData.attachments.map(att => ({
                content: att.content,
                filename: att.filename,
                type: att.contentType,
                disposition: 'attachment'
            }));
        }

        for (let attempt = 0; ; attempt++) {
            try {
                const [response] = await client.send(msg);
                return {
                    messageId: response.headers['x-message-id'],
                    id: response.headers['x-message-id']
                };
            } catch (error) {
                const status = error.code || error.response?.statusCode;
                if (attempt >= 2 || !SENDGRID_RETRYABLE.has(status)) {
                    const detail = error.response?.body?.errors?.map(e => e.message).join('; ');
                    const wrapped = new Error(detail ? `SendGrid rejected the request: ${detail}` : `SendGrid request failed: ${error.message}`);
                    wrapped.statusCode = status;
                    throw wrapped;
                }
                await sleep(500 * 2 ** attempt);
            }
        }
    }

    /**
     * Send email via SMTP
     */
    async sendViaSMTP(emailData, transporter = this.transporter) {
        return await transporter.sendMail(emailData);
    }

    /**
     * Verify the provider credentials with a real call (no mail is sent).
     * @returns {object} - { success, provider, ... }
     */
    async verifyConfiguration(tenantId) {
        let own = null;
        try {
            own = await this.tenantConfigFor(tenantId);
        } catch {
            return { success: false, provider: null, code: 'EMAIL_SETTINGS_UNAVAILABLE', error: "The organization's email settings could not be read." };
        }
        if (!own && !this.configured) {
            return { success: false, provider: null, code: 'EMAIL_NOT_CONFIGURED', error: 'Email is not configured' };
        }
        const provider = own ? own.provider : this.provider;
        const src = own ? { source: 'tenant' } : {}; // server-wide results keep their original shape
        try {
            if (own && (own.unreadable || (provider === 'sendgrid' && !own.sendgridKey))) {
                return { success: false, provider, source: 'tenant', error: 'The saved email password or key can no longer be read. Enter it again in Settings > Email.' };
            }
            const client = own ? await this.tenantClient(own) : null;
            if (provider === 'sendgrid') {
                // /v3/scopes works for any valid key and does not send mail.
                const [response] = await (client || this.sgMail).client.request({ method: 'GET', url: '/v3/scopes' });
                const scopes = response.body?.scopes || [];
                if (!scopes.includes('mail.send')) {
                    return { success: false, provider: 'sendgrid', ...src, error: 'API key is valid but lacks the mail.send permission' };
                }
                return { success: true, provider: 'sendgrid', ...src };
            }

            const transporter = client || this.transporter;
            await transporter.verify();
            return {
                success: true,
                provider: 'smtp',
                ...src,
                host: own ? own.smtp.host : transporter.options.host,
                port: transporter.options.port
            };
        } catch (error) {
            return {
                success: false,
                provider,
                ...src,
                error: redactSecrets(error.response?.body?.errors?.[0]?.message || error.message, own ? this.tenantSecrets(own) : [])
            };
        }
    }

    /**
     * Send test email
     * @param {string} to - Recipient email
     * @returns {object} - Test result
     */
    async sendTestEmail(to, tenantId) {
        const testContent = {
            to,
            tenantId,
            subject: '🧪 Flow Ticket Verse - Email Service Test',
            text: `This is a test email from Flow Ticket Verse notification system.
            
Provider: ${this.provider}
Timestamp: ${new Date().toISOString()}
            
If you received this email, the notification system is working correctly!`,
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                    <h2 style="color: #2563eb;">🧪 Flow Ticket Verse - Email Service Test</h2>
                    <p>This is a test email from Flow Ticket Verse notification system.</p>
                    <div style="background: #f3f4f6; padding: 1rem; border-radius: 0.5rem; margin: 1rem 0;">
                        <strong>Provider:</strong> ${this.provider}<br>
                        <strong>Timestamp:</strong> ${new Date().toISOString()}
                    </div>
                    <p style="color: #16a34a;">✅ If you received this email, the notification system is working correctly!</p>
                    <hr style="margin: 2rem 0; border: none; border-top: 1px solid #e5e7eb;">
                    <p style="font-size: 0.875rem; color: #6b7280;">
                        This email was sent by Flow Ticket Verse notification system.<br>
                        If you received this in error, please contact your system administrator.
                    </p>
                </div>
            `
        };
        
        return await this.sendEmail(testContent);
    }
    
    /**
     * Get email templates for different notification types
     * @param {string} type - Template type
     * @returns {object} - Email template
     */
    getEmailTemplate(type) {
        const templates = {
            sla_breach: {
                subject: '🚨 SLA Breach Alert: {{ticket.title}}',
                html: `
                    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                        <div style="background: #dc3545; color: white; padding: 1rem; border-radius: 0.5rem 0.5rem 0 0;">
                            <h2 style="margin: 0; font-size: 1.25rem;">🚨 SLA Breach Alert</h2>
                        </div>
                        <div style="background: #fff; border: 1px solid #dc3545; padding: 1.5rem; border-radius: 0 0 0.5rem 0.5rem;">
                            <p>Hello <strong>{{assignee.name}}</strong>,</p>
                            <p>Ticket <strong>#{{ticket.id}}</strong> is approaching SLA breach in <strong style="color: #dc3545;">{{timeRemaining}} minutes</strong>.</p>
                            
                            <div style="background: #f8f9fa; padding: 1rem; border-radius: 0.5rem; margin: 1rem 0;">
                                <h3 style="margin-top: 0; color: #495057;">Ticket Details</h3>
                                <table style="width: 100%; border-collapse: collapse;">
                                    <tr><td style="padding: 0.25rem 0; font-weight: bold;">Title:</td><td>{{ticket.title}}</td></tr>
                                    <tr><td style="padding: 0.25rem 0; font-weight: bold;">Priority:</td><td><span style="color: {{priorityColor ticket.priority}};">{{priorityLabel ticket.priority}}</span></td></tr>
                                    <tr><td style="padding: 0.25rem 0; font-weight: bold;">Customer:</td><td>{{customer.name}}</td></tr>
                                    <tr><td style="padding: 0.25rem 0; font-weight: bold;">Created:</td><td>{{formatDate ticket.createdAt}}</td></tr>
                                    <tr><td style="padding: 0.25rem 0; font-weight: bold;">SLA Deadline:</td><td>{{formatDate ticket.slaDeadline}}</td></tr>
                                    <tr><td style="padding: 0.25rem 0; font-weight: bold;">Status:</td><td>{{statusLabel ticket.status}}</td></tr>
                                </table>
                            </div>
                            
                            <div style="background: #fff3cd; border: 1px solid #ffeaa7; padding: 1rem; border-radius: 0.5rem; margin: 1rem 0;">
                                <strong>⚠️ Action Required:</strong> Please take immediate action to prevent SLA violation.
                            </div>
                            
                            <div style="text-align: center; margin: 1.5rem 0;">
                                <a href="{{ticketUrl}}" style="background: #007bff; color: white; padding: 0.75rem 1.5rem; text-decoration: none; border-radius: 0.25rem; display: inline-block;">View Ticket</a>
                            </div>
                            
                            <p>Best regards,<br>Flow Ticket Verse System</p>
                        </div>
                    </div>
                `
            },
            
            ticket_assigned: {
                subject: '📋 New Ticket Assigned: {{ticket.title}}',
                html: `
                    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                        <div style="background: #007bff; color: white; padding: 1rem; border-radius: 0.5rem 0.5rem 0 0;">
                            <h2 style="margin: 0; font-size: 1.25rem;">📋 New Ticket Assigned</h2>
                        </div>
                        <div style="background: #fff; border: 1px solid #007bff; padding: 1.5rem; border-radius: 0 0 0.5rem 0.5rem;">
                            <p>Hello <strong>{{assignee.name}}</strong>,</p>
                            <p>A new ticket has been assigned to you.</p>
                            
                            <div style="background: #f8f9fa; padding: 1rem; border-radius: 0.5rem; margin: 1rem 0;">
                                <h3 style="margin-top: 0; color: #495057;">Ticket Details</h3>
                                <table style="width: 100%; border-collapse: collapse;">
                                    <tr><td style="padding: 0.25rem 0; font-weight: bold;">Ticket ID:</td><td>#{{ticket.id}}</td></tr>
                                    <tr><td style="padding: 0.25rem 0; font-weight: bold;">Title:</td><td>{{ticket.title}}</td></tr>
                                    <tr><td style="padding: 0.25rem 0; font-weight: bold;">Priority:</td><td><span style="color: {{priorityColor ticket.priority}};">{{priorityLabel ticket.priority}}</span></td></tr>
                                    <tr><td style="padding: 0.25rem 0; font-weight: bold;">Category:</td><td>{{ticket.category}}</td></tr>
                                    <tr><td style="padding: 0.25rem 0; font-weight: bold;">Customer:</td><td>{{customer.name}}</td></tr>
                                    <tr><td style="padding: 0.25rem 0; font-weight: bold;">Due Date:</td><td>{{formatDate ticket.dueDate}}</td></tr>
                                </table>
                            </div>
                            
                            <div style="background: #e3f2fd; padding: 1rem; border-radius: 0.5rem; margin: 1rem 0;">
                                <h4 style="margin-top: 0;">Description:</h4>
                                <p style="margin-bottom: 0;">{{ticket.description}}</p>
                            </div>
                            
                            <div style="text-align: center; margin: 1.5rem 0;">
                                <a href="{{ticketUrl}}" style="background: #007bff; color: white; padding: 0.75rem 1.5rem; text-decoration: none; border-radius: 0.25rem; display: inline-block;">View Ticket</a>
                            </div>
                            
                            <p>Best regards,<br>Flow Ticket Verse System</p>
                        </div>
                    </div>
                `
            }
        };
        
        return templates[type] || templates.ticket_assigned;
    }
}

export default EmailService;
