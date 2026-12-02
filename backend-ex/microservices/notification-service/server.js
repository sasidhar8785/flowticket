// Load environment variables
import dotenv from 'dotenv';
dotenv.config({ path: '../../.env' });

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createRequire } from 'module';
import { createDatabasePool, testConnection } from '../shared/database.js';
import Redis from 'ioredis';
import WebSocket, { WebSocketServer } from 'ws';
import { Server } from 'socket.io';
import http from 'http';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { installSocketAuth, authenticateHandshake, serviceSocketAuth, userRoom } from '../../shared/socket-auth.js';
import { isTokenRevoked } from '../shared/token-revocation.js';

// Import simple metrics
const require = createRequire(import.meta.url);
const { createServiceLimiter, rateLimitUserKey } = require('../../shared/service-rate-limit.cjs');
const { setupMetrics } = require('../../shared/simple-metrics.cjs');
const jwtConfig = require('../../shared/jwt-config.cjs');

// Controllers
import notificationController from './controllers/notificationController.js';
import templateController from './controllers/templateController.js';
import templateEngine from './services/templateEngine.js';
import ruleController from './controllers/ruleController.js';
import analyticsController from './controllers/analyticsController.js';
import adminController from './controllers/adminController.js';
import userController from './controllers/userController.js';

// Auth middleware
import { 
    authenticateToken, 
    requireAdmin, 
    requireGlobalAdmin, 
    ensureTenantAccess, 
    optionalAuth 
} from '../shared/authMiddleware.cjs';
import servicePermissions from '../../shared/service-permissions.cjs';

// Services
import notificationProcessor from './workers/notificationProcessor.js';
import EmailNotificationService from './services/emailNotificationService.js';
import TicketNotificationService from './services/ticketNotificationService.js';
import { createEmailSettingsRoutes } from './lib/email-settings-routes.js';
import { createErrorHandler, uuidParams, checkValue, text, email as emailRule } from '../../shared/validate.js';
import { dbInputErrorsMiddleware, watchPool } from '../../shared/db-input-errors.js';

const app = express();
const server = http.createServer(app);

// WebSocket server for real-time notifications (plain WebSocket on specific path)
const wss = new WebSocketServer({ 
    server,
    path: '/ws' // Use /ws path to avoid conflict with Socket.IO
});

// Socket.IO server for frontend compatibility
const io = new Server(server, {
    cors: {
        origin: ['http://localhost:8081', 'http://localhost:8080', 'http://localhost:3000', 'http://localhost:3002', 'http://localhost:3006', 'http://localhost:3009'],
        methods: ['GET', 'POST'],
        credentials: true
    }
});

// Handshake authentication: the browser sends its access token in `auth.token`. Sockets join a room that is
// scoped to (verified tenant, verified user) - never a room chosen by the client - so notifications of one
// tenant can only reach that tenant's users.
const revocationCheck = (decoded) => isTokenRevoked(decoded.jti, decoded.sid, { uid: decoded.userId, iat: decoded.iat });
installSocketAuth(io, { jwt, jwtConfig, isRevoked: revocationCheck, joinUserRoom: true });

// Socket.IO Client Connections for Event Listening
// socket.io-client is only needed to listen to other services' events. It is not (yet) declared in
// package.json, so a missing install must not stop this service from booting.
let SocketIOClient;
try {
  ({ io: SocketIOClient } = await import('socket.io-client'));
} catch {
  console.warn('⚠️ [notification-service] socket.io-client is not installed - cross-service event listening is DISABLED (run: npm i socket.io-client)');
  SocketIOClient = () => ({ id: null, io: { engine: { transport: { name: 'none' } } }, on() { return this; }, emit() {}, disconnect() {} });
}

let ticketServiceClient = null;
let workflowServiceClient = null;

// Connect to Ticket Service for ticket events
function connectToTicketService() {
  console.log('🔌 Connecting to Ticket Service for event listening...');
  
  ticketServiceClient = SocketIOClient((process.env.TICKET_SERVICE_URL || (process.env.SERVICE_DISCOVERY === 'dns' ? 'http://ticket-service:3002' : 'http://localhost:3002')), {
    auth: serviceSocketAuth(), // SERVICE_KEY: ticket-service refuses unauthenticated Socket.IO clients
    transports: ['polling', 'websocket'],
    timeout: 20000,
    forceNew: true,
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionAttempts: 5
  });

  ticketServiceClient.on('connect', () => {
    console.log('🔌 Connected to ticket service for event listening');
    console.log('📡 Socket ID:', ticketServiceClient.id);
    console.log('🔗 Transport:', ticketServiceClient.io.engine.transport.name);
  });

  ticketServiceClient.on('disconnect', (reason) => {
    console.log('🔌 Disconnected from ticket service:', reason);
  });

  ticketServiceClient.on('connect_error', (error) => {
    console.log('❌ Ticket service connection error:', error.message);
  });

  // Listen for ticket events
  ticketServiceClient.on('ticket_created', async (data) => {
    console.log('🎫 Received ticket_created event:', data.ticketId);
    await handleTicketCreatedEvent(data);
  });

  ticketServiceClient.on('ticket_updated', async (data) => {
    console.log('🎫 Received ticket_updated event:', data.ticketId);
    await handleTicketUpdatedEvent(data);
  });

  ticketServiceClient.on('ticket_assigned', async (data) => {
    console.log('👤 Received ticket_assigned event:', data.ticketId);
    await handleTicketAssignedEvent(data);
  });
}

