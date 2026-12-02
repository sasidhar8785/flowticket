// Workflow Service - Replace Supabase calls
import { apiClient } from '@/lib/api-client';
import { toast } from '@/hooks/use-toast';

const isDuplicateNameError = (e: unknown) => e instanceof Error && /already exists/i.test(e.message);

/** "Name" -> "Name (2)" -> "Name (3)"; strips an existing numeric suffix first. */
export const suffixedName = (name: string, attempt: number) => `${name.trim().replace(/\s+\(\d+\)$/, '').slice(0, 90)} (${attempt})`;

/**
 * Run a create call; when the name is taken, retry as "Name (2)", "Name (3)"... and tell the person which name was used.
 */
async function withFreeName<T extends { name?: string }>(name: string, create: (n: string) => Promise<T>): Promise<T> {
  try {
    return await create(name);
  } catch (error) {
    if (!isDuplicateNameError(error)) throw error;
  }
  for (let attempt = 2; attempt <= 25; attempt++) {
    const candidate = suffixedName(name, attempt);
    try {
      const created = await create(candidate);
      toast({ title: `Saved as "${candidate}"`, description: `A workflow named "${name}" already exists, so a number was added. You can rename it any time.` });
      return created;
    } catch (error) {
      if (!isDuplicateNameError(error)) throw error;
    }
  }
  throw new Error(`A workflow named "${name}" already exists. Choose a different name.`);
}

export interface Workflow {
  id?: string;
  name: string;
  description?: string;
  trigger_type: 'manual' | 'automatic' | 'scheduled';
  trigger_conditions?: any;
  actions: any[];
  is_active: boolean;
  tenant_id?: string;
  created_at?: string;
  updated_at?: string;
}

/** Payload accepted by POST /api/workflows (workflow-service): a node/edge graph under `definition`. */
export interface WorkflowDefinitionPayload {
  name: string;
  description?: string;
  definition: Record<string, any>;
  status?: string;
  tags?: string[];
}

export interface WorkflowExecution {
  id?: string;
  workflow_id: string;
  trigger_data?: any;
  /** 'waiting' = paused on a long delay / schedule / time condition / approval */
  status: 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
  started_at?: string;
  completed_at?: string;
  error_message?: string;
  execution_log?: any[];
}

export type ExecutionStatus = 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';

/** One row of GET /api/executions */
export interface ExecutionSummary {
  id: string;
  workflowId: string;
  workflowName: string;
  ticketId: string | null;
  status: ExecutionStatus;
  startedAt: string;
  completedAt: string | null;
  duration: number | null;
  /** When the earliest pending wait of a 'waiting' execution is due */
  resumeAt: string | null;
  pendingApprovals: number;
  errorMessage: string | null;
  triggeredBy: string;
  canCancel: boolean;
}

export interface ExecutionStep {
  id: string;
  nodeId: string;
  stepType: string;
  stepName: string;
  status: 'completed' | 'failed' | 'skipped' | 'waiting';
  startedAt: string;
  duration: number;
  output: Record<string, any>;
  message: string | null;
  errorMessage: string | null;
}

export interface ExecutionWait {
  id: string;
  nodeId: string;
  nodeName: string;
  type: 'delay' | 'schedule_task' | 'time_condition' | 'approval';
  resumeAt: string | null;
  status: 'waiting' | 'claimed' | 'resumed' | 'cancelled' | 'failed';
  attempts: number;
  lastError: string | null;
  message: string | null;
}

export interface WorkflowApproval {
  id: string;
  executionId: string;
  workflowId: string;
  workflowName: string | null;
  nodeId: string;
  ticketId: string | null;
  ticketTitle: string | null;
  title: string;
  message: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';
  decisionComment: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  canDecide: boolean;
}

export interface ExecutionDetail extends ExecutionSummary {
  executionSteps: ExecutionStep[];
  waits: ExecutionWait[];
  approvals: WorkflowApproval[];
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  tags: string[];
  /** Shipped with the platform (as opposed to a shared template stored by an administrator) */
  isStarter: boolean;
  definition: {
    triggerType?: string;
    nodes?: Array<{ id: string; type?: string; data?: { label?: string; config?: Record<string, any> } }>;
    edges?: Array<Record<string, any>>;
  } | null;
}

export interface CustomFieldUsage {
  id: string;
  field_name: string;
  field_type: string;
  category: string | null;
  workflow_count: number;
  workflows: Array<{ id: string; name: string; status: string }>;
}

export interface CustomFieldUsageReport {
  custom_fields_usage: CustomFieldUsage[];
  execution_statistics: { total_executions: string | number; successful_executions: string | number; custom_field_executions: string | number };
  report_period: string;
}

