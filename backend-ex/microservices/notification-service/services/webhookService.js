import axios from 'axios';
import { assertSafeUrl, ssrfSafeAxiosOptions, SsrfError } from '../../../shared/ssrf-guard.js';
import { signWebhookBody } from '../../../shared/webhook-signature.js';
import { buildSlackBlocks, buildTeamsAdaptiveCard } from '../../../shared/chat-payloads.js';

// Headers a caller-supplied header map may never override.
const RESERVED_HEADERS = new Set(['host', 'content-length', 'content-type', 'transfer-encoding', 'connection', 'x-webhook-signature', 'x-webhook-timestamp']);

/**
 * Outbound webhooks (generic JSON, Slack incoming webhook, Teams Workflows webhook, Discord).
 *
 * Security:
 *  - Every destination is validated by the SSRF guard (https only, no private/loopback/metadata
 *    addresses, DNS re-checked at connect time, redirects disabled). See shared/ssrf-guard.js.
 *  - Bodies are signed (HMAC-SHA256 over "<timestamp>.<body>") when a secret is available:
 *    options.secret, else WEBHOOK_SECRET. See shared/webhook-signature.js for the verifier.
 */
class WebhookService {
    constructor({ http = axios } = {}) {
        this.http = http;
        this.timeout = parseInt(process.env.WEBHOOK_TIMEOUT) || 10000; // 10 seconds
        this.maxRetries = parseInt(process.env.WEBHOOK_MAX_RETRIES) || 3;
        this.userAgent = 'Flow-Ticket-Verse-Notifications/1.0';
    }

    /** Validate a user-supplied destination URL; throws SsrfError. */
    async assertDestination(url) {
        return assertSafeUrl(url);
    }
    
    /**
     * Send webhook notification
     * @param {object} options - Webhook options
     * @returns {object} - Delivery result
     */
    async sendWebhook(options) {
        const startTime = Date.now();
        
        try {
            const { url, payload, notification_id, headers = {} } = options;
            
            if (!url || !payload) {
                throw new Error('Missing required webhook parameters: url and payload');
            }
            
            // Validate URL (scheme, credentials, private/metadata addresses)
            await this.assertDestination(url);

            const method = String(options.method || 'POST').toUpperCase();
            const body = JSON.stringify(payload);

            // Prepare request headers (caller headers cannot override framing/signature headers)
            const requestHeaders = {};
            for (const [name, value] of Object.entries(headers || {})) {
                if (!RESERVED_HEADERS.has(name.toLowerCase())) requestHeaders[name] = value;
            }
            Object.assign(requestHeaders, {
                'Content-Type': 'application/json',
                'User-Agent': this.userAgent,
                'X-Notification-ID': notification_id || 'unknown',
                'X-Webhook-Source': 'flow-ticket-verse'
            });

            // Sign the exact bytes we send (secret per webhook, or the service-wide WEBHOOK_SECRET)
            const webhookSecret = options.secret || process.env.WEBHOOK_SECRET;
            if (webhookSecret) {
                const { timestamp, signature } = signWebhookBody(body, webhookSecret);
                requestHeaders['X-Webhook-Timestamp'] = timestamp;
                requestHeaders['X-Webhook-Signature'] = signature;
            }

            // Configure axios request
            const config = {
                method,
                url,
                headers: requestHeaders,
                timeout: this.timeout,
                validateStatus: (status) => status >= 200 && status < 300,
                ...ssrfSafeAxiosOptions() // agents with DNS re-validation, maxRedirects: 0, no env proxy
            };

            // Add payload based on method
            if (['POST', 'PUT', 'PATCH'].includes(method)) {
                config.data = body;
            } else if (method === 'GET') {
                config.params = payload;
            }

            // Send the webhook
            const response = await this.http(config);
            const deliveryTime = Date.now() - startTime;
            
            console.log(`Webhook delivered to ${this.describeTarget(url)} (${response.status}) - ${deliveryTime}ms`);
            
            return {
                success: true,
                provider: 'webhook',
                provider_message_id: response.headers['x-message-id'] || response.headers['x-request-id'],
                delivery_time_ms: deliveryTime,
                response_code: response.status,
                response_data: {
                    status: response.status,
                    statusText: response.statusText,
                    headers: this.sanitizeHeaders(response.headers),
                    data: this.truncateResponseData(response.data)
                }
            };
            
        } catch (error) {
            const deliveryTime = Date.now() - startTime;
            
            console.error(`Webhook delivery failed to ${this.describeTarget(options.url)}: ${error.message}`);
            
            return {
                success: false,
                provider: 'webhook',
                error: error.message,
                blocked: error instanceof SsrfError || undefined,
                delivery_time_ms: deliveryTime,
                response_code: error.response?.status,
                response_data: error.response ? {
                    status: error.response.status,
                    statusText: error.response.statusText,
                    headers: this.sanitizeHeaders(error.response.headers),
                    data: this.truncateResponseData(error.response.data)
                } : { error: error.message }
            };
        }
    }
    