// Connect to Workflow Service for workflow events
function connectToWorkflowService() {
  console.log('🔌 Connecting to Workflow Service for event listening...');
  
  workflowServiceClient = SocketIOClient((process.env.WORKFLOW_SERVICE_URL || (process.env.SERVICE_DISCOVERY === 'dns' ? 'http://workflow-service:3006' : 'http://localhost:3006')), {
    auth: serviceSocketAuth(), // SERVICE_KEY: workflow-service refuses unauthenticated Socket.IO clients
    transports: ['polling', 'websocket'],
    timeout: 20000,
    forceNew: true,
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionAttempts: 5
  });

  workflowServiceClient.on('connect', () => {
    console.log('🔌 Connected to workflow service for event listening');
    console.log('📡 Socket ID:', workflowServiceClient.id);
    console.log('🔗 Transport:', workflowServiceClient.io.engine.transport.name);
  });

  workflowServiceClient.on('disconnect', (reason) => {
    console.log('🔌 Disconnected from workflow service:', reason);
  });

  workflowServiceClient.on('connect_error', (error) => {
    console.log('❌ Workflow service connection error:', error.message);
  });

  // Listen for workflow events
  workflowServiceClient.on('workflow_executed', async (data) => {
    console.log('⚙️ Received workflow_executed event:', data.workflowId);
    await handleWorkflowExecutedEvent(data);
  });

  workflowServiceClient.on('workflow_failed', async (data) => {
    console.log('❌ Received workflow_failed event:', data.workflowId);
    await handleWorkflowFailedEvent(data);
  });
}

// Event Handlers
async function handleTicketCreatedEvent(data) {
  try {
    console.log('📬 Processing ticket_created notification:', data.ticketId);
    
    // Create notification for ticket creation
    const notificationData = {
      type: 'ticket_created',
      title: 'New Ticket Created',
      message: `Ticket ${data.ticketId} has been created: ${data.title}`,
      metadata: {
        ticketId: data.ticketId,
        priority: data.priority,
        category: data.category
      },
      tenant_id: data.tenantId,
      user_id: data.createdBy
    };

    // Send notification through existing notification system
    await addNotificationToQueue(notificationData);
    
  } catch (error) {
    console.error('❌ Error handling ticket_created event:', error);
  }
}

async function handleTicketUpdatedEvent(data) {
  try {
    console.log('📬 Processing ticket_updated notification:', data.ticketId);
    
    const notificationData = {
      type: 'ticket_updated',
      title: 'Ticket Updated',
      message: `Ticket ${data.ticketId} has been updated`,
      metadata: {
        ticketId: data.ticketId,
        changes: data.changes
      },
      tenant_id: data.tenantId,
      user_id: data.updatedBy
    };

    await addNotificationToQueue(notificationData);
    
  } catch (error) {
    console.error('❌ Error handling ticket_updated event:', error);
  }
}

async function handleTicketAssignedEvent(data) {
  try {
    console.log('📬 Processing ticket_assigned notification:', data.ticketId);
    
    const notificationData = {
      type: 'ticket_assigned',
      title: 'Ticket Assigned',
      message: `Ticket ${data.ticketId} has been assigned to you`,
      metadata: {
        ticketId: data.ticketId,
        assignedTo: data.assignedTo
      },
      tenant_id: data.tenantId,
      user_id: data.assignedTo
    };

    await addNotificationToQueue(notificationData);
    
  } catch (error) {
    console.error('❌ Error handling ticket_assigned event:', error);
  }
}

async function handleWorkflowExecutedEvent(data) {
  try {
    console.log('📬 Processing workflow_executed notification:', data.workflowId);
    
    const notificationData = {
      type: 'workflow_executed',
      title: 'Workflow Completed',
      message: `Workflow "${data.workflowName}" has been executed successfully`,
      metadata: {
        workflowId: data.workflowId,
        executionId: data.executionId,
        ticketId: data.ticketId
      },
      tenant_id: data.tenantId,
      user_id: data.triggeredBy
    };

    await addNotificationToQueue(notificationData);
    
  } catch (error) {
    console.error('❌ Error handling workflow_executed event:', error);
  }
}

async function handleWorkflowFailedEvent(data) {
  try {
    console.log('📬 Processing workflow_failed notification:', data.workflowId);
    
    const notificationData = {
      type: 'workflow_failed',
      title: 'Workflow Failed',
      message: `Workflow "${data.workflowName}" execution failed: ${data.error}`,
      metadata: {
        workflowId: data.workflowId,
        executionId: data.executionId,
        error: data.error
      },
      tenant_id: data.tenantId,
      user_id: data.triggeredBy
    };

    await addNotificationToQueue(notificationData);
    
  } catch (error) {
    console.error('❌ Error handling workflow_failed event:', error);
  }
}

// Notifications for ticket / workflow events are created by the emitting service itself through
// POST /api/notifications (shared/notificationHelper.js), which is the path that persists them. This socket
// listener used to push onto a Redis list (`redisClient`, which was never defined and which nothing consumed);
// persisting here as well would deliver every notification twice, so it only records that the event arrived.
async function addNotificationToQueue(notificationData) {
  console.log('ℹ️ Event received (delivered via POST /api/notifications):', notificationData.type);
}

// Environment configuration
const PORT = process.env.NOTIFICATION_SERVICE_PORT || process.env.PORT || 3009;
const NODE_ENV = process.env.NODE_ENV || 'development';

console.log('� Starting Notification Service...');

// Database connection using shared pool
const db = createDatabasePool();

// Test database connection
testConnection(db);

// Redis connection for caching and real-time features
const redis = new Redis({
    host: process.env.REDIS_HOST || 'localhost',
    port: process.env.REDIS_PORT || 6380,
    password: process.env.REDIS_PASSWORD || 'flowticket_redis_2024',
    db: 2, // Use different database for notifications
    retryDelayOnFailover: 100,
    maxRetriesPerRequest: 3,
});
let redisWarned = false;
redis.on('error', (err) => {
    if (redisWarned) return;
    redisWarned = true;
    console.warn(`⚠️ Redis unavailable (${err?.code || err?.message}) - notification caching disabled; retrying in background`);
});
redis.on('ready', () => { redisWarned = false; console.log('✅ Redis connected'); });

