// Integration & Automation Service - Phase 5 Implementation
// API webhooks, email integration, and automation features

export interface WebhookConfig {
  id: string;
  name: string;
  url: string;
  events: WebhookEvent[];
  secret?: string;
  enabled: boolean;
  retryPolicy: {
    maxRetries: number;
    retryDelay: number;
  };
  headers?: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  lastTriggered?: string;
  totalCalls: number;
  successfulCalls: number;
}

export interface WebhookEvent {
  event: 'ticket.created' | 'ticket.updated' | 'ticket.closed' | 'comment.added' | 'user.assigned' | 'sla.breached';
  filters?: {
    priority?: string[];
    category?: string[];
    assignedTo?: string[];
  };
}

export interface WebhookLog {
  id: string;
  webhookId: string;
  event: string;
  payload: any;
  response?: {
    status: number;
    body: string;
    headers: Record<string, string>;
  };
  timestamp: string;
  success: boolean;
  retryCount: number;
  error?: string;
}

export interface EmailTemplate {
  id: string;
  name: string;
  subject: string;
  htmlContent: string;
  textContent: string;
  variables: string[];
  category: 'notification' | 'marketing' | 'system';
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationRule {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  trigger: {
    event: string;
    conditions: AutomationCondition[];
  };
  actions: AutomationAction[];
  createdAt: string;
  updatedAt: string;
  executionCount: number;
  lastExecuted?: string;
}

export interface AutomationCondition {
  field: string;
  operator: 'equals' | 'not_equals' | 'contains' | 'greater_than' | 'less_than' | 'in' | 'not_in';
  value: any;
}

export interface AutomationAction {
  type: 'assign_ticket' | 'update_status' | 'send_email' | 'add_comment' | 'create_task' | 'webhook_call';
  parameters: Record<string, any>;
}

export interface IntegrationConfig {
  id: string;
  type: 'slack' | 'teams' | 'jira' | 'github' | 'salesforce' | 'zendesk';
  name: string;
  credentials: Record<string, any>;
  settings: Record<string, any>;
  enabled: boolean;
  lastSync?: string;
  syncStatus: 'idle' | 'syncing' | 'error';
}

export class IntegrationAutomationService {
  private baseUrl = 'http://localhost:3080/api';

  // Webhook Management
  async getWebhooks(tenantId: string): Promise<WebhookConfig[]> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/webhooks`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch webhooks');
      }

      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching webhooks:', error);
      return [];
    }
  }

  async createWebhook(tenantId: string, webhook: Omit<WebhookConfig, 'id' | 'createdAt' | 'updatedAt' | 'totalCalls' | 'successfulCalls'>): Promise<WebhookConfig> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/webhooks`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        },
        body: JSON.stringify(webhook)
      });

      if (!response.ok) {
        throw new Error('Failed to create webhook');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error creating webhook:', error);
      throw error;
    }
  }

  async updateWebhook(tenantId: string, webhookId: string, updates: Partial<WebhookConfig>): Promise<WebhookConfig> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/webhooks/${webhookId}`, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        },
        body: JSON.stringify(updates)
      });

      if (!response.ok) {
        throw new Error('Failed to update webhook');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error updating webhook:', error);
      throw error;
    }
  }

  async deleteWebhook(tenantId: string, webhookId: string): Promise<void> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/webhooks/${webhookId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to delete webhook');
      }
    } catch (error) {
      console.error('Error deleting webhook:', error);
      throw error;
    }
  }

  async testWebhook(tenantId: string, webhookId: string): Promise<{success: boolean, response?: any, error?: string}> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/webhooks/${webhookId}/test`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to test webhook');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error testing webhook:', error);
      return { success: false, error: error.message };
    }
  }

  async getWebhookLogs(tenantId: string, webhookId: string, limit = 50): Promise<WebhookLog[]> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/webhooks/${webhookId}/logs?limit=${limit}`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch webhook logs');
      }

      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching webhook logs:', error);
      return [];
    }
  }

  // Email Templates Management
  async getEmailTemplates(tenantId: string): Promise<EmailTemplate[]> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/email-templates`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch email templates');
      }

      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching email templates:', error);
      return [];
    }
  }

  async createEmailTemplate(tenantId: string, template: Omit<EmailTemplate, 'id' | 'createdAt' | 'updatedAt'>): Promise<EmailTemplate> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/email-templates`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        },
        body: JSON.stringify(template)
      });

      if (!response.ok) {
        throw new Error('Failed to create email template');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error creating email template:', error);
      throw error;
    }
  }

  // Automation Rules
  async getAutomationRules(tenantId: string): Promise<AutomationRule[]> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/automation-rules`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch automation rules');
      }

      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching automation rules:', error);
      return [];
    }
  }

  async createAutomationRule(tenantId: string, rule: Omit<AutomationRule, 'id' | 'createdAt' | 'updatedAt' | 'executionCount'>): Promise<AutomationRule> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/automation-rules`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        },
        body: JSON.stringify(rule)
      });

      if (!response.ok) {
        throw new Error('Failed to create automation rule');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error creating automation rule:', error);
      throw error;
    }
  }

  async toggleAutomationRule(tenantId: string, ruleId: string, enabled: boolean): Promise<AutomationRule> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/automation-rules/${ruleId}/toggle`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        },
        body: JSON.stringify({ enabled })
      });

      if (!response.ok) {
        throw new Error('Failed to toggle automation rule');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error toggling automation rule:', error);
      throw error;
    }
  }

  // Third-party Integrations
  async getIntegrations(tenantId: string): Promise<IntegrationConfig[]> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/external`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch integrations');
      }

      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching integrations:', error);
      return [];
    }
  }

  async createIntegration(tenantId: string, integration: Omit<IntegrationConfig, 'id' | 'syncStatus'>): Promise<IntegrationConfig> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/external`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        },
        body: JSON.stringify(integration)
      });

      if (!response.ok) {
        throw new Error('Failed to create integration');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error creating integration:', error);
      throw error;
    }
  }

  async testIntegration(tenantId: string, integrationId: string): Promise<{success: boolean, message: string}> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/external/${integrationId}/test`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to test integration');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error testing integration:', error);
      return { success: false, message: error.message };
    }
  }

  async syncIntegration(tenantId: string, integrationId: string): Promise<{success: boolean, syncedItems: number}> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/external/${integrationId}/sync`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to sync integration');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error syncing integration:', error);
      return { success: false, syncedItems: 0 };
    }
  }

  // API Management
  async getApiKeys(tenantId: string): Promise<{
    id: string;
    name: string;
    key: string;
    permissions: string[];
    lastUsed?: string;
    createdAt: string;
    enabled: boolean;
  }[]> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/api-keys`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        }
      });

      if (!response.ok) {
        throw new Error('Failed to fetch API keys');
      }

      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching API keys:', error);
      return [];
    }
  }

  async createApiKey(tenantId: string, name: string, permissions: string[]): Promise<{id: string, key: string}> {
    try {
      const response = await fetch(`${this.baseUrl}/integrations/api-keys`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`,
          'Content-Type': 'application/json',
          'X-Tenant-ID': tenantId
        },
        body: JSON.stringify({ name, permissions })
      });

      if (!response.ok) {
        throw new Error('Failed to create API key');
      }

      const data = await response.json();
      return data.data;
    } catch (error) {
      console.error('Error creating API key:', error);
      throw error;
    }
  }
}

export const integrationAutomationService = new IntegrationAutomationService();
