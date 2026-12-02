import { apiClient } from './api-client';

// Types
export interface AgentAssignment {
  id: string;
  tenant_id: string;
  agent_id: string;
  agent_name?: string;
  agent_email?: string;
  assignment_type: 'zone' | 'region' | 'device' | 'location' | 'department';
  target_id: string;
  target_name?: string;
  target_metadata?: Record<string, any>;
  priority: number;
  is_primary: boolean;
  is_active: boolean;
  valid_from: string;
  valid_until?: string;
  source: 'manual' | 'api' | 'bulk_import' | 'system' | 'conflict_resolution';
  external_reference_id?: string;
  notes?: string;
  tags?: string[];
  custom_fields?: Record<string, any>;
  created_at: string;
  updated_at: string;
  created_by?: string;
  created_by_name?: string;
}

export interface AssignmentConflict {
  id: string;
  tenant_id: string;
  new_assignment_id?: string;
  new_agent_id: string;
  new_agent_name?: string;
  new_agent_email?: string;
  existing_assignment_id?: string;
  existing_agent_id: string;
  existing_agent_name?: string;
  existing_agent_email?: string;
  assignment_type: string;
  target_id: string;
  target_name?: string;
  status: 'pending' | 'approved' | 'rejected' | 'auto_resolved';
  resolution_action?: string;
  resolution_notes?: string;
  resolved_at?: string;
  resolved_by?: string;
  resolved_by_name?: string;
  priority_comparison?: {
    new_priority: number;
    existing_priority: number;
    recommendation: string;
  };
  created_at: string;
  updated_at: string;
}

export interface AssignmentApiKey {
  id: string;
  key_name: string;
  key_prefix: string;
  api_key?: string; // Only returned on creation
  permissions: string[];
  allowed_assignment_types?: string[];
  rate_limit_per_minute: number;
  is_active: boolean;
  last_used_at?: string;
  usage_count: number;
  expires_at?: string;
  description?: string;
  created_at: string;
  revoked_at?: string;
}

export interface AssignmentAuditLog {
  id: string;
  action: string;
  action_description?: string;
  actor_id?: string;
  actor_name?: string;
  actor_email?: string;
  actor_role?: string;
  actor_ip_address?: string;
  target_type?: string;
  target_id?: string;
  previous_state?: Record<string, any>;
  new_state?: Record<string, any>;
  changes?: Record<string, any>;
  source?: string;
  api_key_id?: string;
  created_at: string;
}

export interface AssignmentTarget {
  id: string;
  target_type: string;
  target_id: string;
  target_name: string;
  parent_id?: string;
  hierarchy_path?: string;
  hierarchy_level?: number;
  description?: string;
  metadata?: Record<string, any>;
  geo_location?: { lat: number; lng: number; address?: string };
  is_active: boolean;
  created_at: string;
  updated_at: string;
  source?: 'manual' | 'cmdb' | 'custom_field';  // Source of the target data
}

export interface BulkImportResult {
  import_id: string;
  summary: {
    total: number;
    successful: number;
    failed: number;
    conflicts: number;
  };
  results: {
    successful: Array<{ index: number; assignment_id: string; target_id: string }>;
    failed: Array<{ index: number; assignment: any; error: string }>;
    conflicts: Array<{
      index: number;
      assignment: any;
      existing_assignments: Array<{ agent_id: string; agent_name: string }>;
    }>;
  };
}

// Helper to normalize API responses - extracts array from { data: T[] } or returns T[] directly
const normalizeArrayResponse = <T>(response: T[] | { data: T[]; pagination?: any }): { data: T[]; pagination?: any } => {
  if (Array.isArray(response)) {
    return { data: response };
  }
  if (response && typeof response === 'object' && 'data' in response && Array.isArray(response.data)) {
    return { data: response.data, pagination: response.pagination };
  }
  return { data: [] };
};