// Middleware
app.use(helmet({
    contentSecurityPolicy: NODE_ENV === 'production' ? undefined : false
}));

app.use(cors({
    origin: process.env.ALLOWED_ORIGINS?.split(',') || ['http://localhost:8081', 'http://localhost:3000'],
    credentials: true
}));

// Rate limiting
// Per signed-in user, not per IP: behind the gateway every user shares one address
const limiter = createServiceLimiter({ max: 3000 });

app.use(limiter);
app.use(express.json({ limit: '2mb' }));
app.use(dbInputErrorsMiddleware); // a database refusal of the caller's input becomes 400/409, not 500
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'notification-service');
app.use(metricsMiddleware);

// Request logging middleware
app.use((req, res, next) => {
    const start = Date.now();
    
    res.on('finish', () => {
        const duration = Date.now() - start;
        console.log(`${req.method} ${req.path} - ${res.statusCode} - ${duration}ms`);
    });
    
    next();
});

// Add database and redis to request context
app.use((req, res, next) => {
    req.db = db;
    req.redis = redis;
    req.wss = wss;
    next();
});

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): customers only reach their own
// notifications and preferences; templates, rules, analytics and channel settings are admin. Routes without an entry
// fall back to admin. 'public' entries authenticate themselves (service key / userOrService below).
app.use(servicePermissions.guardFor('notification-service', { authenticate: authenticateToken }));

// Health check endpoint
app.get('/health', async (req, res) => {
    try {
        // Check database connection
        await db.query('SELECT 1');
        
        // Check Redis connection
        await redis.ping();
        
        res.json({
            status: 'healthy',
            service: 'notification-service',
            timestamp: new Date().toISOString(),
            version: '1.0.0',
            checks: {
                database: 'connected',
                redis: 'connected',
                websocket: wss.clients.size
            }
        });
    } catch (error) {
        console.error('Health check failed:', error);
        res.status(503).json({
            status: 'unhealthy',
            service: 'notification-service',
            timestamp: new Date().toISOString(),
            error: error.message
        });
    }
});

// Service-to-service auth (shared SERVICE_KEY, X-Service-Key header). Services that cannot hold a user
// JWT (workflow-service, sla-service, reports-service) use it for the two endpoints below only.
function checkServiceKey(req) {
    const expected = process.env.SERVICE_KEY;
    if (!expected || expected.length < 32) return 'unconfigured';
    const provided = Buffer.from(String(req.header('x-service-key') || ''));
    const wanted = Buffer.from(expected);
    return provided.length === wanted.length && crypto.timingSafeEqual(provided, wanted) ? 'ok' : 'invalid';
}

/**
 * Run `userChain` (JWT based) unless the request carries X-Service-Key. A service principal is accepted
 * only when `serviceAllowed(req)` says so; it never gets a user identity.
 */
function userOrService(userChain, serviceAllowed) {
    return (req, res, next) => {
        if (!req.header('x-service-key')) {
            let i = 0;
            const step = (err) => {
                if (err || i >= userChain.length) return next(err);
                userChain[i++](req, res, step);
            };
            return step();
        }
        const verdict = checkServiceKey(req);
        if (verdict === 'unconfigured') {
            return res.status(503).json({ success: false, error: 'Service authentication is not configured' });
        }
        if (verdict !== 'ok') {
            return res.status(403).json({ success: false, error: 'Service authentication failed' });
        }
        req.user = { userId: null, id: null, role: 'service', user_role: 'service', isService: true };
        if (!serviceAllowed(req)) {
            req.user = undefined;
            return res.status(403).json({ success: false, error: 'Service credentials are not accepted for this endpoint' });
        }
        next();
    };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Ticket event fan-out (created / assigned / commented / status_changed) for ticket-service. Service key only: the
// recipients, e-mail copy and per-user preferences are decided here, from the database, never from the caller.
// Registered before the generic /api/notifications router so it is matched first.
app.post('/api/notifications/ticket-event', (req, res, next) => {
    const verdict = checkServiceKey(req);
    if (verdict === 'unconfigured') return res.status(503).json({ success: false, error: 'Service authentication is not configured' });
    if (verdict !== 'ok') return res.status(403).json({ success: false, error: 'Service authentication failed' });
    next();
}, async (req, res) => {
    try {
        const body = req.body || {};
        if (!UUID_RE.test(String(body.tenantId || '')) || !body.ticketId || !body.event) {
            return res.status(400).json({ success: false, error: 'tenantId, ticketId and event are required' });
        }
        const result = await ticketNotifications.dispatch(body);
        if (!result.success) return res.status(result.error === 'Ticket not found' ? 404 : 400).json(result);
        res.json({ success: true, data: { event: result.event, notified: result.recipients.length } });
    } catch (error) {
        console.error('Ticket notification failed:', error.message);
        res.status(500).json({ success: false, error: 'Failed to send ticket notifications' });
    }
});

// API Routes - all notification routes require authentication (user JWT, or SERVICE_KEY for creating notifications)
app.use('/api/notifications', userOrService(
    [authenticateToken, ensureTenantAccess],
    (req) => {
        if (req.method !== 'POST' || req.path !== '/' || !UUID_RE.test(String(req.body?.tenantId || ''))) return false;
        req.tenantId = req.body.tenantId;
        req.user.tenantId = req.body.tenantId;
        req.user.tenant_id = req.body.tenantId;
        return true;
    }
), notificationController);
// These controllers read tenantId (and createdBy) from the query/body. ensureTenantAccess has already verified the
// tenant against the token, so fill in whatever the client left out instead of answering "tenantId is required".
const fillTenantFromToken = (req, res, next) => {
  const tenantId = req.tenantId || req.user?.tenantId || req.user?.tenant_id;
  if (tenantId) {
    if (req.query && !req.query.tenantId) req.query.tenantId = tenantId;
    if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
      if (!req.body.tenantId) req.body.tenantId = tenantId;
      if (!req.body.createdBy && req.method === 'POST') req.body.createdBy = req.user?.userId || req.user?.user_id || req.user?.id;
      if (!req.body.updatedBy && req.method === 'PUT') req.body.updatedBy = req.user?.userId || req.user?.user_id || req.user?.id;
    }
  }
  next();
};
// Live preview of a template that is still being edited (nothing is stored): renders subject / body / html with the
// sample data from the editor. Declared before the router so it is not read as /api/templates/:id.
app.post('/api/templates/preview', authenticateToken, ensureTenantAccess, fillTenantFromToken, (req, res) => {
    const { subjectTemplate, bodyTemplate, htmlTemplate, testData } = req.body || {};
    if (typeof bodyTemplate !== 'string' || !bodyTemplate.trim()) {
        return res.status(400).json({ success: false, error: 'bodyTemplate is required' });
    }
    try {
        const data = testData && typeof testData === 'object' ? testData : {};
        const rendered = { body: templateEngine.render(bodyTemplate, data) };
        if (subjectTemplate) rendered.subject = templateEngine.render(subjectTemplate, data);
        if (htmlTemplate) rendered.html = templateEngine.render(htmlTemplate, data);
        res.json({ success: true, data: { rendered } });
    } catch (error) {
        res.status(400).json({ success: false, error: `Template rendering failed: ${error.message}` });
    }
});

