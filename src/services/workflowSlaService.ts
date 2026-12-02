// Workflow & SLA Service - Phase 2 Implementation
// Advanced workflow automation and SLA management

export interface WorkflowRule {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  trigger: {
    event: 'ticket.created' | 'ticket.updated' | 'ticket.assigned' | 'comment.added' | 'status.changed';
    conditions: WorkflowCondition[];
  };
  actions: WorkflowAction[];
  priority: number;
  createdAt: string;
  updatedAt: string;
  executionCount: number;
  lastExecuted?: string;
}

export interface WorkflowCondition {
  field: string;
  operator: 'equals' | 'not_equals' | 'contains' | 'greater_than' | 'less_than' | 'in' | 'not_in' | 'is_empty' | 'is_not_empty';
  value: any;
  logicalOperator?: 'AND' | 'OR';
}

export interface WorkflowAction {
  type: 'assign_ticket' | 'update_status' | 'update_priority' | 'add_tag' | 'send_notification' | 'create_subtask' | 'add_comment' | 'escalate' | 'close_ticket';
  parameters: Record<string, any>;
  delay?: number; // Delay in minutes
}

export interface SlaLevel {
  id: string;
  name: string;
  description: string;
  priority: 'low' | 'medium' | 'high' | 'critical' | 'urgent';
  category?: string[];
  responseTime: number; // in minutes
  resolutionTime: number; // in minutes
  businessHours: {
    enabled: boolean;
    startTime: string;
    endTime: string;
    timezone: string;
    workDays: number[]; // 0-6, Sunday is 0
    holidays: string[]; // ISO date strings
  };
  escalationRules: EscalationRule[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EscalationRule {
  id: string;
  triggerAfter: number; // minutes after SLA breach
  action: 'notify_manager' | 'reassign' | 'increase_priority' | 'send_email' | 'create_incident';
  parameters: Record<string, any>;
  executed?: boolean;
}

export interface TicketSlaStatus {
  ticketId: string;
  slaLevelId: string;
  responseDeadline: string;
  resolutionDeadline: string;
  timeToResponse?: number;
  timeToResolution?: number;
  responseStatus: 'on_time' | 'warning' | 'breached';
  resolutionStatus: 'on_time' | 'warning' | 'breached';
  escalationHistory: {
    timestamp: string;
    action: string;
    triggeredBy: string;
    parameters: Record<string, any>;
  }[];
  pausedDuration: number; // Total time SLA was paused
  isActive: boolean;
}

export interface WorkflowExecution {
  id: string;
  workflowId: string;
  ticketId: string;
  triggeredBy: string;
  executedAt: string;
  duration: number;
  status: 'success' | 'failed' | 'partial';
  actionsExecuted: {
    action: WorkflowAction;
    status: 'success' | 'failed';
    error?: string;
    result?: any;
  }[];
  error?: string;
}

export interface SlaReport {
  period: {
    start: string;
    end: string;
  };
  summary: {
    totalTickets: number;
    slaCompliant: number;
    slaBreached: number;
    complianceRate: number;
    averageResponseTime: number;
    averageResolutionTime: number;
  };
  byPriority: Record<string, {
    total: number;
    compliant: number;
    breached: number;
    complianceRate: number;
  }>;
  byCategory: Record<string, {
    total: number;
    compliant: number;
    breached: number;
    complianceRate: number;
  }>;
  trends: Array<{
    date: string;
    complianceRate: number;
    responseTime: number;
    resolutionTime: number;
  }>;
}

export class WorkflowSlaService {
  private baseUrl = '/api';

  private getAuthHeaders(tenantId: string) {
    const token = localStorage.getItem('flowticket_auth_token');
    return {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      'x-tenant-id': tenantId
    };
  }

  // Workflow Management
  async getWorkflows(tenantId: string): Promise<WorkflowRule[]> {
    try {
      const response = await fetch(`${this.baseUrl}/workflows`, {
        headers: this.getAuthHeaders(tenantId)
      });

      if (!response.ok) {
        throw new Error('Failed to fetch workflows');
      }

      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching workflows:', error);
      return []; // Return empty array instead of mock data
    }
  }

  async createWorkflow(tenantId: string, workflow: Omit<WorkflowRule, 'id' | 'createdAt' | 'updatedAt' | 'executionCount'>): Promise<WorkflowRule> {
    try {
      const response = await fetch(`${this.baseUrl}/workflows`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        },
        body: JSON.stringify(workflow)
      });

      if (!response.ok) {
        throw new Error('Failed to create workflow');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error creating workflow:', error);
      throw error;
    }
  }

  async updateWorkflow(tenantId: string, workflowId: string, updates: Partial<WorkflowRule>): Promise<WorkflowRule> {
    try {
      const response = await fetch(`${this.baseUrl}/workflows/${workflowId}`, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        },
        body: JSON.stringify(updates)
      });

      if (!response.ok) {
        throw new Error('Failed to update workflow');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error updating workflow:', error);
      throw error;
    }
  }

