/**
 * Workflow Execution Engine (service wiring).
 *
 * The graph runner lives in workflowRunner.js, the action implementations in workflowActions.js /
 * workflowActionsAdvanced.js, execution lifecycle (pause / resume / cancel / dry run) in
 * workflowExecutionService.js and the durable poller in workflowScheduler.js. All of them are dependency
 * injected and unit tested; this file only connects them to the real database, notification-service,
 * integration-engine, the SSRF-guarded HTTP client and the Socket.IO server.
 */

import { pool, io } from './enterprise-security.js';
import { createActionRunner } from './workflowActions.js';
import { createNodeExecutors } from './workflowRunner.js';
import { createExecutionService } from './workflowExecutionService.js';
import { createScheduler } from './workflowScheduler.js';
import { createApprovals } from './workflowApprovals.js';
import { createTenantSettings } from './workflowTenantSettings.js';
import { guardedRequest, assertSafeUrl } from './guardedHttp.js';
import { servicesGateway } from './workflowServices.js';
import { pushClient } from './workflowPush.js';
import { notificationHelper } from '../shared/notificationHelper.js';
import { emitToTenant } from '../../shared/socket-auth.js';
import { checkUsageLimit } from '../../shared/feature-gating.js';
import { createRequire } from 'node:module';

// workflow_executions_total{status}: shared/business-metrics.cjs
const { businessMetrics, init: initMetrics } = createRequire(import.meta.url)('../../shared/business-metrics.cjs');
initMetrics.workflow();
const EXECUTION_EVENT_STATUS = {
  workflow_execution_completed: 'completed',
  workflow_execution_failed: 'failed',
  workflow_execution_waiting: 'waiting',
  workflow_execution_cancelled: 'cancelled'
};

const MAX_INLINE_DELAY_MS = Math.max(0, Number(process.env.WORKFLOW_MAX_INLINE_DELAY_MS) || 60_000);
const INTEGRATION_ENGINE_URL = process.env.INTEGRATION_ENGINE_URL ||
  (process.env.SERVICE_DISCOVERY === 'dns' ? 'http://integration-engine:3018' : 'http://localhost:3018');

/** Best-effort: keep Kanban cards in sync after a workflow changes a ticket (same as ticket-service does). */
async function afterTicketChange({ tenantId, ticketId, before, ticket }) {
  try {
    const { ticketBoardSync } = await import('../../shared/ticket-board-sync.js');
    if (before.status !== ticket.status) await ticketBoardSync.onTicketStatusChanged(ticketId, ticket.status, tenantId);
    await ticketBoardSync.onTicketUpdated(ticket, tenantId);
  } catch (error) {
    console.warn(`[workflow] board sync after workflow update failed for ticket ${ticketId}: ${error.message}`);
  }
}

/** Best-effort: create the Kanban card for a ticket a workflow created. */
async function afterTicketCreate({ tenantId, ticket, actorUserId }) {
  const { ticketBoardSync } = await import('../../shared/ticket-board-sync.js');
  await ticketBoardSync.onTicketCreated(ticket, tenantId, actorUserId);
  await ticketBoardSync.syncTicketToFilteredBoards(ticket, tenantId, actorUserId);
}

/** SMS goes through integration-engine's Twilio provider (shared SERVICE_KEY, tenant in X-Tenant-Id). */
const integrations = {
  async sendSms({ tenantId, to, message }) {
    const key = process.env.SERVICE_KEY;
    if (!key) throw new Error('SERVICE_KEY is not configured, so the workflow service cannot call integration-engine');
    const response = await fetch(`${INTEGRATION_ENGINE_URL}/api/v2/integrations/twilio/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Service-Key': key, 'X-Tenant-Id': String(tenantId) },
      body: JSON.stringify({ operation: 'sendSMS', data: { to, message } }),
      signal: AbortSignal.timeout(15_000)
    });
    let body = null;
    try { body = await response.json(); } catch { /* non-JSON error page */ }
    if (response.status === 404) throw new Error('Twilio SMS is not configured for this workspace (Settings > Integrations)');
    if (response.status === 503) throw new Error(body?.error || 'Integrations are disabled on the server');
    if (!response.ok || body?.success === false) throw new Error(body?.error || `SMS service responded HTTP ${response.status}`);
    return body;
  }
};

export const tenantSettings = createTenantSettings({ db: pool });

export const actionRunner = createActionRunner({
  db: pool,
  tenantSettings,
  services: servicesGateway,
  push: pushClient,
  http: guardedRequest,
  assertSafeUrl,
  notifier: {
    sendNotification: (tenantId, userId, payload) => notificationHelper.sendNotificationStrict(tenantId, userId, payload),
    sendEmail: (args) => notificationHelper.sendEmailStrict(args)
  },
  maxInlineDelayMs: MAX_INLINE_DELAY_MS,
  durable: true,
  afterTicketChange,
  afterTicketCreate,
  checkTicketQuota: (tenantId) => checkUsageLimit(tenantId, 'tickets'),
  integrations
});

const nodeExecutors = createNodeExecutors({ actionRunner, http: guardedRequest, assertSafeUrl, db: pool, durable: true });

export const executionService = createExecutionService({
  db: pool,
  nodeExecutors,
  actionRunner,
  emit: (tenantId, event, payload) => {
    if (EXECUTION_EVENT_STATUS[event]) businessMetrics.recordWorkflowExecution(EXECUTION_EVENT_STATUS[event]);
    try { emitToTenant(io, tenantId, event, payload); } catch (e) { console.warn(`[workflow] could not emit ${event}: ${e.message}`); }
  }
});

export const approvals = createApprovals({ db: pool });

export const workflowScheduler = createScheduler({
  db: pool,
  service: executionService,
  pollIntervalMs: Math.max(1000, Number(process.env.WORKFLOW_SCHEDULER_POLL_MS) || 15_000),
  // Executions failed as "interrupted" by the housekeeping sweep never go through emit(), count them here.
  onStaleFailed: (count) => { for (let i = 0; i < count; i += 1) businessMetrics.recordWorkflowExecution('failed'); }
});

export class WorkflowExecutionEngine {
  /** Start an execution. Resolves {success, executionId, status: 'completed' | 'waiting', result}; throws when a node fails. */
  static executeWorkflow(workflowId, context = {}, tenantId) {
    return executionService.executeWorkflow(workflowId, context, tenantId);
  }
}

export default WorkflowExecutionEngine;