// Send a saved email template, rendered with the sample data, to the admin's own address (or one they name).
app.post('/api/templates/:id/send-test', authenticateToken, ensureTenantAccess, fillTenantFromToken, async (req, res) => {
    try {
        const tenantId = req.tenantId || req.user?.tenantId || req.user?.tenant_id;
        const { testData, email } = req.body || {};
        const to = String(email || req.user?.email || '').trim();
        if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) {
            return res.status(400).json({ success: false, error: 'A valid recipient email address is required' });
        }
        const found = await db.query(
            'SELECT * FROM notification_templates WHERE id = $1 AND (tenant_id = $2 OR is_system_template = true) AND is_active = true',
            [req.params.id, tenantId]
        );
        const template = found.rows[0];
        if (!template) return res.status(404).json({ success: false, error: 'Template not found' });
        if (template.channel !== 'email') {
            return res.status(400).json({ success: false, error: 'Only email templates can be sent as a test' });
        }
        const data = testData && typeof testData === 'object' ? testData : {};
        let subject;
        let text;
        let html;
        try {
            subject = template.subject_template ? templateEngine.render(template.subject_template, data) : template.template_name;
            text = templateEngine.render(template.body_template, data);
            html = template.html_template ? templateEngine.render(template.html_template, data) : undefined;
        } catch (renderError) {
            return res.status(400).json({ success: false, error: `Template rendering failed: ${renderError.message}` });
        }
        const result = await emailNotificationService.emailService.sendEmail({ tenantId, to, subject: `[Test] ${subject}`.slice(0, 250), text, html });
        if (!result || result.success !== true) {
            const notConfigured = result?.code === 'EMAIL_NOT_CONFIGURED';
            return res.status(notConfigured ? 503 : 502).json({
                success: false,
                status: notConfigured ? 'not_configured' : 'error',
                error: result?.error || 'The test email could not be delivered'
            });
        }
        res.json({ success: true, message: `Test email sent to ${to}`, data: { provider: result.provider } });
    } catch (error) {
        console.error('Template test email failed:', error);
        res.status(500).json({ success: false, error: 'Failed to send the test email' });
    }
});

app.use('/api/templates', authenticateToken, ensureTenantAccess, fillTenantFromToken, templateController);
app.use('/api/rules', authenticateToken, ensureTenantAccess, fillTenantFromToken, ruleController);
app.use('/api/analytics', authenticateToken, ensureTenantAccess, fillTenantFromToken, analyticsController);

// Admin routes (protected)
app.use('/api/admin/notifications', authenticateToken, requireAdmin, ensureTenantAccess, adminController);

// User routes (authenticated)
app.use('/api/user/notifications', authenticateToken, ensureTenantAccess, userController);

// Initialize email notification service
const emailNotificationService = new EmailNotificationService();
const ticketNotifications = new TicketNotificationService({
    db,
    emailService: emailNotificationService.emailService,
    broadcast: (userId, payload, tenantId) => global.broadcastNotification?.(userId, payload, tenantId)
});

// Tenant admin: the organization's own SMTP / SendGrid settings (Settings > Email). Admin level in the role matrix.
app.use(createEmailSettingsRoutes({ emailService: emailNotificationService.emailService, pool: db, rateLimit, rateLimitUserKey }));