  async deleteWorkflow(tenantId: string, workflowId: string): Promise<void> {
    try {
      const response = await fetch(`${this.baseUrl}/workflows/${workflowId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'x-tenant-id': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to delete workflow');
      }
    } catch (error) {
      console.error('Error deleting workflow:', error);
      throw error;
    }
  }

  async toggleWorkflow(tenantId: string, workflowId: string, enabled: boolean): Promise<WorkflowRule> {
    try {
      const response = await fetch(`${this.baseUrl}/workflows/${workflowId}/toggle`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        },
        body: JSON.stringify({ enabled })
      });

      if (!response.ok) {
        throw new Error('Failed to toggle workflow');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error toggling workflow:', error);
      throw error;
    }
  }

  async getWorkflowExecutions(tenantId: string, workflowId?: string, limit = 50): Promise<WorkflowExecution[]> {
    try {
      const queryParams = new URLSearchParams();
      if (workflowId) queryParams.append('workflowId', workflowId);
      queryParams.append('limit', limit.toString());

      const response = await fetch(`${this.baseUrl}/workflows/executions?${queryParams}`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch workflow executions');
      }

      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching workflow executions:', error);
      return [];
    }
  }

  async executeWorkflowAction(tenantId: string, ticketId: string, action: WorkflowAction): Promise<{success: boolean, result?: any, error?: string}> {
    try {
      const response = await fetch(`${this.baseUrl}/workflows/execute-action`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        },
        body: JSON.stringify({ ticketId, action })
      });

      if (!response.ok) {
        throw new Error('Failed to execute workflow action');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error executing workflow action:', error);
      return { success: false, error: error.message };
    }
  }

  // SLA Management
  async getSlaLevels(tenantId: string): Promise<SlaLevel[]> {
    try {
      const response = await fetch(`${this.baseUrl}/sla-levels`, {
        headers: this.getAuthHeaders(tenantId)
      });

      if (!response.ok) {
        throw new Error('Failed to fetch SLA levels');
      }

      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching SLA levels:', error);
      return []; // Return empty array instead of mock data
    }
  }

  async createSlaLevel(tenantId: string, slaLevel: Omit<SlaLevel, 'id' | 'createdAt' | 'updatedAt'>): Promise<SlaLevel> {
    try {
      const response = await fetch(`${this.baseUrl}/sla-levels`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        },
        body: JSON.stringify(slaLevel)
      });

      if (!response.ok) {
        throw new Error('Failed to create SLA level');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error creating SLA level:', error);
      throw error;
    }
  }

  async updateSlaLevel(tenantId: string, slaId: string, updates: Partial<SlaLevel>): Promise<SlaLevel> {
    try {
      const response = await fetch(`${this.baseUrl}/sla-levels/${slaId}`, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        },
        body: JSON.stringify(updates)
      });

      if (!response.ok) {
        throw new Error('Failed to update SLA level');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error updating SLA level:', error);
      throw error;
    }
  }

  async deleteSlaLevel(tenantId: string, slaId: string): Promise<void> {
    try {
      const response = await fetch(`${this.baseUrl}/sla-levels/${slaId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'x-tenant-id': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to delete SLA level');
      }
    } catch (error) {
      console.error('Error deleting SLA level:', error);
      throw error;
    }
  }

  // Ticket SLA Status
  async getTicketSlaStatus(tenantId: string, ticketId: string): Promise<TicketSlaStatus | null> {
    try {
      const response = await fetch(`${this.baseUrl}/tickets/${ticketId}/sla-status`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        }
      });

      if (!response.ok) {
        if (response.status === 404) return null;
        throw new Error('Failed to fetch ticket SLA status');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error fetching ticket SLA status:', error);
      return null;
    }
  }

  async pauseTicketSla(tenantId: string, ticketId: string, reason: string): Promise<void> {
    try {
      const response = await fetch(`${this.baseUrl}/tickets/${ticketId}/sla/pause`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        },
        body: JSON.stringify({ reason })
      });

