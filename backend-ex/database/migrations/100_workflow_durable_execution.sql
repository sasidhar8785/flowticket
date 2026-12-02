-- Durable workflow execution: paused executions, scheduled triggers, approvals, round-robin cursors,
-- plus the ticket column the new workflow actions need (team).
-- Everything is tenant scoped and idempotent.

-- ---------------------------------------------------------------------
-- Tickets: owning team (sub-tasks use the existing ticket_links 'parent' rows)
-- ---------------------------------------------------------------------
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS team_id UUID REFERENCES teams(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tickets_team ON tickets(team_id) WHERE team_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_team ON users(team_id) WHERE team_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- Executions: allow the waiting / cancelled states to be found quickly
-- ---------------------------------------------------------------------
ALTER TABLE workflow_executions ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ DEFAULT NOW();
CREATE INDEX IF NOT EXISTS idx_workflow_executions_status ON workflow_executions(status);
CREATE INDEX IF NOT EXISTS idx_workflow_executions_tenant ON workflow_executions(tenant_id, executed_at DESC);

-- ---------------------------------------------------------------------
-- Paused executions (delay / wait above the inline cap, schedule_task, time based conditions, approvals).
-- The poller in workflow-service claims due rows with SELECT ... FOR UPDATE SKIP LOCKED and resumes them,
-- so a restart never loses a pause. A 'claimed' row whose claimer died is re-claimed after a timeout.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS workflow_waits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    execution_id UUID NOT NULL REFERENCES workflow_executions(id) ON DELETE CASCADE,
    workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    node_id VARCHAR(100) NOT NULL,
    wait_type VARCHAR(30) NOT NULL,
    resume_at TIMESTAMPTZ,
    status VARCHAR(20) NOT NULL DEFAULT 'waiting',
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    attempts INTEGER NOT NULL DEFAULT 0,
    claimed_at TIMESTAMPTZ,
    claimed_by VARCHAR(100),
    last_error TEXT,
    resumed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_workflow_waits_open_node
    ON workflow_waits(execution_id, node_id) WHERE status IN ('waiting', 'claimed');
CREATE INDEX IF NOT EXISTS idx_workflow_waits_due ON workflow_waits(resume_at) WHERE status IN ('waiting', 'claimed');
CREATE INDEX IF NOT EXISTS idx_workflow_waits_execution ON workflow_waits(execution_id);
CREATE INDEX IF NOT EXISTS idx_workflow_waits_tenant ON workflow_waits(tenant_id, status);

-- ---------------------------------------------------------------------
-- Scheduled triggers (workflows whose trigger node is "schedule"): "every N minutes", "daily at HH:MM",
-- or a 5 field cron expression. next_run_at is advanced in the same transaction that claims the row.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS workflow_schedules (
    workflow_id UUID PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    spec JSONB NOT NULL,
    spec_hash VARCHAR(64) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active',
    next_run_at TIMESTAMPTZ,
    last_run_at TIMESTAMPTZ,
    last_status VARCHAR(20),
    last_error TEXT,
    run_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_workflow_schedules_due ON workflow_schedules(next_run_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_workflow_schedules_tenant ON workflow_schedules(tenant_id);

-- ---------------------------------------------------------------------
-- Approvals requested by the approval_request action. The execution stays paused until a decision
-- (or the timeout) moves the matching workflow_waits row to "due".
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS workflow_approvals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    execution_id UUID NOT NULL REFERENCES workflow_executions(id) ON DELETE CASCADE,
    workflow_id UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    node_id VARCHAR(100) NOT NULL,
    ticket_id VARCHAR(50) REFERENCES tickets(id) ON DELETE SET NULL,
    title VARCHAR(255) NOT NULL,
    message TEXT,
    approver_ids UUID[] NOT NULL DEFAULT '{}',
    approver_role VARCHAR(30),
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    decision_comment TEXT,
    decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
    decided_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    on_timeout VARCHAR(10) NOT NULL DEFAULT 'reject',
    on_reject VARCHAR(10) NOT NULL DEFAULT 'stop',
    requested_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_workflow_approvals_open_node
    ON workflow_approvals(execution_id, node_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_workflow_approvals_tenant_status ON workflow_approvals(tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_approvals_execution ON workflow_approvals(execution_id);
CREATE INDEX IF NOT EXISTS idx_workflow_approvals_ticket ON workflow_approvals(ticket_id) WHERE ticket_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- Round-robin assignment cursor (per tenant and scope, e.g. "tenant" or "team:<uuid>")
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS workflow_assignment_cursors (
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    scope VARCHAR(100) NOT NULL,
    last_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (tenant_id, scope)
);