// Email notification test endpoints
app.get('/api/email/status', authenticateToken, async (req, res) => {
    try {
        const status = { ...emailNotificationService.getStatus(), ...(await emailNotificationService.emailService.getStatusFor(req.user?.tenantId)) };
        res.json({
            success: true,
            data: status,
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        console.error('Email status check failed:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

// Delivery-channel status for the settings UI: reports "not configured" honestly, never fake success.
app.get('/api/notification-channels/status', authenticateToken, async (req, res) => {
    // the tenant's own settings first, else the server-wide ones (source: tenant | server | none)
    const email = await emailNotificationService.emailService.getStatusFor(req.user?.tenantId).catch(() => emailNotificationService.emailService.getStatus());
    const sms = notificationProcessor.smsService;
    res.json({
        success: true,
        data: {
            email: { status: email.configured ? 'configured' : 'not_configured', provider: email.provider, source: email.source ?? (email.configured ? 'server' : 'none') },
            sms: { status: sms?.client ? 'configured' : 'not_configured', provider: sms?.client ? sms.provider : null },
            webhook: {
                status: 'configured',
                ssrf_protection: process.env.OUTBOUND_ALLOW_PRIVATE_HOSTS === 'true' ? 'disabled' : 'enabled',
                signing: process.env.WEBHOOK_SECRET ? 'enabled' : 'disabled'
            }
        }
    });
});

// Verify email provider credentials with a real call (SMTP handshake / SendGrid scopes); sends nothing.
app.post('/api/email/verify', authenticateToken, requireAdmin, async (req, res) => {
    const result = await emailNotificationService.emailService.verifyConfiguration(req.user?.tenantId);
    if (result.success) return res.json({ success: true, status: 'connected', provider: result.provider, source: result.source });
    const notConfigured = result.code === 'EMAIL_NOT_CONFIGURED';
    res.status(notConfigured ? 503 : 502).json({
        success: false,
        status: notConfigured ? 'not_configured' : 'error',
        error: result.error
    });
});

// Send a real test delivery to a webhook URL (Slack / Teams / Discord / generic). SSRF-guarded.
app.post('/api/webhooks/test', authenticateToken, requireAdmin, async (req, res) => {
    const { url } = req.body || {};
    if (!url || typeof url !== 'string') {
        return res.status(400).json({ success: false, error: 'url is required' });
    }
    const webhookService = notificationProcessor.webhookService;
    const result = await webhookService.sendNotificationWebhook({
        url,
        title: 'Flow Ticket Verse connection test',
        message: 'If you can read this, the webhook is working.',
        priority: 4,
        genericPayload: { test: true, message: 'Test webhook from Flow Ticket Verse', timestamp: new Date().toISOString() },
        notification_id: 'test-webhook'
    });
    if (result.success) {
        return res.json({ success: true, status: 'connected', format: webhookService.detectFormat(url), response_code: result.response_code });
    }
    res.status(result.blocked ? 400 : 502).json({
        success: false,
        status: 'error',
        error: result.error,
        response_code: result.response_code
    });
});

app.post('/api/email/test', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const { email } = req.body;
        const userEmail = email || req.user.email;
        
        if (!userEmail) {
            return res.status(400).json({
                success: false,
                error: 'Email address is required'
            });
        }
        
        const tenantData = {
            id: req.user?.tenantId,
            name: 'Flow Ticket Verse',
            domain: process.env.APP_URL || process.env.FRONTEND_URL || 'http://localhost:5173'
        };
        
        const result = await emailNotificationService.sendTestEmail(userEmail, tenantData);

        // Report the real outcome: a failed or unconfigured provider must not look like success.
        if (!result || result.success !== true) {
            const notConfigured = result?.code === 'EMAIL_NOT_CONFIGURED';
            return res.status(notConfigured ? 503 : 502).json({
                success: false,
                status: notConfigured ? 'not_configured' : 'error',
                error: result?.error || 'Test email could not be delivered',
                timestamp: new Date().toISOString()
            });
        }

        res.json({
            success: true,
            status: 'connected',
            data: { provider: result.provider, delivery_time_ms: result.delivery_time_ms },
            message: `Test email sent to ${userEmail}`,
            timestamp: new Date().toISOString()
        });
        
    } catch (error) {
        console.error('Test email failed:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

app.post('/api/email/notify/ticket-assigned', authenticateToken, async (req, res) => {
    try {
        const { ticketId, assigneeEmail } = req.body;
        
        if (!ticketId || !assigneeEmail) {
            return res.status(400).json({
                success: false,
                error: 'ticketId and assigneeEmail are required'
            });
        }
        if (typeof ticketId !== 'string' || ticketId.length > 50 || !checkValue(res, emailRule({ label: 'Assignee email' }), assigneeEmail, 'assigneeEmail').ok) {
            if (!res.headersSent) res.status(400).json({ success: false, error: 'ticketId must be a ticket id of up to 50 characters', field: 'ticketId' });
            return;
        }
        
        // Get ticket data (you might want to fetch from database)
        const ticketData = {
            id: ticketId,
            title: 'Sample Ticket Assignment',
            priority: 'high',
            status: 'open',
            category: 'Technical',
            description: 'This is a sample ticket assignment notification.',
            created_by_name: req.user.email || 'System Admin',
            created_by_email: req.user.email || 'admin@example.com',
            due_date: new Date(Date.now() + 24 * 60 * 60 * 1000),
            tags: ['sample', 'assignment']
        };
        
        const assigneeData = {
            name: 'Test Assignee',
            email: assigneeEmail
        };
        
        const tenantData = {
            id: req.user?.tenantId,
            name: 'Flow Ticket Verse',
            domain: process.env.APP_URL || process.env.FRONTEND_URL || 'http://localhost:5173'
        };
        
        const result = await emailNotificationService.sendTicketAssignedNotification(
            ticketData, 
            assigneeData, 
            tenantData
        );
        
        res.json({
            success: true,
            data: result,
            message: `Ticket assignment notification sent to ${assigneeEmail}`,
            timestamp: new Date().toISOString()
        });
        
    } catch (error) {
        console.error('Ticket assignment notification failed:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

// The generic e-mail template is filled from caller supplied text: escape it, and only link to http(s) addresses.
const escapeMailHtml = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const safeMailUrl = (value) => {
    if (typeof value !== 'string') return '';
    try { const u = new URL(value.trim()); return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : ''; } catch { return ''; }
};

// Generic email send endpoint for internal services
app.post('/api/email/send', userOrService([authenticateToken, requireAdmin], () => true), async (req, res) => {
    try {
        const { to, subject, template, data, html } = req.body;
        
        if (!to || !subject) {
            return res.status(400).json({
                success: false,
                error: 'to and subject are required'
            });
        }
        // `to` is one e-mail address and `subject` a single line (a line break in either would be header injection)
        const toCheck = checkValue(res, emailRule({ label: 'Recipient' }), to, 'to');
        if (!toCheck.ok) return;
        const subjectCheck = checkValue(res, text({ max: 300, label: 'Subject' }), subject, 'subject');
        if (!subjectCheck.ok) return;
        if (html !== undefined && html !== null && (typeof html !== 'string' || html.length > 500000)) {
            return res.status(400).json({ success: false, error: 'html must be text of up to 500000 characters', field: 'html' });
        }
        if (template === 'generic' && (typeof data !== 'object' || data === null || Array.isArray(data))) {
            return res.status(400).json({ success: false, error: 'data must be an object', field: 'data' });
        }
        
        let emailHtml = html;
        
        // If template is specified, use template engine
        if (template === 'generic' && data) {
            emailHtml = `
<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeMailHtml(data.title || subject)}</title>
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; margin: 0; padding: 0; background-color: #f5f5f5; }
        .container { max-width: 600px; margin: 0 auto; background: #fff; }
        .header { background: linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%); color: white; padding: 30px; text-align: center; }
        .header h1 { margin: 0; font-size: 24px; font-weight: 600; }
        .content { padding: 30px; }
        .message { font-size: 16px; color: #374151; margin-bottom: 20px; }
        .cta-button { display: inline-block; background: #3b82f6; color: white !important; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: 600; margin: 20px 0; }
        .cta-button:hover { background: #2563eb; }
        .footer { padding: 20px 30px; background: #f9fafb; border-top: 1px solid #e5e7eb; font-size: 12px; color: #6b7280; text-align: center; }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <h1>📊 FlowTicket</h1>
        </div>
        <div class="content">
            ${data.recipientName ? `<p>Hi ${escapeMailHtml(data.recipientName)},</p>` : ''}
            <div class="message">${escapeMailHtml(data.message || '').replace(/\r?\n/g, '<br>')}</div>
            ${safeMailUrl(data.ctaUrl) ? `<p style="text-align: center;"><a href="${escapeMailHtml(safeMailUrl(data.ctaUrl))}" class="cta-button">${escapeMailHtml(data.ctaText || 'View Details')}</a></p>` : ''}
        </div>
        <div class="footer">
            <p>${escapeMailHtml(data.footerText || 'This is an automated notification from FlowTicket.')}</p>
            <p>© ${new Date().getFullYear()} FlowTicket Enterprise</p>
        </div>
    </div>
</body>
</html>`;
        }
        
        if (!emailHtml) {
            return res.status(400).json({
                success: false,
                error: 'Either html content or template with data is required'
            });
        }
        
        // Service callers (workflow actions) name the tenant in X-Tenant-Id; a user's mail always belongs to the token's tenant.
        const mailTenantId = req.user?.isService
            ? (UUID_RE.test(String(req.header('x-tenant-id') || '')) ? req.header('x-tenant-id') : null)
            : (req.user?.tenantId || null);
        const result = await emailNotificationService.emailService.sendEmail({
            tenantId: mailTenantId,
            to,
            subject,
            html: emailHtml,
            notification_id: `generic-${Date.now()}`
        });
        
        if (!result || result.success === false) {
            console.error(`Generic email to ${to} not delivered: ${result?.error || 'unknown error'}`);
            return res.status(result?.code === 'EMAIL_NOT_CONFIGURED' ? 503 : 502).json({
                success: false,
                error: result?.error || 'Email delivery failed'
            });
        }

        console.log(`✅ Generic email sent to ${to}: ${subject}`);
        
        res.json({
            success: true,
            data: result,
            message: `Email sent to ${to}`,
            timestamp: new Date().toISOString()
        });
        
    } catch (error) {
        console.error('Generic email send failed:', error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

// WebSocket connection handling for real-time notifications.
// The first message MUST be {type:'authenticate', token:'<access token>'}; user and tenant come from the verified
// token (any userId / tenantId sent by the client is ignored). Unauthenticated sockets receive nothing and are
// closed after 10 seconds.
wss.on('connection', (ws, req) => {
    console.log('New WebSocket connection established');
    
    ws.isAlive = true;
    ws.userId = null;
    ws.tenantId = null;
    ws.authenticated = false;

    const authTimeout = setTimeout(() => {
        if (!ws.authenticated) {
            ws.send(JSON.stringify({ type: 'authentication_error', message: 'Authentication timeout' }));
            ws.close();
        }
    }, 10000);
    
    // Handle incoming messages
    ws.on('message', async (message) => {
        try {
            if (String(message).length > 16 * 1024) {
                return ws.close();
            }
            const data = JSON.parse(message);
            
            if (data.type === 'authenticate') {
                const principal = await authenticateHandshake(
                    { auth: { token: data.token }, headers: {} },
                    { jwt, jwtConfig, isRevoked: revocationCheck }
                );
                if (!principal || principal.type !== 'user') {
                    ws.send(JSON.stringify({ type: 'authentication_error', message: 'Authentication error' }));
                    return ws.close();
                }
                clearTimeout(authTimeout);
                ws.userId = principal.userId;
                ws.tenantId = principal.tenantId;
                ws.authenticated = true;
                
                // Send pending notifications for this user
                await sendPendingNotifications(ws, ws.userId, ws.tenantId);
                
                ws.send(JSON.stringify({
                    type: 'authenticated',
                    status: 'success',
                    message: 'WebSocket authenticated successfully'
                }));
            } else if (!ws.authenticated) {
                ws.send(JSON.stringify({ type: 'authentication_error', message: 'Authenticate first' }));
            } else if (data.type === 'mark_read') {
                // Only the caller's own notifications, inside the caller's tenant
                await markNotificationAsRead(data.notificationId, ws.userId, ws.tenantId);
            }
        } catch (error) {
            console.error('WebSocket message error:', error.message);
            ws.send(JSON.stringify({
                type: 'error',
                message: 'Invalid message format'
            }));
        }
    });
    
    // Handle connection close
    ws.on('close', () => {
        clearTimeout(authTimeout);
        console.log('WebSocket connection closed');
    });
    
    // Ping/pong for connection health
    ws.on('pong', () => {
        ws.isAlive = true;
    });
});

// WebSocket health check - ping clients every 30 seconds
setInterval(() => {
    wss.clients.forEach((ws) => {
        if (ws.isAlive === false) {
            return ws.terminate();
        }
        
        ws.isAlive = false;
        ws.ping();
    });
}, 30000);

// Socket.IO connection handling for frontend compatibility.
// Authentication already happened in the handshake (installSocketAuth above); user and tenant come from the
// verified token and the socket is in its tenant-scoped user room.
io.on('connection', (socket) => {
    if (socket.data.principal?.type !== 'user') {
        // Backend services may connect (SERVICE_KEY) but have no notifications of their own.
        return;
    }
    console.log('Socket.IO connection established:', socket.id);

    // Kept for older clients: they emit 'authenticate' after connecting. Any payload is ignored - identity is the
    // handshake's - and the pending notifications are sent.
    socket.on('authenticate', async () => {
        try {
            await sendPendingNotificationsSocketIO(socket, socket.userId, socket.tenantId);
            socket.emit('authenticated', {
                status: 'success',
                message: 'Socket.IO authenticated successfully',
                userId: socket.userId,
                tenantId: socket.tenantId
            });
        } catch (error) {
            console.error('Socket.IO authentication error:', error.message);
            socket.emit('authentication_error', { message: 'Authentication failed' });
        }
    });
    
    // Handle mark as read (own notifications, own tenant only)
    socket.on('mark_read', async (data) => {
        try {
            await markNotificationAsRead(data?.notificationId, socket.userId, socket.tenantId);
        } catch (error) {
            console.error('Mark read error:', error);
        }
    });
    
    socket.on('disconnect', () => {
        console.log('Socket.IO connection disconnected:', socket.id);
    });
});

// Helper function to send pending notifications
async function sendPendingNotifications(ws, userId, tenantId) {
    try {
        const query = `
            SELECT id, title, message, notification_type, priority, action_url, action_text, created_at
            FROM in_app_notifications 
            WHERE tenant_id = $1 AND user_id = $2 AND is_read = false AND is_dismissed = false
            ORDER BY created_at DESC 
            LIMIT 50
        `;
        
        const result = await db.query(query, [tenantId, userId]);
        
        if (result.rows.length > 0) {
            ws.send(JSON.stringify({
                type: 'pending_notifications',
                notifications: result.rows
            }));
        }
    } catch (error) {
        console.error('Error sending pending notifications:', error);
    }
}

// Helper function to send pending notifications via Socket.IO
async function sendPendingNotificationsSocketIO(socket, userId, tenantId) {
    try {
        const query = `
            SELECT id, title, message, notification_type, priority, action_url, action_text, created_at
            FROM in_app_notifications 
            WHERE tenant_id = $1 AND user_id = $2 AND is_read = false AND is_dismissed = false
            ORDER BY created_at DESC 
            LIMIT 50
        `;
        
        const result = await db.query(query, [tenantId, userId]);
        
        if (result.rows.length > 0) {
            socket.emit('pending_notifications', {
                notifications: result.rows
            });
        }
    } catch (error) {
        console.error('Error sending pending notifications via Socket.IO:', error);
    }
}

// Helper function to mark notification as read
async function markNotificationAsRead(notificationId, userId, tenantId) {
    try {
        if (!userId || !tenantId) return;
        const query = `
            UPDATE in_app_notifications 
            SET is_read = true, read_at = CURRENT_TIMESTAMP 
            WHERE id = $1 AND user_id = $2 AND tenant_id = $3
        `;
        
        await db.query(query, [notificationId, userId, tenantId]);
    } catch (error) {
        console.error('Error marking notification as read:', error);
    }
}

// Global function to broadcast notification to user. Pass tenantId so that a user who belongs to several tenants
// only receives it on the connection(s) of the tenant it was created for.
global.broadcastNotification = (userId, notification, tenantId = null) => {
    // Broadcast via WebSocket
    wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN && client.authenticated && client.userId === userId
            && (!tenantId || client.tenantId === tenantId)) {
            client.send(JSON.stringify({
                type: 'new_notification',
                notification: notification
            }));
        }
    });
    
    // Broadcast via Socket.IO
    io.sockets.sockets.forEach((socket) => {
        if (socket.userId === userId && (!tenantId || socket.tenantId === tenantId)) {
            socket.emit('new_notification', notification);
        }
    });
};

// Error handling middleware
uuidParams(app, 'id', 'userId', 'notificationId'); // a malformed id is a 404, not a database error
watchPool(db);
app.use(createErrorHandler({ service: 'notification' }));

// 404 handler
app.use('*', (req, res) => {
    res.status(404).json({
        success: false,
        error: 'Endpoint not found',
        path: req.originalUrl,
        method: req.method
    });
});

// =============================================================================
// NOTIFICATION EVENT HANDLERS
// =============================================================================

async function handleTicketCreatedNotification(data) {
    const { ticketId, ticket, tenantId } = data;
    
    console.log(`📬 Processing ticket_created notification for ${ticketId}`);
    
    // Create notification for relevant users
    const notification = {
        type: 'ticket_created',
        title: `New Ticket: ${ticket.title}`,
        message: `A new ${ticket.priority} priority ticket has been created: ${ticket.title}`,
        ticketId: ticketId,
        tenantId: tenantId,
        metadata: {
            ticket: ticket,
            priority: ticket.priority,
            category: ticket.category
        }
    };
    
    // Send to relevant users (assignees, managers, etc.)
    await broadcastNotificationToTenant(notification, tenantId);
    // Real-time delivery happens per user (role filtered) in sendNotificationToUser(); there is deliberately no
    // tenant-wide emit here.
    
    console.log(`✅ Ticket creation notification sent for ${ticketId}`);
}

async function handleTicketUpdatedNotification(data) {
    const { ticketId, ticket, changes, tenantId } = data;
    
    console.log(`📬 Processing ticket_updated notification for ${ticketId}`);
    
    const notification = {
        type: 'ticket_updated',
        title: `Ticket Updated: ${ticket.title}`,
        message: `Ticket ${ticketId} has been updated`,
        ticketId: ticketId,
        tenantId: tenantId,
        metadata: {
            ticket: ticket,
            changes: changes
        }
    };
    
    await broadcastNotificationToTenant(notification, tenantId);
    
    console.log(`✅ Ticket update notification sent for ${ticketId}`);
}

async function handleTicketAssignedNotification(data) {
    const { ticketId, ticket, assigneeId, tenantId } = data;
    
    console.log(`📬 Processing ticket_assigned notification for ${ticketId}`);
    
    const notification = {
        type: 'ticket_assigned',
        title: `Ticket Assigned: ${ticket.title}`,
        message: `You have been assigned to ticket ${ticketId}`,
        ticketId: ticketId,
        tenantId: tenantId,
        metadata: {
            ticket: ticket,
            assigneeId: assigneeId
        }
    };
    
    // Send specifically to the assigned user
    await sendNotificationToUser(notification, assigneeId, tenantId);
    
    // Also broadcast to managers/admins
    await broadcastNotificationToTenant(notification, tenantId, ['admin', 'manager']);
    
    console.log(`✅ Ticket assignment notification sent for ${ticketId}`);
}

async function handleWorkflowExecutedNotification(data) {
    const { workflowId, executionId, ticketId, tenantId, result } = data;
    
    console.log(`📬 Processing workflow_executed notification for ${workflowId}`);
    
    const notification = {
        type: 'workflow_executed',
        title: 'Workflow Completed',
        message: `Workflow has been executed successfully`,
        workflowId: workflowId,
        tenantId: tenantId,
        metadata: {
            executionId: executionId,
            ticketId: ticketId,
            result: result
        }
    };
    
    await broadcastNotificationToTenant(notification, tenantId, ['admin']);
    
    console.log(`✅ Workflow execution notification sent for ${workflowId}`);
}

async function handleWorkflowFailedNotification(data) {
    const { workflowId, executionId, error, tenantId } = data;
    
    console.log(`📬 Processing workflow_failed notification for ${workflowId}`);
    
    const notification = {
        type: 'workflow_failed',
        title: 'Workflow Failed',
        message: `Workflow execution failed: ${error}`,
        workflowId: workflowId,
        tenantId: tenantId,
        metadata: {
            executionId: executionId,
            error: error
        }
    };
    
    // Send to admins only
    await broadcastNotificationToTenant(notification, tenantId, ['admin']);
    
    console.log(`✅ Workflow failure notification sent for ${workflowId}`);
}

// Helper function to broadcast notifications to tenant users
async function broadcastNotificationToTenant(notification, tenantId, roles = null) {
    try {
        // Get tenant users (optionally filtered by roles)
        let query = `
            SELECT DISTINCT u.id, u.email, u.name, tm.role
            FROM users u
            JOIN tenant_memberships tm ON u.id = tm.user_id
            WHERE tm.tenant_id = $1 AND tm.is_active = true
        `;
        
        const params = [tenantId];
        
        if (roles && roles.length > 0) {
            query += ` AND tm.role = ANY($2)`;
            params.push(roles);
        }
        
        const result = await db.query(query, params);
        
        // Create notification records for each user
        for (const user of result.rows) {
            await sendNotificationToUser(notification, user.id, tenantId);
        }
        
    } catch (error) {
        console.error('❌ Error broadcasting notification to tenant:', error.message);
    }
}

// Helper function to send notification to specific user
async function sendNotificationToUser(notification, userId, tenantId) {
    try {
        // Insert notification into database
        await db.query(`
            INSERT INTO in_app_notifications (
                id, user_id, tenant_id, type, title, message, 
                metadata, is_read, created_at
            ) VALUES (
                gen_random_uuid(), $1, $2, $3, $4, $5, $6, false, NOW()
            )
        `, [
            userId, 
            tenantId, 
            notification.type, 
            notification.title, 
            notification.message,
            JSON.stringify(notification.metadata || {})
        ]);
        
        // Send real-time notification via Socket.IO
        io.to(userRoom(tenantId, userId)).emit('notification', {
            ...notification,
            userId: userId
        });
        
    } catch (error) {
        console.error('❌ Error sending notification to user:', error.message);
    }
}

// Start background workers
async function startBackgroundWorkers() {
    console.log('🔄 Starting notification background workers...');
    
    // Start notification processor
    notificationProcessor.start(db, redis);
    
    // Start escalation engine (if available)
    // escalationEngine.start(db, redis);
    
    console.log('✅ Background workers started successfully');
}

// Graceful shutdown handling
process.on('SIGTERM', async () => {
    console.log('🛑 SIGTERM received, shutting down gracefully...');
    
    // Stop accepting new connections
    server.close(() => {
        console.log('✅ HTTP server closed');
    });
    
    // Close WebSocket connections
    wss.clients.forEach((client) => {
        client.close();
    });
    
    // Stop background workers
    notificationProcessor.stop();
    // Stop background workers
    notificationProcessor.stop();
    // deliveryWorker.stop();
    // escalationEngine.stop();
    
    // Close database connections
    await db.end();
    redis.disconnect();
    
    console.log('✅ Graceful shutdown complete');
    process.exit(0);
});

// Start server
server.listen(PORT, async () => {
    console.log(`🚀 Notification Service running on port ${PORT}`);
    console.log(`📊 Environment: ${NODE_ENV}`);
    console.log(`🔗 WebSocket endpoint: ws://localhost:${PORT}`);
    console.log(`🔌 Socket.IO endpoint: http://localhost:${PORT}`);
    
    // Start background workers
    await startBackgroundWorkers();
    
    // Connect to other services for event listening
    connectToTicketService();
    connectToWorkflowService();
    
    // Log startup success
    console.log('✅ Notification Service startup complete');
});

export { app, server, wss };