    /**
     * Validate URL format
     * @param {string} url - URL to validate
     * @returns {boolean} - Is valid URL
     */
    isValidURL(url) {
        try {
            const parsedUrl = new URL(url);
            return ['http:', 'https:'].includes(parsedUrl.protocol);
        } catch (error) {
            return false;
        }
    }
    
    /** Host-only description for logs: webhook URLs usually carry the secret token in their path. */
    describeTarget(url) {
        try {
            return new URL(url).host;
        } catch {
            return 'invalid-url';
        }
    }

    /**
     * Sanitize response headers for logging
     * @param {object} headers - Response headers
     * @returns {object} - Sanitized headers
     */
    sanitizeHeaders(headers) {
        const sensitive = ['authorization', 'cookie', 'set-cookie', 'x-api-key'];
        const sanitized = {};
        
        for (const [key, value] of Object.entries(headers || {})) {
            if (sensitive.includes(key.toLowerCase())) {
                sanitized[key] = '[REDACTED]';
            } else {
                sanitized[key] = value;
            }
        }
        
        return sanitized;
    }
    
    /**
     * Truncate response data for logging
     * @param {any} data - Response data
     * @returns {any} - Truncated data
     */
    truncateResponseData(data) {
        if (typeof data === 'string') {
            return data.length > 1000 ? data.substring(0, 1000) + '...' : data;
        }
        
        if (typeof data === 'object' && data !== null) {
            const jsonString = JSON.stringify(data);
            if (jsonString.length > 1000) {
                return { truncated: true, preview: jsonString.substring(0, 1000) + '...' };
            }
            return data;
        }
        
        return data;
    }
    
    /**
     * Send webhook with retry logic
     * @param {object} options - Webhook options
     * @param {number} attempt - Current attempt number
     * @returns {object} - Delivery result
     */
    async sendWebhookWithRetry(options, attempt = 1) {
        const result = await this.sendWebhook(options);
        
        const permanent = result.blocked || (result.response_code >= 400 && result.response_code < 500 && ![408, 429].includes(result.response_code));
        if (!result.success && !permanent && attempt < this.maxRetries) {
            // Calculate exponential backoff delay
            const delay = Math.pow(2, attempt - 1) * 1000; // 1s, 2s, 4s, etc.
            
            console.log(`Retrying webhook delivery to ${this.describeTarget(options.url)} in ${delay}ms (attempt ${attempt + 1}/${this.maxRetries})`);
            
            await new Promise(resolve => setTimeout(resolve, delay));
            return this.sendWebhookWithRetry(options, attempt + 1);
        }
        
        return result;
    }
    
