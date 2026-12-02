import EmailService from './emailService.js';
import templateEngine from './templateEngine.js';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import handlebars from 'handlebars';
import { renderEmailHtml } from './emailRenderer.js';
import { TICKET_EVENTS, buildTicketEmail } from './ticketNotificationRules.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Templates that still use the shared Handlebars helpers (templateEngine). Every ticket e-mail (created, assigned,
// comment, status) is rendered by ticketNotificationRules.js / emailRenderer.js instead.
const HELPER_TEMPLATES = new Set(['sla-deadline-warning']);

const baseUrlOf = (tenantData) => String(tenantData?.domain || process.env.APP_URL || process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');

class EmailNotificationService {
    constructor() {
        this.emailService = new EmailService();
        this.templateEngine = templateEngine;
        this.templates = new Map();
        this.initialized = false;

        this.initializeService().catch(err => console.warn('Email notification service initialization failed:', err.message));
    }

    /**
     * Initialize the email notification service
     */
    async initializeService() {
        try {
            await this.loadEmailTemplates();
            this.initialized = true;
            console.log('✅ Email notification service initialized successfully');
        } catch (error) {
            console.error('❌ Failed to initialize email notification service:', error);
        }
    }

    /**
     * Load the helper-based templates (see HELPER_TEMPLATES)
     */
    async loadEmailTemplates() {
        const templatesDir = path.join(__dirname, '../templates/email');

        try {
            const baseTemplate = await fs.readFile(path.join(templatesDir, 'base.hbs'), 'utf8');
            const templateFiles = await fs.readdir(templatesDir);

            for (const file of templateFiles) {
                if (!file.endsWith('.hbs')) continue;
                const templateName = file.replace('.hbs', '');
                if (!HELPER_TEMPLATES.has(templateName)) continue;

                const templateContent = await fs.readFile(path.join(templatesDir, file), 'utf8');
                const fullTemplate = baseTemplate.replace('{{> body}}', () => templateContent);
                this.templates.set(templateName, handlebars.compile(fullTemplate));
                console.log(`📧 Loaded email template: ${templateName}`);
            }
        } catch (error) {
            console.error('❌ Error loading email templates:', error);
            throw error;
        }
    }

    async #sendTicketMail(event, { ticketData, recipientData, tenantData, actor, comment, previousStatus, newStatus, note, audience = 'assignee', variant }) {
        try {
            const recipient = {
                userId: recipientData.id || recipientData.userId || 'user',
                email: recipientData.email,
                name: recipientData.name,
                audience,
                variant,
            };
            const mail = buildTicketEmail({
                event,
                recipient,
                ticket: { ...ticketData, assignee_name: ticketData.assignee_name },
                actor,
                comment,
                previousStatus,
                newStatus,
                note,
                tenant: tenantData || {},
                baseUrl: baseUrlOf(tenantData),
                requesterName: ticketData.created_by_name || '',
            });
            const result = await this.emailService.sendEmail({ to: recipient.email, subject: mail.subject, text: mail.text, html: mail.html, tenantId: tenantData?.id || ticketData.tenant_id });
            console.log(`📧 ${event} e-mail for ticket ${ticketData.id}: ${result.success ? 'sent' : 'not sent'}`);
            return result;
        } catch (error) {
            console.error(`❌ Failed to send ${event} e-mail:`, error);
            return { success: false, error: error.message };
        }
    }

    /**
     * Send ticket assignment notification
     */
    async sendTicketAssignedNotification(ticketData, assigneeData, tenantData) {
        return this.#sendTicketMail(TICKET_EVENTS.ASSIGNED, {
            ticketData, recipientData: assigneeData, tenantData,
            actor: ticketData.created_by_name ? { name: ticketData.created_by_name } : null,
            variant: 'assigned',
        });
    }

    /**
     * Send ticket status update notification
     */
    async sendTicketStatusUpdateNotification(ticketData, userData, previousStatus, updateNote, tenantData) {
        const variant = ticketData.status === 'resolved' ? 'resolved' : ticketData.status === 'closed' ? 'closed' : 'changed';
        return this.#sendTicketMail(TICKET_EVENTS.STATUS_CHANGED, {
            ticketData, recipientData: userData, tenantData, previousStatus, newStatus: ticketData.status, note: updateNote || '',
            audience: variant === 'changed' ? 'assignee' : 'requester', variant,
        });
    }

    /**
     * Send comment added notification
     */
    async sendCommentAddedNotification(ticketData, commentData, userData, tenantData) {
        return this.#sendTicketMail(TICKET_EVENTS.COMMENTED, {
            ticketData, recipientData: userData, tenantData,
            comment: { content: commentData.content, author_name: commentData.author_name, is_internal: commentData.is_internal === true },
            audience: 'participant', variant: commentData.is_internal === true ? 'internal' : 'public',
        });
    }

    /**
     * Send SLA deadline warning notification
     */
    async sendSLADeadlineWarning(ticketData, userData, timeRemaining, tenantData) {
        if (!this.initialized) {
            console.warn('⚠️ Email service not initialized, skipping notification');
            return { success: false, error: 'Service not initialized' };
        }

        try {
            const template = this.templates.get('sla-deadline-warning');
            if (!template) {
                throw new Error('SLA deadline warning template not found');
            }

            const templateData = {
                ticket: ticketData,
                user: userData,
                time_remaining: timeRemaining,
                tenant: tenantData,
                subject: `[#${ticketData.id}] SLA deadline approaching: ${ticketData.title}`
            };

            const result = await this.emailService.sendEmail({
                tenantId: tenantData?.id || ticketData.tenant_id,
                to: userData.email,
                subject: templateData.subject,
                html: template(templateData),
                text: `SLA deadline approaching for [#${ticketData.id}] ${ticketData.title}${timeRemaining ? ` (${timeRemaining} left)` : ''}.`,
                notification_id: `sla-warning-${ticketData.id}-${Date.now()}`
            });

            console.log(`📧 SLA warning notification for ticket ${ticketData.id}: ${result.success ? 'sent' : 'not sent'}`);
            return result;

        } catch (error) {
            console.error(`❌ Failed to send SLA warning notification:`, error);
            return { success: false, error: error.message };
        }
    }

    /**
     * Send a plain test email (verifies provider settings end to end)
     */
    async sendTestEmail(toEmail, tenantData) {
        try {
            const tenant = tenantData || { name: 'FlowTicket', domain: baseUrlOf() };
            const subject = 'FlowTicket test email';
            const intro = `This is a test email from ${tenant.name || 'FlowTicket'}. If you can read it, outgoing email works.`;
            const html = renderEmailHtml('test-email', {
                subject,
                preheader: 'Outgoing email works.',
                tenant: { name: tenant.name },
                recipient: { name: 'there', email: toEmail },
                heading: 'Test email',
                intro,
                cta: { label: 'Open FlowTicket', url: baseUrlOf(tenant) },
            });
            const result = await this.emailService.sendEmail({
                tenantId: tenant.id,
                to: toEmail,
                subject,
                html,
                text: `${intro}\n\nProvider: ${this.emailService.provider}\nSent: ${new Date().toISOString()}`,
                notification_id: `test-email-${Date.now()}`
            });
            console.log(`📧 Test email to ${toEmail}: ${result.success ? 'sent' : 'not sent'}`);
            return result;
        } catch (error) {
            console.error(`❌ Failed to send test email:`, error);
            return { success: false, error: error.message };
        }
    }

    /**
     * Get email service status
     */
    getStatus() {
        return {
            initialized: this.initialized,
            templates_loaded: this.templates.size,
            email_configured: this.emailService.configured,
            email_provider: this.emailService.provider,
            available_templates: Array.from(this.templates.keys())
        };
    }
}

export default EmailNotificationService;