export interface FieldRemovalAnalysis {
  field_name: string;
  affected_workflows: number;
  total_conditions: number;
  historical_executions: number;
  tickets_with_data: number;
  workflows: Array<{ id: string; name: string; status: string; is_active: boolean; conditions_using_field: number; execution_count: number }>;
  compatible_fields: Array<{ name: string; type: string; label: string }>;
}

export interface WorkflowSchedule {
  workflowId: string;
  workflowName: string;
  schedule: Record<string, any>;
  status: 'active' | 'invalid' | 'paused';
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
  runCount: number;
}

export interface TestRunStep {
  nodeId: string;
  nodeType: string;
  label: string;
  /** would_run = the step is reached and reports what it would do; skipped = its branch was not taken */
  status: 'would_run' | 'skipped' | 'failed';
  message?: string;
  data?: Record<string, any> | null;
  durationMs?: number | null;
}

export interface TestRunResult {
  success: boolean;
  status: 'completed' | 'failed' | 'invalid';
  ticketSource: 'ticket' | 'sample' | 'none';
  steps: TestRunStep[];
  issues: Array<{ nodeId: string | null; level: 'error' | 'warning'; message: string }>;
  error: string | null;
  failedNodeId: string | null;
  failedNodeLabel: string | null;
  ticketChanges: Record<string, { from: any; to: any }>;
  durationMs: number;
}

export interface TestRunOptions {
  /** Test a real ticket of this workspace (nothing is changed) ... */
  ticketId?: string;
  /** ... or a made-up one */
  sampleTicket?: Record<string, any>;
  /** What a "request approval" step is assumed to have decided */
  approvalDecision?: 'approved' | 'rejected';
  /** The request body a webhook / API call trigger would deliver (read as {{payload.x}}) */
  samplePayload?: Record<string, any>;
}

// The workflow-service stores `status` ('draft' | 'active' | 'inactive' | 'archived'); the UI works with a
// boolean `is_active`. Translate in one place.
const normalizeWorkflow = (w: any): Workflow => (w ? { ...w, is_active: w.is_active ?? w.status === 'active' } : w);
const toWorkflowPayload = (updates: any) => {
  if (!updates || updates.is_active === undefined) return updates;
  const { is_active, ...rest } = updates;
  return { ...rest, status: is_active ? 'active' : 'inactive' };
};

class WorkflowServiceClass {
  /**
   * Get all workflows
   */
  async getWorkflows(): Promise<Workflow[]> {
    try {
      
      const response = await apiClient.request('/api/workflows');
      
      
      // The api-client already extracts data.data, so response should be the array directly
      if (Array.isArray(response)) {
        return response.map(normalizeWorkflow);
      } else if (response && response.data && Array.isArray(response.data)) {
        return response.data.map(normalizeWorkflow);
      } else {
        return [];
      }
    } catch (error) {
      console.error('❌ WorkflowService.getWorkflows error:', error);
      console.error('❌ Error details:', {
        message: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : undefined,
        response: (error as any)?.response?.data
      });
      throw error instanceof Error ? error : new Error('Failed to fetch workflows');
    }
  }