    /**
     * Pick the payload format a destination expects, from its hostname.
     * @returns {'slack'|'teams'|'discord'|'generic'}
     */
    detectFormat(url) {
        let host = '';
        let path = '';
        try {
            const parsed = new URL(url);
            host = parsed.hostname.toLowerCase();
            path = parsed.pathname;
        } catch {
            return 'generic';
        }
        if (host === 'hooks.slack.com') return 'slack';
        if ((host === 'discord.com' || host === 'discordapp.com') && path.startsWith('/api/webhooks/')) return 'discord';
        if (/(^|\.)(logic\.azure\.com|powerplatform\.com|webhook\.office\.com|outlook\.office\.com)$/.test(host)) return 'teams';
        return 'generic';
    }

    /**
     * Deliver a notification to a webhook URL, formatting it for Slack / Teams / Discord when the
     * URL points at one of them and falling back to the signed generic JSON payload otherwise.
     */
    async sendNotificationWebhook({ url, title, message, priority, ticket_url, genericPayload, notification_id, secret }) {
        const format = this.detectFormat(url);
        const common = { webhook_url: url, title, message, priority, ticket_url, notification_id };
        if (format === 'slack') return this.sendSlackNotification(common);
        if (format === 'teams') return this.sendTeamsNotification(common);
        if (format === 'discord') return this.sendDiscordNotification(common);
        return this.sendWebhook({ url, payload: genericPayload, notification_id, secret });
    }

    /**
     * Send Slack notification
     * @param {object} options - Slack webhook options
     * @returns {object} - Delivery result
     */
    async sendSlackNotification(options) {
        const { webhook_url, title, message, priority, ticket_url, color } = options;
        
        const slackPayload = buildSlackBlocks({
            title,
            message,
            color: color || this.getPriorityColor(priority),
            fields: [
                { title: 'Priority', value: this.getPriorityLabel(priority) },
                { title: 'Time', value: new Date().toISOString() }
            ],
            url: ticket_url
        });

        return this.sendWebhook({
            url: webhook_url,
            payload: slackPayload,
            notification_id: options.notification_id
        });
    }

    /**
     * Send Microsoft Teams notification (Workflows webhook, Adaptive Card envelope).
     * @param {object} options - Teams webhook options
     * @returns {object} - Delivery result
     */
    async sendTeamsNotification(options) {
        const { webhook_url, title, message, priority, ticket_url } = options;

        const teamsPayload = buildTeamsAdaptiveCard({
            title,
            message,
            facts: [
                { title: 'Priority', value: this.getPriorityLabel(priority) },
                { title: 'Time', value: new Date().toISOString() }
            ],
            actions: ticket_url ? [{ title: 'View ticket', url: ticket_url }] : []
        });

        return this.sendWebhook({
            url: webhook_url,
            payload: teamsPayload,
            notification_id: options.notification_id
        });
    }

    /**
     * Send Discord notification
     * @param {object} options - Discord webhook options
     * @returns {object} - Delivery result
     */
    async sendDiscordNotification(options) {
        const { webhook_url, title, message, priority, ticket_url } = options;
        
        const discordPayload = {
            embeds: [
                {
                    title: title,
                    description: message,
                    color: parseInt(this.getPriorityColor(priority).replace('#', ''), 16),
                    fields: [
                        {
                            name: 'Priority',
                            value: this.getPriorityLabel(priority),
                            inline: true
                        },
                        {
                            name: 'Timestamp',
                            value: new Date().toISOString(),
                            inline: true
                        }
                    ],
                    url: ticket_url,
                    timestamp: new Date().toISOString()
                }
            ]
        };
        
        return this.sendWebhook({
            url: webhook_url,
            payload: discordPayload,
            notification_id: options.notification_id
        });
    }
    
    /**
     * Get priority label
     * @param {number} priority - Priority number
     * @returns {string} - Priority label
     */
    getPriorityLabel(priority) {
        const labels = {
            1: 'Critical',
            2: 'High',
            3: 'Medium',
            4: 'Low'
        };
        return labels[priority] || 'Unknown';
    }
    
    /**
     * Get priority color
     * @param {number} priority - Priority number
     * @returns {string} - Color hex code
     */
    getPriorityColor(priority) {
        const colors = {
            1: '#dc3545', // Critical - Red
            2: '#fd7e14', // High - Orange
            3: '#ffc107', // Medium - Yellow
            4: '#28a745'  // Low - Green
        };
        return colors[priority] || '#6c757d';
    }
    
