/**
 * Flow Ticket Verse - PM2 Ecosystem Configuration
 * ================================================
 * 
 * ARCHITECTURE: 30 Microservices + API Gateway
 * 
 * SERVICE PORTS:
 * - API Gateway:        3080 (Central routing, rate limiting)
 * - Auth Service:       3001 (JWT, refresh tokens)
 * - Ticket Service:     3002 (Ticket CRUD)
 * - Analytics Service:  3003 (Dashboard metrics, Analytics Pro)
 * - User Service:       3004 (User management, RBAC)
 * - Tenant Service:     3005 (Multi-tenancy)
 * - Workflow Service:   3006 (Automation engine)
 * - Reports Service:    3007 (Report generation)
 * - KB Service:         3008 (Knowledge base)
 * - Notification Svc:   3009 (Email, Slack, SMS)
 * - Files Service:      3010 (File uploads)
 * - Config Service:     3011 (System configuration)
 * - CMDB Service:       3012 (Configuration items)
 * - Cloud Monitoring:   3013 (Infrastructure)
 * - API Security:       3014 (OAuth, rate limiting)
 * - Docs Engine:        3015 (API documentation)
 * - SLA Service:        3016 (SLA policies)
 * - AI Assistant:       3017 (Chatbot)
 * - Integration Engine: 3018 (Webhooks)
 * - Search Service:     3019 (MeiliSearch)
 * - Board Service:      3020 (Kanban boards)
 * - WebSocket Service:  3021 (Real-time events)
 * - SSO Service:        3030 (Single Sign-On)
 * - AI Enhanced:        3031 (Smart routing)
 * - Adv Analytics:      3032 (ML insights)
 * - Security Hardening: 3033 (Security scans)
 * - Perf Optimization:  3034 (Performance)
 * - IOC:                3040 (Ops Center)
 * - Zero-Trust Gateway: 3041 (Security)
 * - Agent Assignment:   3042 (Zone assignments)
 * 
 * USAGE (optional - `npm run dev:all` is the zero-install way to run everything):
 *   npm i -g pm2 && pm2 start ecosystem.config.cjs      # or: npm run pm2:start
 *   Ports, entry files and memory limits live in shared/service-registry.cjs;
 *   secrets/connection settings are read from backend-ex/.env.
 *
 * SCALING OPTIONS:
 * - Development: instances: 1, exec_mode: 'fork'
 * - Production:  instances: 'max' or 4, exec_mode: 'cluster'
 * 
 * CONCURRENCY HANDLING:
 * - Each service has max_memory_restart to prevent memory leaks
 * - PostgreSQL connection pool: 20 connections per instance
 * - Redis used for session caching and rate limiting
 * - See docs/guides/CONCURRENCY_SCALING_GUIDE.md for details
 * 
 * DEADLOCK PREVENTION:
 * - Database transactions with lock timeouts
 * - Consistent lock ordering in multi-table operations
 * - Redis distributed locks for cross-service coordination
 * 
 * TO SCALE FOR 10K+ REQUESTS:
 * 1. Change exec_mode to 'cluster' for critical services
 * 2. Set instances to 'max' or specific number (e.g., 4)
 * 3. Increase PostgreSQL max_connections
 * 4. Add NGINX load balancer in front
 * 
 * @example Scale ticket-service: pm2 scale ticket-service 4
 * @example Restart all: pm2 restart all
 * @example View logs: pm2 logs ticket-service --lines 100
 */

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { SERVICES, servicePort } = require('./shared/service-registry.cjs');

// Everything (ports, entry files, memory limits) comes from shared/service-registry.cjs.
// Secrets and connection settings come from backend-ex/.env - never hard-code them here.
const ROOT = __dirname;
const envFile = path.join(ROOT, '.env');
// FLOWTICKET_IGNORE_ENV_FILE=1 (used by scripts/check-config.js) verifies the built-in defaults only.
const fileEnv = fs.existsSync(envFile) && !process.env.FLOWTICKET_IGNORE_ENV_FILE ? dotenv.parse(fs.readFileSync(envFile)) : {};
const baseEnv = { ...fileEnv, ...process.env };

// Only forward variables the services actually read (PM2 snapshots env at start).
const FORWARDED_PREFIXES = [
  'DB_', 'DATABASE_URL', 'REDIS_', 'JWT_', 'SESSION_', 'CORS_', 'ALLOWED_', 'FRONTEND_', 'SERVICE_',
  'SMTP_', 'EMAIL_', 'SENDGRID_', 'AWS_', 'TWILIO_', 'SLACK_', 'TEAMS_', 'DISCORD_', 'SMS_',
  'OPENAI_', 'ANTHROPIC_', 'AI_', 'MEILI_', 'GOOGLE_', 'OAUTH_', 'ENCRYPTION_', 'INTEGRATION_',
  'APM_', 'ELASTIC_APM_', 'OTEL_', 'SENTRY_', 'LOG_', 'RATE_LIMIT', 'UPLOAD_', 'MAX_FILE', 'ALLOWED_FILE',
  'FILES_', 'DOCS_', 'ENABLE_', 'BCRYPT_', 'GATEWAY_', 'API_',
];
const forwarded = {};
for (const [k, v] of Object.entries(baseEnv)) {
  if (FORWARDED_PREFIXES.some((p) => k.startsWith(p))) forwarded[k] = v;
}

const apps = SERVICES.map((svc) => {
  const port = servicePort(svc.key, baseEnv);
  const env = { ...forwarded, SERVICE_NAME: svc.name, PORT: port };
  for (const name of svc.portEnv) env[name] = port;
  const nodeArgs = svc.heapMb ? `--max-old-space-size=${svc.heapMb}` : '';
  const app = {
    name: svc.name,
    script: `./${svc.entry}`,
    cwd: ROOT,
    instances: 1,                    // 'max' / N for production (stateless services only)
    exec_mode: 'fork',               // 'cluster' for production
    node_args: nodeArgs,
    env: { ...env, NODE_ENV: baseEnv.NODE_ENV || 'development' },
    env_production: { ...env, NODE_ENV: 'production', LOG_LEVEL: baseEnv.LOG_LEVEL || 'warn' },
    log_file: `./logs/${svc.name}.log`,
    error_file: `./logs/${svc.name}-error.log`,
    out_file: `./logs/${svc.name}-out.log`,
    pid_file: `./logs/${svc.name}.pid`,
    time: true,
    watch: false,
    max_memory_restart: `${svc.memoryMb}M`,
  };
  if (svc.key === 'gateway') {
    // Graceful shutdown settings
    Object.assign(app, { kill_timeout: 5000, wait_ready: false, listen_timeout: 10000 });
  }
  return app;
});

module.exports = { apps };