  /**
   * Get workflow by ID
   */
  async getWorkflow(id: string): Promise<Workflow | null> {
    try {
      
      const response = await apiClient.request(`/api/workflows/${id}`);
      
      return normalizeWorkflow(response?.data || response || null);
    } catch (error) {
      console.error('❌ WorkflowService.getWorkflow error:', error);
      console.error('❌ Error details:', {
        workflowId: id,
        errorMessage: error instanceof Error ? error.message : 'Unknown error',
        errorStack: error instanceof Error ? error.stack : 'No stack trace'
      });
      
      // Check if it's a 400 error
      if (error && typeof error === 'object' && 'status' in error) {
        const statusError = error as any;
        if (statusError.status === 400) {
          throw new Error(`Invalid request for workflow ID "${id}". The workflow ID might not exist or be in an invalid format.`);
        } else if (statusError.status === 404) {
          throw new Error(`Workflow with ID "${id}" not found.`);
        }
      }
      
      throw new Error(`Failed to fetch workflow "${id}": ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Create a new workflow
   */
  async createWorkflow(workflow: Omit<Workflow, 'id' | 'created_at' | 'updated_at'> | WorkflowDefinitionPayload): Promise<Workflow> {
    try {
      
      const response = await withFreeName(String((workflow as any).name || ''), (name) => apiClient.request('/api/workflows', {
        method: 'POST',
        body: JSON.stringify({ ...workflow, name })
      }) as Promise<any>);
      
      // request() already unwrapped {success, data}: the response is the workflow itself
      return normalizeWorkflow(response);
    } catch (error) {
      console.error('❌ WorkflowService.createWorkflow error:', error);
      console.error('❌ Error details:', {
        message: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : undefined
      });
      throw error instanceof Error ? error : new Error('Failed to create workflow');
    }
  }

  /**
   * Update a workflow
   */
  async updateWorkflow(id: string, updates: Partial<Workflow>): Promise<Workflow> {
    try {
      
      const response = await apiClient.request(`/api/workflows/${id}`, {
        method: 'PUT',
        body: JSON.stringify(toWorkflowPayload(updates))
      });
      
      
      // Additional validation of the response structure
      if (response === null) {
        console.error('❌ apiClient.request returned null');
        throw new Error('API client returned null response');
      }
      
      if (response === undefined) {
        console.error('❌ apiClient.request returned undefined');
        throw new Error('API client returned undefined response');
      }
      
      // For workflow updates, apiClient.request should return the workflow object directly
      // (after handleResponse processes {success: true, data: workflow} → workflow)
      return normalizeWorkflow(response);
      
    } catch (error) {
      console.error('❌ WorkflowService.updateWorkflow error:', error);
      console.error('❌ Error details:', {
        message: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : undefined,
        workflowId: id,
        errorType: typeof error
      });
      throw error; // Re-throw the original error instead of wrapping it
    }
  }

  /**
   * Delete a workflow
   */
  async deleteWorkflow(id: string): Promise<void> {
    try {
      await apiClient.request(`/api/workflows/${id}`, {
        method: 'DELETE'
      });
    } catch (error) {
      console.error('Error deleting workflow:', error);
      throw error instanceof Error ? error : new Error('Failed to delete workflow');
    }
  }

  /**
   * Execute a workflow manually (POST /api/workflows/:id/execute, body {context}).
   * The service answers {success, executionId, result: {[nodeId]: nodeResult}}.
   */
  async executeWorkflow(id: string, triggerData?: any): Promise<WorkflowExecution> {
    try {
      const response = await apiClient.request(`/api/workflows/${id}/execute`, {
        method: 'POST',
        body: JSON.stringify({ context: triggerData ?? {} })
      });
      const failed = response?.success === false;
      return {
        id: response?.executionId,
        workflow_id: id,
        trigger_data: triggerData,
        status: failed ? 'failed' : response?.status === 'waiting' ? 'waiting' : 'completed',
        execution_log: response?.result ? Object.entries(response.result).map(([nodeId, result]) => ({ nodeId, result })) : []
      };
    } catch (error) {
      console.error('Error executing workflow:', error);
      throw new Error(error instanceof Error ? error.message : 'Failed to execute workflow');
    }
  }

  /**
   * Execution history of the tenant (or of one workflow): GET /api/executions[?workflowId=].
   */
  async getExecutions(filters: { workflowId?: string; status?: string; timeFilter?: string; limit?: number; offset?: number } = {}): Promise<ExecutionSummary[]> {
    const q = new URLSearchParams();
    if (filters.workflowId) q.set('workflowId', filters.workflowId);
    if (filters.status && filters.status !== 'all') q.set('status', filters.status);
    if (filters.timeFilter && filters.timeFilter !== 'all') q.set('timeFilter', filters.timeFilter);
    if (filters.limit) q.set('limit', String(filters.limit));
    if (filters.offset) q.set('offset', String(filters.offset));
    const response = await apiClient.request(`/api/executions${q.toString() ? `?${q.toString()}` : ''}`);
    return Array.isArray(response) ? response : [];
  }

  async getWorkflowExecutions(workflowId?: string): Promise<WorkflowExecution[]> {
    try {
      const rows = await this.getExecutions({ workflowId });
      return rows.map((r) => ({
        id: r.id, workflow_id: r.workflowId, status: r.status, started_at: r.startedAt, completed_at: r.completedAt ?? undefined, error_message: r.errorMessage ?? undefined
      }));
    } catch (error) {
      console.error('Error fetching workflow executions:', error);
      throw error instanceof Error ? error : new Error('Failed to fetch workflow executions');
    }
  }

  /** One execution with per-node results, waits and approvals (GET /api/executions/:id) */
  async getExecutionDetail(executionId: string): Promise<ExecutionDetail> {
    return apiClient.request(`/api/executions/${executionId}`);
  }

  async getWorkflowExecution(executionId: string): Promise<WorkflowExecution | null> {
    try {
      const response = await apiClient.request(`/api/executions/${executionId}`);
      return response || null;
    } catch (error) {
      console.error('Error fetching workflow execution:', error);
      throw error instanceof Error ? error : new Error('Failed to fetch workflow execution');
    }
  }

  /** Cancel a running or waiting execution (POST /api/executions/:id/cancel). Waiting steps never resume. */
  async cancelWorkflowExecution(executionId: string, reason?: string): Promise<void> {
    await apiClient.request(`/api/executions/${executionId}/cancel`, {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {})
    });
  }

  /**
   * Test run (dry run): evaluates the graph against a sample or real ticket. Every step reports what it WOULD do;
   * nothing is saved, sent, created or paused. Works for unsaved canvases (pass the definition).
   */
  async testWorkflow(target: { definition: Record<string, any>; workflowId?: string }, options: TestRunOptions = {}): Promise<TestRunResult> {
    const path = target.workflowId ? `/api/workflows/${target.workflowId}/test` : '/api/workflows/test';
    return apiClient.request(path, {
      method: 'POST',
      body: JSON.stringify({ definition: target.definition, ...options })
    });
  }

  /** Approvals the current user may see (approver or tenant admin). */
  async getApprovals(status: 'pending' | 'all' | 'approved' | 'rejected' | 'expired' | 'cancelled' = 'pending'): Promise<WorkflowApproval[]> {
    const response = await apiClient.request(`/api/workflows/approvals?status=${status}`);
    return Array.isArray(response) ? response : [];
  }

  async decideApproval(approvalId: string, decision: 'approved' | 'rejected', comment?: string): Promise<WorkflowApproval> {
    return apiClient.request(`/api/workflows/approvals/${approvalId}/decision`, {
      method: 'POST',
      body: JSON.stringify({ decision, ...(comment?.trim() ? { comment: comment.trim() } : {}) })
    });
  }

  /** Scheduled triggers with their next run (GET /api/workflows/schedules). */
  async getSchedules(): Promise<WorkflowSchedule[]> {
    const response = await apiClient.request('/api/workflows/schedules');
    return Array.isArray(response) ? response : [];
  }

  /**
   * Workflow templates: the starter set shipped with the platform plus shared ones (GET /api/workflow-templates)
   */
  async getWorkflowTemplates(): Promise<WorkflowTemplate[]> {
    try {
      const response = await apiClient.request('/api/workflow-templates');
      return Array.isArray(response) ? response : (response?.templates ?? []);
    } catch (error) {
      console.error('Error fetching workflow templates:', error);
      throw error instanceof Error ? error : new Error('Failed to fetch workflow templates');
    }
  }

  /** Which custom fields the workflows of this workspace reference (GET /api/custom-fields-workflows/custom-fields/usage). */
  async getCustomFieldUsage(): Promise<CustomFieldUsageReport> {
    return apiClient.request('/api/custom-fields-workflows/custom-fields/usage');
  }

  /** What would break if this custom field were removed (GET .../custom-fields/:name/removal-analysis). */
  async getFieldRemovalAnalysis(fieldName: string): Promise<FieldRemovalAnalysis> {
    return apiClient.request(`/api/custom-fields-workflows/custom-fields/${encodeURIComponent(fieldName)}/removal-analysis`);
  }

  /**
   * Create workflow from template (POST /api/workflows/from-template {templateId, name, description})
   */
  async createWorkflowFromTemplate(templateId: string, name: string, customizations?: { description?: string }): Promise<Workflow> {
    try {
      const response = await withFreeName(name, (n) => apiClient.request('/api/workflows/from-template', {
        method: 'POST',
        body: JSON.stringify({ templateId, name: n, description: customizations?.description })
      }) as Promise<any>);
      return normalizeWorkflow(response);
    } catch (error) {
      console.error('Error creating workflow from template:', error);
      throw error instanceof Error ? error : new Error('Failed to create workflow from template');
    }
  }

  /**
   * Get active workflows
   */
  async getActiveWorkflows(): Promise<Workflow[]> {
    try {
      const workflows = await this.getWorkflows();
      return workflows.filter(w => w.is_active);
    } catch (error) {
      console.error('Error fetching active workflows:', error);
      throw error instanceof Error ? error : new Error('Failed to fetch active workflows');
    }
  }

  /**
   * Toggle workflow status
   */
  async toggleWorkflowStatus(id: string): Promise<Workflow> {
    try {
      const workflow = await this.getWorkflow(id);
      if (!workflow) throw new Error('Workflow not found');
      
      return this.updateWorkflow(id, { is_active: !workflow.is_active });
    } catch (error) {
      console.error('Error toggling workflow status:', error);
      throw error instanceof Error ? error : new Error('Failed to toggle workflow status');
    }
  }
}

export const workflowService = new WorkflowServiceClass();
export default workflowService;