    /**
     * Test webhook endpoint
     * @param {string} url - Webhook URL to test
     * @returns {object} - Test result
     */
    async testWebhook(url) {
        const testPayload = {
            test: true,
            message: 'This is a test webhook from Flow Ticket Verse',
            timestamp: new Date().toISOString(),
            source: 'notification-service'
        };
        
        return this.sendWebhook({
            url,
            payload: testPayload,
            notification_id: 'test-webhook'
        });
    }
    
    /**
     * Validate webhook endpoint
     * @param {string} url - Webhook URL to validate
     * @returns {object} - Validation result
     */
    async validateWebhookEndpoint(url) {
        try {
            if (!this.isValidURL(url)) {
                return {
                    valid: false,
                    error: 'Invalid URL format'
                };
            }

            try {
                await this.assertDestination(url);
            } catch (guardError) {
                return { valid: false, error: guardError.message };
            }
            
            // Try a lightweight request first (HEAD or OPTIONS)
            const testConfig = {
                method: 'OPTIONS',
                url,
                timeout: 5000,
                headers: {
                    'User-Agent': this.userAgent
                },
                ...ssrfSafeAxiosOptions()
            };
            
            const response = await this.http(testConfig);
            
            return {
                valid: true,
                status: response.status,
                headers: this.sanitizeHeaders(response.headers),
                supports_options: true
            };
            
        } catch (error) {
            // If OPTIONS fails, try GET
            try {
                const getConfig = {
                    method: 'GET',
                    url,
                    timeout: 5000,
                    headers: {
                        'User-Agent': this.userAgent
                    },
                    ...ssrfSafeAxiosOptions()
                };
                
                const response = await this.http(getConfig);
                
                return {
                    valid: true,
                    status: response.status,
                    headers: this.sanitizeHeaders(response.headers),
                    supports_options: false,
                    note: 'Endpoint responds to GET but not OPTIONS'
                };
                
            } catch (getError) {
                return {
                    valid: false,
                    error: getError.message,
                    status: getError.response?.status
                };
            }
        }
    }
    
    /**
     * Get webhook statistics
     * @param {object} db - Database connection
     * @param {string} tenantId - Tenant ID
     * @param {string} period - Period (7d, 30d, etc.)
     * @returns {object} - Webhook statistics
     */
    async getWebhookStats(db, tenantId, period = '7d') {
        try {
            const periodMap = {
                '1d': '1 day',
                '7d': '7 days',
                '30d': '30 days',
                '90d': '90 days'
            };
            
            const periodInterval = periodMap[period] || '7 days';
            
            const statsQuery = `
                SELECT 
                    COUNT(*) as total_webhooks,
                    COUNT(*) FILTER (WHERE status = 'sent') as successful_webhooks,
                    COUNT(*) FILTER (WHERE status = 'failed') as failed_webhooks,
                    AVG(delivery_time_ms) as avg_delivery_time,
                    MAX(delivery_time_ms) as max_delivery_time,
                    MIN(delivery_time_ms) as min_delivery_time
                FROM notification_queue nq
                LEFT JOIN notification_delivery_log ndl ON nq.id = ndl.notification_id
                WHERE nq.tenant_id = $1 
                AND nq.channel = 'webhook'
                AND nq.created_at >= NOW() - INTERVAL '${periodInterval}'
            `;
            
            const result = await db.query(statsQuery, [tenantId]);
            
            return {
                period,
                stats: result.rows[0] || {
                    total_webhooks: 0,
                    successful_webhooks: 0,
                    failed_webhooks: 0,
                    avg_delivery_time: null,
                    max_delivery_time: null,
                    min_delivery_time: null
                }
            };
            
        } catch (error) {
            console.error('Error getting webhook stats:', error);
            throw error;
        }
    }
}

export default WebhookService;
