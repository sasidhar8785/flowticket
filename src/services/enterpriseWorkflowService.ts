// Enterprise workflow service: the template-oriented facade the enterprise builder uses, backed by the real
// workflow service API (the earlier version only logged "not implemented").

import { workflowService, type Workflow, type WorkflowExecution } from '@/services/WorkflowService';

export interface WorkflowTemplate {
  id?: string;
  name: string;
  description?: string;
  /** Node/edge graph the workflow engine runs */
  definition: Record<string, any>;
  isActive?: boolean;
  tags?: string[];
}

export class EnterpriseWorkflowService {
  /**
   * Run a stored workflow now. `trigger` may carry a `ticketId` and any context values the steps read.
   * Resolves with the execution (status completed, or waiting when it paused on a delay or approval).
   */
  static async executeWorkflow(workflowId: string, trigger: { ticketId?: string; [key: string]: any } = {}): Promise<WorkflowExecution> {
    const { ticketId, ...rest } = trigger;
    return workflowService.executeWorkflow(workflowId, { trigger: 'manual', ...rest, ...(ticketId ? { ticket: { id: ticketId } } : {}) });
  }

  /** Create (no id) or update (id) a workflow from a template. */
  static async saveWorkflow(template: WorkflowTemplate): Promise<Workflow> {
    const payload = {
      name: template.name,
      description: template.description,
      definition: template.definition,
      status: template.isActive ? 'active' : 'draft',
      tags: template.tags
    };
    return template.id ? workflowService.updateWorkflow(template.id, payload as any) : workflowService.createWorkflow(payload);
  }

  /** Runs of one workflow, newest first. */
  static async getExecutionHistory(workflowId: string): Promise<WorkflowExecution[]> {
    return workflowService.getWorkflowExecutions(workflowId);
  }

  static async getAllWorkflows(): Promise<Workflow[]> {
    return workflowService.getWorkflows();
  }

  static async deleteWorkflow(id: string): Promise<boolean> {
    await workflowService.deleteWorkflow(id);
    return true;
  }
}

export const enterpriseWorkflowService = EnterpriseWorkflowService;