      if (!response.ok) {
        throw new Error('Failed to pause ticket SLA');
      }
    } catch (error) {
      console.error('Error pausing ticket SLA:', error);
      throw error;
    }
  }

  async resumeTicketSla(tenantId: string, ticketId: string): Promise<void> {
    try {
      const response = await fetch(`${this.baseUrl}/tickets/${ticketId}/sla/resume`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to resume ticket SLA');
      }
    } catch (error) {
      console.error('Error resuming ticket SLA:', error);
      throw error;
    }
  }

  // SLA Reporting
  async getSlaReport(tenantId: string, period: {
    start: string;
    end: string;
  }, filters?: {
    priority?: string[];
    category?: string[];
    assignedTo?: string[];
  }): Promise<SlaReport> {
    try {
      const queryParams = new URLSearchParams();
      queryParams.append('start', period.start);
      queryParams.append('end', period.end);
      if (filters?.priority) queryParams.append('priority', filters.priority.join(','));
      if (filters?.category) queryParams.append('category', filters.category.join(','));
      if (filters?.assignedTo) queryParams.append('assignedTo', filters.assignedTo.join(','));

      const response = await fetch(`${this.baseUrl}/sla/report?${queryParams}`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch SLA report');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error fetching SLA report:', error);
      throw error;
    }
  }

  async getSlaBreaches(tenantId: string, filters?: {
    priority?: string[];
    timeframe?: 'today' | 'week' | 'month';
    resolved?: boolean;
  }): Promise<Array<{
    ticketId: string;
    title: string;
    priority: string;
    category: string;
    assignedTo?: string;
    slaLevel: string;
    breachType: 'response' | 'resolution';
    breachTime: string;
    overdueDuration: number;
    isResolved: boolean;
  }>> {
    try {
      const queryParams = new URLSearchParams();
      if (filters?.priority) queryParams.append('priority', filters.priority.join(','));
      if (filters?.timeframe) queryParams.append('timeframe', filters.timeframe);
      if (filters?.resolved !== undefined) queryParams.append('resolved', filters.resolved.toString());

      const response = await fetch(`${this.baseUrl}/sla/breaches?${queryParams}`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch SLA breaches');
      }

      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching SLA breaches:', error);
      return [];
    }
  }

  // Workflow Templates
  async getWorkflowTemplates(): Promise<Array<{
    id: string;
    name: string;
    description: string;
    category: string;
    template: Omit<WorkflowRule, 'id' | 'createdAt' | 'updatedAt' | 'executionCount'>;
  }>> {
    // Return predefined workflow templates
    return [
      {
        id: 'template-001',
        name: 'Critical Ticket Auto-Assignment',
        description: 'Automatically assign critical tickets to senior agents',
        category: 'Assignment',
        template: {
          name: 'Critical Ticket Auto-Assignment',
          description: 'Automatically assign critical tickets to senior agents',
          enabled: true,
          trigger: {
            event: 'ticket.created',
            conditions: [
              { field: 'priority', operator: 'equals', value: 'critical' }
            ]
          },
          actions: [
            {
              type: 'assign_ticket',
              parameters: {
                assignTo: 'senior_agent_pool'
              }
            }
          ],
          priority: 1
        }
      },
      {
        id: 'template-002',
        name: 'Stale Ticket Escalation',
        description: 'Escalate tickets that have been open too long',
        category: 'Escalation',
        template: {
          name: 'Stale Ticket Escalation',
          description: 'Escalate tickets that have been open too long',
          enabled: true,
          trigger: {
            event: 'ticket.updated',
            conditions: [
              { field: 'hours_since_created', operator: 'greater_than', value: 48 }
            ]
          },
          actions: [
            {
              type: 'escalate',
              parameters: {
                escalateTo: 'manager'
              }
            }
          ],
          priority: 2
        }
      }
    ];
  }

  async createWorkflowFromTemplate(tenantId: string, templateId: string, customizations?: any): Promise<WorkflowRule> {
    const templates = await this.getWorkflowTemplates();
    const template = templates.find(t => t.id === templateId);
    
    if (!template) {
      throw new Error('Template not found');
    }

    const workflow = {
      ...template.template,
      ...customizations
    };

    return this.createWorkflow(tenantId, workflow);
  }
}

export const workflowSlaService = new WorkflowSlaService();