// Assignment Management
export const assignmentService = {
  // List all assignments
  async getAssignments(params?: {
    agent_id?: string;
    assignment_type?: string;
    target_id?: string;
    is_active?: string;
    page?: number;
    limit?: number;
  }): Promise<{ data: AgentAssignment[]; pagination?: any }> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined) queryParams.append(key, String(value));
      });
    }
    const url = `/api/agent-assignments${queryParams.toString() ? '?' + queryParams : ''}`;
    try {
      const response = await apiClient.request<AgentAssignment[] | { data: AgentAssignment[]; pagination?: any }>(url);
      return normalizeArrayResponse(response);
    } catch (error) {
      console.error('Failed to fetch assignments:', error);
      return { data: [] };
    }
  },

  // Get single assignment
  async getAssignment(id: string): Promise<{ data: AgentAssignment | null }> {
    try {
      const response = await apiClient.request<AgentAssignment>(`/api/agent-assignments/${id}`);
      return { data: response };
    } catch (error) {
      console.error('Failed to fetch assignment:', error);
      return { data: null };
    }
  },

  // Create assignment
  async createAssignment(data: {
    agent_id: string;
    assignment_type: string;
    target_id: string;
    target_name?: string;
    priority?: number;
    is_primary?: boolean;
    valid_from?: string;
    valid_until?: string;
    notes?: string;
    tags?: string[];
    custom_fields?: Record<string, any>;
    force_override?: boolean;
    external_reference_id?: string;
  }): Promise<{ 
    success: boolean; 
    data?: AgentAssignment; 
    conflicts?: Array<{
      conflict_id: string;
      existing_agent: { id: string; name: string; email: string };
      existing_assignment_id: string;
      existing_priority: number;
      assigned_since: string;
    }>;
    error?: string;
    message?: string;
    resolution_options?: Array<{ action: string; description: string }>;
  }> {
    try {
      const response = await apiClient.request('/api/agent-assignments', {
        method: 'POST',
        body: JSON.stringify(data)
      });
      return { success: true, data: response };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  },

  // Update assignment
  async updateAssignment(id: string, data: Partial<AgentAssignment>): Promise<{ data: AgentAssignment | null }> {
    try {
      const response = await apiClient.request<AgentAssignment>(`/api/agent-assignments/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
      return { data: response };
    } catch (error) {
      console.error('Failed to update assignment:', error);
      return { data: null };
    }
  },

  // Delete assignment
  async deleteAssignment(id: string): Promise<{ success: boolean; message: string }> {
    try {
      await apiClient.request(`/api/agent-assignments/${id}`, { method: 'DELETE' });
      return { success: true, message: 'Assignment deleted successfully' };
    } catch (error: any) {
      return { success: false, message: error.message };
    }
  },

  // Get agent's assigned targets
  async getAgentTargets(agentId: string, assignmentType?: string): Promise<{ data: AgentAssignment[] }> {
    const params = assignmentType ? `&assignment_type=${assignmentType}` : '';
    try {
      const response = await apiClient.request<AgentAssignment[]>(`/api/agent-assignments?agent_id=${agentId}${params}&is_active=true`);
      return normalizeArrayResponse(response);
    } catch (error) {
      console.error('Failed to fetch agent targets:', error);
      return { data: [] };
    }
  },

  // Validate if agent can access target (for ticket creation/assignment)
  async validateAccess(agentId: string, assignmentType: string, targetId: string): Promise<{ 
    has_access: boolean; 
    assignment?: AgentAssignment; 
    message: string 
  }> {
    try {
      const response = await apiClient.request<{ has_access: boolean; assignment?: AgentAssignment; message: string }>(
        '/api/agent-assignments/validate-access',
        {
          method: 'POST',
          body: JSON.stringify({ agent_id: agentId, assignment_type: assignmentType, target_id: targetId })
        }
      );
      return response;
    } catch (error) {
      console.error('Failed to validate access:', error);
      return { has_access: false, message: 'Validation failed' };
    }
  },

  // Get agents available for a target (for ticket assignment dropdown)
  async getAvailableAgentsForTarget(assignmentType: string, targetId: string): Promise<{ 
    data: Array<{ 
      agent_id: string; 
      agent_name: string; 
      agent_email: string; 
      priority: number; 
      is_primary: boolean 
    }> 
  }> {
    try {
      const response = await apiClient.request<AgentAssignment[]>(
        `/api/agent-assignments?assignment_type=${assignmentType}&target_id=${targetId}&is_active=true`
      );
      const assignments = Array.isArray(response) ? response : [];
      return {
        data: assignments.map(a => ({
          agent_id: a.agent_id,
          agent_name: a.agent_name || 'Unknown',
          agent_email: a.agent_email || '',
          priority: a.priority,
          is_primary: a.is_primary
        }))
      };
    } catch (error) {
      console.error('Failed to fetch available agents:', error);
      return { data: [] };
    }
  }
};

// Conflict Management
export const conflictService = {
  // Get all conflicts
  async getConflicts(params?: { status?: string; page?: number; limit?: number }): Promise<{ data: AssignmentConflict[]; pagination?: any }> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined) queryParams.append(key, String(value));
      });
    }
    const url = `/api/agent-assignments/conflicts${queryParams.toString() ? '?' + queryParams : ''}`;
    try {
      const response = await apiClient.request<AssignmentConflict[] | { data: AssignmentConflict[]; pagination?: any }>(url);
      return normalizeArrayResponse(response);
    } catch (error) {
      console.error('Failed to fetch conflicts:', error);
      return { data: [] };
    }
  },

  // Resolve single conflict
  async resolveConflict(id: string, action: 'approve_remap' | 'reject' | 'keep_both', notes?: string): Promise<{ 
    success: boolean; 
    data?: AssignmentConflict; 
    new_assignment_id?: string; 
    message: string 
  }> {
    try {
      const response = await apiClient.request<{ success: boolean; data: AssignmentConflict; new_assignment_id?: string; message: string }>(
        `/api/agent-assignments/conflicts/${id}/resolve`,
        {
          method: 'POST',
          body: JSON.stringify({ action, notes })
        }
      );
      return response;
    } catch (error: any) {
      return { success: false, message: error.message };
    }
  },

  // Bulk resolve conflicts
  async bulkResolveConflicts(conflictIds: string[], action: 'approve_remap' | 'reject', notes?: string): Promise<{
    success: boolean;
    results?: { resolved: string[]; failed: Array<{ id: string; reason: string }> };
    message: string;
  }> {
    try {
      const response = await apiClient.request<{
        success: boolean;
        results: { resolved: string[]; failed: Array<{ id: string; reason: string }> };
        message: string;
      }>(
        '/api/agent-assignments/conflicts/bulk-resolve',
        {
          method: 'POST',
          body: JSON.stringify({ conflict_ids: conflictIds, action, notes })
        }
      );
      return response;
    } catch (error: any) {
      return { success: false, message: error.message };
    }
  }
};

// API Key Management
export const apiKeyService = {
  // List API keys
  async getApiKeys(): Promise<{ data: AssignmentApiKey[] }> {
    try {
      const response = await apiClient.request<AssignmentApiKey[] | { data: AssignmentApiKey[] }>('/api/agent-assignments/api-keys');
      return normalizeArrayResponse(response);
    } catch (error) {
      console.error('Failed to fetch API keys:', error);
      return { data: [] };
    }
  },

  // Create API key
  async createApiKey(data: {
    key_name: string;
    description?: string;
    permissions?: string[];
    allowed_assignment_types?: string[];
    rate_limit_per_minute?: number;
    expires_in_days?: number;
  }): Promise<{ 
    success: boolean; 
    data?: AssignmentApiKey & { api_key: string }; 
    warning?: string;
    error?: string;
  }> {
    try {
      const response = await apiClient.request<{ success: boolean; data: AssignmentApiKey & { api_key: string }; warning: string }>(
        '/api/agent-assignments/api-keys',
        {
          method: 'POST',
          body: JSON.stringify(data)
        }
      );
      return response;
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  },

  // Revoke API key
  async revokeApiKey(id: string): Promise<{ success: boolean; message: string }> {
    try {
      await apiClient.request(`/api/agent-assignments/api-keys/${id}`, { method: 'DELETE' });
      return { success: true, message: 'API key revoked successfully' };
    } catch (error: any) {
      return { success: false, message: error.message };
    }
  }
};

// Audit Log Service
export const auditLogService = {
  // Get audit logs
  async getAuditLogs(params?: {
    action?: string;
    actor_id?: string;
    target_type?: string;
    target_id?: string;
    start_date?: string;
    end_date?: string;
    page?: number;
    limit?: number;
  }): Promise<{ data: AssignmentAuditLog[]; pagination?: any }> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined) queryParams.append(key, String(value));
      });
    }
    const url = `/api/agent-assignments/audit${queryParams.toString() ? '?' + queryParams : ''}`;
    try {
      const response = await apiClient.request<AssignmentAuditLog[] | { data: AssignmentAuditLog[]; pagination?: any }>(url);
      return normalizeArrayResponse(response);
    } catch (error) {
      console.error('Failed to fetch audit logs:', error);
      return { data: [] };
    }
  },

  // Get audit statistics
  async getAuditStats(days?: number): Promise<{
    data: {
      daily: Array<{ action: string; count: number; date: string }>;
      summary: Array<{ action: string; total_count: number }>;
    };
  }> {
    const params = days ? `?days=${days}` : '';
    try {
      const response = await apiClient.request<{
        data: {
          daily: Array<{ action: string; count: number; date: string }>;
          summary: Array<{ action: string; total_count: number }>;
        };
      }>(`/api/agent-assignments/audit/stats${params}`);
      return response;
    } catch (error) {
      console.error('Failed to fetch audit stats:', error);
      return { data: { daily: [], summary: [] } };
    }
  }
};

// Target Management (Zones/Regions/Devices)
export const targetService = {
  // Get all targets
  async getTargets(params?: {
    target_type?: string;
    parent_id?: string;
    is_active?: string;
  }): Promise<{ data: AssignmentTarget[] }> {
    const queryParams = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined) queryParams.append(key, String(value));
      });
    }
    const url = `/api/agent-assignments/targets${queryParams.toString() ? '?' + queryParams : ''}`;
    try {
      const response = await apiClient.request<AssignmentTarget[] | { data: AssignmentTarget[] }>(url);
      return normalizeArrayResponse(response);
    } catch (error) {
      console.error('Failed to fetch targets:', error);
      return { data: [] };
    }
  },

  // Create target
  async createTarget(data: {
    target_type: string;
    target_id: string;
    target_name: string;
    parent_id?: string;
    description?: string;
    metadata?: Record<string, any>;
    geo_location?: { lat: number; lng: number; address?: string };
  }): Promise<{ success: boolean; data?: AssignmentTarget; error?: string }> {
    try {
      const response = await apiClient.request<AssignmentTarget>(
        '/api/agent-assignments/targets',
        {
          method: 'POST',
          body: JSON.stringify(data)
        }
      );
      return { success: true, data: response };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }
};

// Bulk Import Service
export const bulkImportService = {
  // Bulk import assignments
  async bulkImport(
    assignments: Array<{
      agent_id: string;
      assignment_type: string;
      target_id: string;
      target_name?: string;
      priority?: number;
      is_primary?: boolean;
      valid_from?: string;
      valid_until?: string;
      notes?: string;
      tags?: string[];
      external_reference_id?: string;
    }>,
    options?: {
      skip_conflicts?: boolean;
      auto_resolve_by_priority?: boolean;
    }
  ): Promise<BulkImportResult | { success: false; error: string }> {
    try {
      const response = await apiClient.request<BulkImportResult>(
        '/api/agent-assignments/external/bulk-import',
        {
          method: 'POST',
          body: JSON.stringify({ assignments, options })
        }
      );
      return response;
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }
};

// Ticket Integration Helper - use this for ticket creation/assignment validation
export const ticketAssignmentHelper = {
  // Check if agent can be assigned to a ticket based on zone/region/device
  async canAgentHandleTicket(agentId: string, ticketContext: {
    zone_id?: string;
    region_id?: string;
    device_id?: string;
    location_id?: string;
    department?: string;
  }): Promise<{ can_handle: boolean; reason?: string; assignment?: AgentAssignment }> {
    // Check each assignment type that's relevant
    const checks: Array<{ type: string; id?: string }> = [];
    
    if (ticketContext.zone_id) checks.push({ type: 'zone', id: ticketContext.zone_id });
    if (ticketContext.region_id) checks.push({ type: 'region', id: ticketContext.region_id });
    if (ticketContext.device_id) checks.push({ type: 'device', id: ticketContext.device_id });
    if (ticketContext.location_id) checks.push({ type: 'location', id: ticketContext.location_id });
    if (ticketContext.department) checks.push({ type: 'department', id: ticketContext.department });
    
    if (checks.length === 0) {
      // No assignment constraints - allow any agent
      return { can_handle: true, reason: 'No zone/region/device constraints on this ticket' };
    }
    
    // Check if agent has at least one valid assignment
    for (const check of checks) {
      if (check.id) {
        const result = await assignmentService.validateAccess(agentId, check.type, check.id);
        if (result.has_access) {
          return { can_handle: true, assignment: result.assignment };
        }
      }
    }
    
    return { 
      can_handle: false, 
      reason: `Agent does not have assignment for: ${checks.map(c => c.type).join(', ')}` 
    };
  },

  // Get list of agents that can handle a specific ticket
  async getEligibleAgents(ticketContext: {
    zone_id?: string;
    region_id?: string;
    device_id?: string;
    location_id?: string;
    department?: string;
  }): Promise<Array<{ agent_id: string; agent_name: string; agent_email: string; priority: number; is_primary: boolean }>> {
    const allAgents: Map<string, { agent_id: string; agent_name: string; agent_email: string; priority: number; is_primary: boolean }> = new Map();
    
    // Gather agents from each relevant assignment type
    if (ticketContext.zone_id) {
      const result = await assignmentService.getAvailableAgentsForTarget('zone', ticketContext.zone_id);
      result.data.forEach(a => allAgents.set(a.agent_id, a));
    }
    if (ticketContext.region_id) {
      const result = await assignmentService.getAvailableAgentsForTarget('region', ticketContext.region_id);
      result.data.forEach(a => allAgents.set(a.agent_id, a));
    }
    if (ticketContext.device_id) {
      const result = await assignmentService.getAvailableAgentsForTarget('device', ticketContext.device_id);
      result.data.forEach(a => allAgents.set(a.agent_id, a));
    }
    if (ticketContext.location_id) {
      const result = await assignmentService.getAvailableAgentsForTarget('location', ticketContext.location_id);
      result.data.forEach(a => allAgents.set(a.agent_id, a));
    }
    if (ticketContext.department) {
      const result = await assignmentService.getAvailableAgentsForTarget('department', ticketContext.department);
      result.data.forEach(a => allAgents.set(a.agent_id, a));
    }
    
    // Sort by priority (lower is better) and is_primary
    return Array.from(allAgents.values()).sort((a, b) => {
      if (a.is_primary && !b.is_primary) return -1;
      if (!a.is_primary && b.is_primary) return 1;
      return a.priority - b.priority;
    });
  }
};
