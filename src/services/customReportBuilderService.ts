import { apiClient } from '@/lib/api-client';

// ========================
// CUSTOM REPORT BUILDER SERVICE
// ========================

export interface ReportTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  report_type: string;
  configuration: any;
  tags: string[];
}

export interface CustomReportFilter {
  status?: string[];
  priority?: string[];
  category?: string[];
  startDate?: string;
  endDate?: string;
  assignedTo?: string;
}

export interface CustomReportConfiguration {
  dataSource: 'tickets' | 'users' | 'analytics' | 'custom'; // Support different data sources
  visualizationType: 'table' | 'chart' | 'graph' | 'summary'; // Support different visualizations
  chartType?: 'bar' | 'line' | 'pie' | 'donut' | 'area'; // Chart-specific options
  columns: string[];
  filters: Record<string, any>;
  groupBy?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
  limit?: number;
  aggregations?: {
    field: string;
    function: 'count' | 'count_distinct' | 'sum' | 'avg' | 'min' | 'max';
    alias?: string;
  }[];
}

export interface CustomReportDefinition {
  name: string;
  description?: string;
  configuration: CustomReportConfiguration;
  report_type?: string;
  is_public?: boolean;
}

export interface CustomReportResult {
  reportName: string;
  configuration: CustomReportConfiguration;
  results: any[];
  totalCount: number;
  isPreview: boolean;
}

export interface SavedCustomReport {
  id: string;
  name: string;
  description: string;
  configuration: CustomReportConfiguration;
  report_type: string;
  is_public: boolean;
  created_at: string;
  updated_at: string;
}

class CustomReportBuilderService {
  
    /**
   * Get available data sources
   */
  getAvailableDataSources() {
    return [
      {
        id: 'tickets',
        name: 'Tickets',
        description: 'Support tickets and issues',
        icon: 'ticket'
      },
      {
        id: 'users',
        name: 'Users',
        description: 'User accounts and profiles',
        icon: 'users'
      },
      {
        id: 'analytics',
        name: 'Analytics',
        description: 'Performance and usage metrics',
        icon: 'chart'
      },
      {
        id: 'custom',
        name: 'Custom Objects',
        description: 'Custom business objects',
        icon: 'database'
      }
    ];
  }

  /**
   * Get visualization types
   */
  getVisualizationTypes() {
    return [
      {
        id: 'table',
        name: 'Data Table',
        description: 'Tabular view with rows and columns',
        icon: 'table'
      },
      {
        id: 'chart',
        name: 'Charts',
        description: 'Bar charts, line charts, pie charts',
        icon: 'chart',
        chartTypes: ['bar', 'line', 'pie', 'donut', 'area']
      },
      {
        id: 'graph',
        name: 'Graphs',
        description: 'Network graphs and relationships',
        icon: 'graph'
      },
      {
        id: 'summary',
        name: 'Summary Cards',
        description: 'Key metrics and KPI cards',
        icon: 'summary'
      }
    ];
  }

  /**
   * Get available columns for a data source
   */
  getAvailableColumnsForDataSource(dataSource: string) {
    const columnsBySource = {
      tickets: [
        { id: 'id', name: 'Ticket ID', type: 'string' },
        { id: 'title', name: 'Title', type: 'string' },
        { id: 'description', name: 'Description', type: 'text' },
        { id: 'status', name: 'Status', type: 'enum' },
        { id: 'priority', name: 'Priority', type: 'enum' },
        { id: 'category', name: 'Category', type: 'enum' },
        { id: 'assigned_to', name: 'Assigned To', type: 'string' },
        { id: 'created_by', name: 'Created By', type: 'string' },
        { id: 'created_at', name: 'Created Date', type: 'date' },
        { id: 'updated_at', name: 'Updated Date', type: 'date' },
        { id: 'resolved_at', name: 'Resolved Date', type: 'date' },
        { id: 'due_date', name: 'Due Date', type: 'date' },
        { id: 'sla_due_date', name: 'SLA Due Date', type: 'date' },
        { id: 'sla_breached', name: 'SLA Breached', type: 'boolean' },
        { id: 'estimated_hours', name: 'Estimated Hours', type: 'number' },
        { id: 'actual_hours', name: 'Actual Hours', type: 'number' },
        { id: 'resolution', name: 'Resolution', type: 'text' },
        { id: 'tags', name: 'Tags', type: 'array' }
      ],
      users: [
        { id: 'id', name: 'User ID', type: 'string' },
        { id: 'name', name: 'Full Name', type: 'string' },
        { id: 'email', name: 'Email', type: 'string' },
        { id: 'role', name: 'Role', type: 'enum' },
        { id: 'department', name: 'Department', type: 'string' },
        { id: 'created_at', name: 'Created Date', type: 'date' },
        { id: 'last_login', name: 'Last Login', type: 'date' },
        { id: 'active', name: 'Active Status', type: 'boolean' }
      ],
      analytics: [
        { id: 'created_at', name: 'Date', type: 'date' },
        { id: 'status', name: 'Status', type: 'enum' },
        { id: 'priority', name: 'Priority', type: 'enum' },
        { id: 'category', name: 'Category', type: 'string' }
      ],
      custom: [
        { id: 'id', name: 'Object ID', type: 'string' },
        { id: 'title', name: 'Title', type: 'string' },
        { id: 'status', name: 'Status', type: 'string' },
        { id: 'created_at', name: 'Created Date', type: 'date' },
        { id: 'updated_at', name: 'Updated Date', type: 'date' }
      ]
    };

    return columnsBySource[dataSource] || columnsBySource.tickets;
  }

  /**
   * Get filter options for a data source
   */
  getFilterOptionsForDataSource(dataSource: string) {
    const filtersBySource = {
      tickets: {
        statuses: [
          { value: 'open', label: 'Open' },
          { value: 'in_progress', label: 'In Progress' },
          { value: 'resolved', label: 'Resolved' },
          { value: 'closed', label: 'Closed' }
        ],
        priorities: [
          { value: 'critical', label: 'Critical' },
          { value: 'high', label: 'High' },
          { value: 'medium', label: 'Medium' },
          { value: 'low', label: 'Low' }
        ],
        categories: [
          { value: 'bug', label: 'Bug' },
          { value: 'feature', label: 'Feature Request' },
          { value: 'support', label: 'Support' },
          { value: 'question', label: 'Question' }
        ]
      },
      users: {
        roles: [
          { value: 'admin', label: 'Administrator' },
          { value: 'agent', label: 'Support Agent' },
          { value: 'user', label: 'End User' }
        ],
        departments: [
          { value: 'support', label: 'Support' },
          { value: 'sales', label: 'Sales' },
          { value: 'engineering', label: 'Engineering' },
          { value: 'marketing', label: 'Marketing' }
        ],
        active: [
          { value: true, label: 'Active' },
          { value: false, label: 'Inactive' }
        ]
      },
      analytics: {
        categories: [
          { value: 'performance', label: 'Performance' },
          { value: 'usage', label: 'Usage' },
          { value: 'engagement', label: 'Engagement' }
        ]
      },
      custom: {
        types: [
          { value: 'document', label: 'Document' },
          { value: 'task', label: 'Task' },
          { value: 'project', label: 'Project' }
        ]
      }
    };

    return filtersBySource[dataSource] || filtersBySource.tickets;
  }
  async getReportTemplates(): Promise<ReportTemplate[]> {
    try {
      // For now, return hardcoded templates since the backend doesn't have a templates endpoint
      return [
        {
          id: 'ticket-summary',
          name: 'Ticket Summary Report',
          description: 'Overview of all tickets with basic information',
          category: 'Standard',
          report_type: 'summary',
          configuration: {
            columns: ['id', 'title', 'status', 'priority', 'created_at'],
            filters: {},
            sortBy: 'created_at',
            sortOrder: 'DESC',
            limit: 100
          },
          tags: ['tickets', 'summary']
        },
        {
          id: 'high-priority',
          name: 'High Priority Tickets',
          description: 'All high and urgent priority tickets',
          category: 'Priority',
          report_type: 'filtered',
          configuration: {
            columns: ['id', 'title', 'status', 'priority', 'assigned_to', 'created_at'],
            filters: {
              priority: ['high', 'urgent']
            },
            sortBy: 'created_at',
            sortOrder: 'DESC',
            limit: 50
          },
          tags: ['priority', 'urgent']
        },
        {
          id: 'open-tickets',
          name: 'Open Tickets Report',
          description: 'All currently open tickets',
          category: 'Status',
          report_type: 'filtered',
          configuration: {
            columns: ['id', 'title', 'priority', 'assigned_to', 'created_at'],
            filters: {
              status: ['open', 'in_progress']
            },
            sortBy: 'priority',
            sortOrder: 'DESC',
            limit: 100
          },
          tags: ['status', 'open']
        }
      ];
    } catch (error) {
      console.error('Error fetching report templates:', error);
      throw error;
    }
  }

  /**
   * Create a new custom report and execute it
   * Supports enterprise aggregations (COUNT, SUM, AVG, MIN, MAX)
   */
  async createCustomReport(reportDefinition: CustomReportDefinition): Promise<SavedCustomReport> {
    try {
      // Convert our format to the backend's expected format
      const requestData: Record<string, any> = {
        reportName: reportDefinition.name,
        description: reportDefinition.description || '',
        columns: reportDefinition.configuration.columns,
        filters: reportDefinition.configuration.filters || {},
        groupBy: reportDefinition.configuration.groupBy,
        sortBy: reportDefinition.configuration.sortBy || 'created_at',
        sortOrder: reportDefinition.configuration.sortOrder || 'DESC',
        limit: reportDefinition.configuration.limit || 100
      };
      
      // Add enterprise aggregations if present
      if (reportDefinition.configuration.aggregations && reportDefinition.configuration.aggregations.length > 0) {
        requestData.aggregations = reportDefinition.configuration.aggregations;
      }


      const response = await apiClient.request('/api/reports/custom', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestData)
      });


      // Convert backend response to our format
      return {
        id: response.data?.report_id || response.report_id || Date.now().toString(),
        name: response.data?.report_name || requestData.reportName,
        description: response.data?.description || requestData.description,
        configuration: {
          dataSource: reportDefinition.configuration.dataSource || 'tickets',
          visualizationType: reportDefinition.configuration.visualizationType || 'table',
          chartType: reportDefinition.configuration.chartType,
          columns: requestData.columns,
          filters: requestData.filters,
          groupBy: requestData.groupBy,
          sortBy: requestData.sortBy,
          sortOrder: requestData.sortOrder,
          limit: requestData.limit,
          aggregations: reportDefinition.configuration.aggregations
        },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        is_public: reportDefinition.is_public || false,
        report_type: requestData.aggregations ? 'aggregation' : 'custom'
      };
    } catch (error) {
      console.error('❌ Error creating custom report:', error);
      throw error;
    }
  }
  
  /**
   * Execute aggregation query (enterprise analytics)
   */
  async executeAggregation(params: {
    groupBy?: string;
    aggregations: { field: string; function: string; alias?: string }[];
    filters?: Record<string, any>;
    orderBy?: string;
    limit?: number;
  }): Promise<{ results: any[]; total_groups: number }> {
    try {
      
      const response = await apiClient.request('/api/reports/aggregate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(params)
      });
      
      
      return {
        results: response.data?.results || [],
        total_groups: response.data?.total_groups || 0
      };
    } catch (error) {
      console.error('❌ Error executing aggregation:', error);
      throw error;
    }
  }

  /**
   * Get all saved custom reports
   */
  async getCustomReports(): Promise<SavedCustomReport[]> {
    try {
      const response = await apiClient.request('/api/reports/saved', {
        method: 'GET'
      });


      // Convert backend response format to our format
      const reports = response.data?.reports || response.data || response || [];
      return reports.map((report: any) => {
        // Handle configuration - it might be a string or object
        const config = typeof report.configuration === 'string' 
          ? JSON.parse(report.configuration) 
          : (report.configuration || {});
        
        return {
          id: report.id,
          name: report.name,
          description: report.description || '',
          configuration: {
            dataSource: config.dataSource || 'tickets',
            visualizationType: config.visualizationType || 'table',
            chartType: config.chartType,
            columns: config.columns || [],
            filters: config.filters || {},
            groupBy: config.groupBy,
            sortBy: config.sortBy || 'created_at',
            sortOrder: config.sortOrder || 'DESC',
            limit: config.limit || 100,
            aggregations: config.aggregations
          },
          created_at: report.created_at,
          updated_at: report.updated_at,
          is_public: report.is_public || false,
          report_type: report.type || 'custom'
        };
      });
    } catch (error) {
      console.error('❌ Error fetching custom reports:', error);
      throw error;
    }
  }

  /**
   * Update an existing custom report
   */
  async updateCustomReport(reportId: string, reportDefinition: Partial<CustomReportDefinition>): Promise<SavedCustomReport> {
    try {
      const updateData: Record<string, any> = {};
      
      if (reportDefinition.name) {
        updateData.name = reportDefinition.name;
      }
      if (reportDefinition.description !== undefined) {
        updateData.description = reportDefinition.description;
      }
      if (reportDefinition.configuration) {
        updateData.configuration = reportDefinition.configuration;
      }
      if (reportDefinition.is_public !== undefined) {
        updateData.is_public = reportDefinition.is_public;
      }

      const response = await apiClient.request(`/api/reports/saved/${reportId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(updateData)
      });


      const data = response.data || response;
      const config = typeof data.configuration === 'string' 
        ? JSON.parse(data.configuration) 
        : (data.configuration || {});

      return {
        id: data.id,
        name: data.name,
        description: data.description || '',
        configuration: {
          dataSource: config.dataSource || 'tickets',
          visualizationType: config.visualizationType || 'table',
          chartType: config.chartType,
          columns: config.columns || [],
          filters: config.filters || {},
          groupBy: config.groupBy,
          sortBy: config.sortBy,
          sortOrder: config.sortOrder,
          limit: config.limit,
          aggregations: config.aggregations
        },
        created_at: data.created_at,
        updated_at: data.updated_at,
        is_public: data.is_public || false,
        report_type: data.report_type || 'custom'
      };
    } catch (error) {
      console.error('❌ Error updating custom report:', error);
      throw error;
    }
  }

  /**
   * Delete a custom report
   */
  async deleteCustomReport(reportId: string): Promise<void> {
    try {
      const response = await apiClient.request(`/api/reports/saved/${reportId}`, {
        method: 'DELETE'
      });

    } catch (error) {
      console.error('❌ Error deleting custom report:', error);
      throw error;
    }
  }

  /**
   * Duplicate a custom report
   */
  async duplicateCustomReport(reportId: string, newName?: string): Promise<SavedCustomReport> {
    try {
      const response = await apiClient.request(`/api/reports/saved/${reportId}/duplicate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ newName })
      });


      const data = response.data || response;
      const config = typeof data.configuration === 'string' 
        ? JSON.parse(data.configuration) 
        : (data.configuration || {});

      return {
        id: data.id,
        name: data.name,
        description: data.description || '',
        configuration: {
          dataSource: config.dataSource || 'tickets',
          visualizationType: config.visualizationType || 'table',
          chartType: config.chartType,
          columns: config.columns || [],
          filters: config.filters || {},
          groupBy: config.groupBy,
          sortBy: config.sortBy,
          sortOrder: config.sortOrder,
          limit: config.limit,
          aggregations: config.aggregations
        },
        created_at: data.created_at,
        updated_at: data.updated_at,
        is_public: data.is_public || false,
        report_type: data.report_type || 'custom'
      };
    } catch (error) {
      console.error('❌ Error duplicating custom report:', error);
      throw error;
    }
  }

  // =============================================================================
  // ENTERPRISE SHARING SYSTEM
  // =============================================================================

  /**
   * Share report with users or generate shareable link
   */
  async shareReport(reportId: string, options: {
    share_type: 'link' | 'user';
    user_ids?: string[];
    permissions?: 'view' | 'edit';
    expires_in_days?: number;
  }): Promise<{
    report_id: string;
    report_name: string;
    shares: Array<{
      id: string;
      share_url?: string;
      user?: { id: string; name: string; email: string };
      permissions: string;
      expires_at?: string;
    }>;
    is_public: boolean;
  }> {
    try {
      const response = await apiClient.request(`/api/reports/saved/${reportId}/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(options)
      });

      return response.data || response;
    } catch (error) {
      console.error('❌ Error sharing report:', error);
      throw error;
    }
  }

  /**
   * Get all shares for a report
   */
  async getReportShares(reportId: string): Promise<{
    report: { id: string; name: string; is_public: boolean };
    shares: Array<{
      id: string;
      share_type: string;
      permissions: string;
      expires_at?: string;
      share_url?: string;
      user?: { id: string; name: string; email: string };
      shared_by: string;
      created_at: string;
    }>;
    total: number;
  }> {
    try {
      const response = await apiClient.request(`/api/reports/saved/${reportId}/shares`, {
        method: 'GET'
      });

      return response.data || response;
    } catch (error) {
      console.error('❌ Error getting report shares:', error);
      throw error;
    }
  }

  /**
   * Remove a specific share
   */
  async removeShare(reportId: string, shareId: string): Promise<void> {
    try {
      await apiClient.request(`/api/reports/saved/${reportId}/shares/${shareId}`, {
        method: 'DELETE'
      });
    } catch (error) {
      console.error('❌ Error removing share:', error);
      throw error;
    }
  }

  /**
   * Unshare report completely (remove all shares and make private)
   */
  async unshareReport(reportId: string): Promise<void> {
    try {
      await apiClient.request(`/api/reports/saved/${reportId}/unshare`, {
        method: 'POST'
      });
    } catch (error) {
      console.error('❌ Error unsharing report:', error);
      throw error;
    }
  }

  /**
   * Get users that can be shared with (same tenant)
   */
  async getShareableUsers(): Promise<Array<{
    id: string;
    name: string;
    email: string;
    role: string;
  }>> {
    try {
      const response = await apiClient.request('/api/reports/shareable-users', {
        method: 'GET'
      });

      return response.data || response || [];
    } catch (error) {
      console.error('❌ Error getting shareable users:', error);
      throw error;
    }
  }

  /**
   * Access shared report via public token (no auth required)
   */
  async getSharedReport(accessToken: string): Promise<{
    report_id: string;
    name: string;
    description: string;
    configuration: any;
    report_type: string;
    permissions: string;
    expires_at?: string;
  }> {
    try {
      // Use fetch directly without auth headers for public access
      const baseUrl = apiClient.getBaseUrl();
      const response = await fetch(`${baseUrl}/api/reports/shared/${accessToken}`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' }
      });

      if (!response.ok) {
        if (response.status === 410) {
          throw new Error('HTTP 410: This share link has expired');
        }
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      return data.data || data;
    } catch (error) {
      console.error('❌ Error accessing shared report:', error);
      throw error;
    }
  }

  /**
   * Execute shared report via public token (no auth required)
   */
  async executeSharedReport(accessToken: string): Promise<{
    report_name: string;
    description: string;
    results: any[];
    total_records: number;
    is_aggregation: boolean;
    executed_at: string;
  }> {
    try {
      // Use fetch directly without auth headers for public access
      const baseUrl = apiClient.getBaseUrl();
      const response = await fetch(`${baseUrl}/api/reports/shared/${accessToken}/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });

      if (!response.ok) {
        if (response.status === 410) {
          throw new Error('HTTP 410: This share link has expired');
        }
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      return data.data || data;
    } catch (error) {
      console.error('❌ Error executing shared report:', error);
      throw error;
    }
  }

  /**
   * Legacy: Share/unshare a custom report (simple toggle)
   * @deprecated Use shareReport() for enterprise sharing
   */
  async shareCustomReport(reportId: string, isPublic: boolean): Promise<SavedCustomReport> {
    try {
      if (isPublic) {
        // Generate a shareable link
        const response = await this.shareReport(reportId, { share_type: 'link', permissions: 'view' });
        return {
          id: response.report_id,
          name: response.report_name,
          description: '',
          configuration: {} as CustomReportConfiguration,
          created_at: '',
          updated_at: '',
          is_public: true,
          report_type: 'custom'
        };
      } else {
        // Unshare completely
        await this.unshareReport(reportId);
        return {
          id: reportId,
          name: '',
          description: '',
          configuration: {} as CustomReportConfiguration,
          created_at: '',
          updated_at: '',
          is_public: false,
          report_type: 'custom'
        };
      }
    } catch (error) {
      console.error('❌ Error sharing custom report:', error);
      throw error;
    }
  }

  /**
   * Search saved custom reports
   */
  async searchCustomReports(params: {
    search?: string;
    type?: string;
    sortBy?: string;
    sortOrder?: 'ASC' | 'DESC';
    limit?: number;
    offset?: number;
  }): Promise<{ reports: SavedCustomReport[]; total: number }> {
    try {
      const queryParams = new URLSearchParams();
      if (params.search) queryParams.append('search', params.search);
      if (params.type) queryParams.append('type', params.type);
      if (params.sortBy) queryParams.append('sortBy', params.sortBy);
      if (params.sortOrder) queryParams.append('sortOrder', params.sortOrder);
      if (params.limit) queryParams.append('limit', params.limit.toString());
      if (params.offset) queryParams.append('offset', params.offset.toString());

      const url = `/api/reports/saved?${queryParams.toString()}`;
      const response = await apiClient.request(url, { method: 'GET' });


      const data = response.data || response;
      const reports = (data.reports || []).map((report: any) => {
        const config = typeof report.configuration === 'string' 
          ? JSON.parse(report.configuration) 
          : (report.configuration || {});
        
        return {
          id: report.id,
          name: report.name,
          description: report.description || '',
          configuration: {
            dataSource: config.dataSource || 'tickets',
            visualizationType: config.visualizationType || 'table',
            chartType: config.chartType,
            columns: config.columns || [],
            filters: config.filters || {},
            groupBy: config.groupBy,
            sortBy: config.sortBy,
            sortOrder: config.sortOrder,
            limit: config.limit,
            aggregations: config.aggregations
          },
          created_at: report.created_at,
          updated_at: report.updated_at,
          is_public: report.is_public || false,
          report_type: report.report_type || 'custom'
        };
      });

      return {
        reports,
        total: data.total || reports.length
      };
    } catch (error) {
      console.error('❌ Error searching custom reports:', error);
      throw error;
    }
  }

  /**
   * Execute a saved report and get fresh results
   */
  async executeSavedReport(reportId: string): Promise<{
    report_id: string;
    report_name: string;
    description: string;
    results: any[];
    total_records: number;
    is_aggregation: boolean;
    configuration: any;
    executed_at: string;
  }> {
    try {
      const response = await apiClient.request(`/api/reports/saved/${reportId}/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        }
      });


      return response.data || response;
    } catch (error) {
      console.error('❌ Error executing saved report:', error);
      throw error;
    }
  }

  /**
   * Execute a custom report and get results
   */
  async executeCustomReport(reportId: string, isPreview: boolean = false): Promise<CustomReportResult> {
    try {
      // Get the report configuration first
      const reports = await this.getCustomReports();
      const report = reports.find(r => r.id === reportId);
      
      if (!report) {
        throw new Error('Report not found');
      }

      // Execute the report using the same create endpoint with execution
      const requestData = {
        reportName: report.name,
        description: report.description,
        columns: report.configuration.columns,
        filters: report.configuration.filters,
        groupBy: report.configuration.groupBy,
        sortBy: report.configuration.sortBy,
        sortOrder: report.configuration.sortOrder,
        limit: isPreview ? 10 : (report.configuration.limit || 100)
      };


      const response = await apiClient.request('/api/reports/custom', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestData)
      });


      return {
        reportName: report.name,
        configuration: report.configuration,
        results: response.data?.results || response.results || [],
        totalCount: response.data?.total_records || response.total_records || 0,
        isPreview
      };
    } catch (error) {
      console.error('❌ Error executing custom report:', error);
      throw error;
    }
  }

  /**
   * Create and immediately execute a custom report
   */
  async createAndExecuteCustomReport(reportDefinition: CustomReportDefinition, isPreview: boolean = false): Promise<{
    report: SavedCustomReport;
    results: CustomReportResult;
  }> {
    try {
      // Convert our format to the backend's expected format
      const requestData = {
        reportName: reportDefinition.name,
        description: reportDefinition.description || '',
        columns: reportDefinition.configuration.columns,
        filters: reportDefinition.configuration.filters || {},
        groupBy: reportDefinition.configuration.groupBy,
        sortBy: reportDefinition.configuration.sortBy || 'created_at',
        sortOrder: reportDefinition.configuration.sortOrder || 'DESC',
        limit: isPreview ? 10 : (reportDefinition.configuration.limit || 100)
      };


      const response = await apiClient.request('/api/reports/custom', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestData)
      });


      // Create saved report object
      const savedReport: SavedCustomReport = {
        id: response.data?.report_id || response.report_id || Date.now().toString(),
        name: response.data?.report_name || requestData.reportName,
        description: response.data?.description || requestData.description,
        configuration: {
          dataSource: reportDefinition.configuration.dataSource || 'tickets',
          visualizationType: reportDefinition.configuration.visualizationType || 'table',
          chartType: reportDefinition.configuration.chartType,
          columns: requestData.columns,
          filters: requestData.filters,
          groupBy: requestData.groupBy,
          sortBy: requestData.sortBy,
          sortOrder: requestData.sortOrder,
          limit: requestData.limit,
          aggregations: reportDefinition.configuration.aggregations
        },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        is_public: reportDefinition.is_public || false,
        report_type: 'custom'
      };

      // Create results object  
      const results: CustomReportResult = {
        reportName: savedReport.name,
        configuration: savedReport.configuration,
        results: response.data?.results || response.results || [],
        totalCount: response.data?.total_records || response.total_records || 0,
        isPreview
      };

      return {
        report: savedReport,
        results
      };
    } catch (error) {
      console.error('❌ Error creating and executing custom report:', error);
      throw error;
    }
  }

  /**
   * Get saved custom reports
   */
  async getSavedReports(): Promise<SavedCustomReport[]> {
    try {
      const response = await apiClient.request('/api/reports/saved', {
        method: 'GET'
      });
      
      // apiClient.request already extracts data.data, so response is { reports: [...] }
      // Handle various response structures
      const reports = Array.isArray(response) 
        ? response 
        : (response?.reports || response?.data?.reports || response?.data || []);
      
      if (!Array.isArray(reports)) {
        console.warn('getSavedReports: reports is not an array:', reports);
        return [];
      }
      
      return reports.map((report: any) => {
        // Handle configuration - it might be a string or object
        const config = typeof report.configuration === 'string' 
          ? JSON.parse(report.configuration) 
          : (report.configuration || {});
        
        return {
          id: report.id || report.reportId,
          name: report.name || report.reportName,
          description: report.description || '',
          configuration: {
            dataSource: config.dataSource || 'tickets',
            visualizationType: config.visualizationType || 'table',
            columns: config.columns || [],
            filters: config.filters || {},
            sortBy: config.sortBy,
            sortOrder: config.sortOrder,
            limit: config.limit
          },
          created_at: report.created_at || new Date().toISOString(),
          updated_at: report.updated_at || new Date().toISOString(),
          is_public: report.is_public || false,
          report_type: report.type || 'custom'
        };
      });
    } catch (error) {
      console.error('Error fetching saved reports:', error);
      throw error;
    }
  }

  // Get available columns for report building
  getAvailableColumns(): { value: string; label: string; description: string }[] {
    return [
      { value: 'id', label: 'Ticket ID', description: 'Unique ticket identifier' },
      { value: 'title', label: 'Title', description: 'Ticket title/subject' },
      { value: 'description', label: 'Description', description: 'Ticket description' },
      { value: 'status', label: 'Status', description: 'Current ticket status' },
      { value: 'priority', label: 'Priority', description: 'Ticket priority level' },
      { value: 'category', label: 'Category', description: 'Ticket category' },
      { value: 'created_at', label: 'Created Date', description: 'When the ticket was created' },
      { value: 'updated_at', label: 'Updated Date', description: 'Last modification date' },
      { value: 'created_by_name', label: 'Created By', description: 'User who created the ticket' },
      { value: 'assigned_to_name', label: 'Assigned To', description: 'User assigned to the ticket' },
      { value: 'tags', label: 'Tags', description: 'Ticket tags' },
      { value: 'due_date', label: 'Due Date', description: 'Ticket due date' },
      { value: 'sla_due_date', label: 'SLA Due Date', description: 'SLA deadline' },
      { value: 'estimated_hours', label: 'Estimated Hours', description: 'Estimated effort' },
      { value: 'actual_hours', label: 'Actual Hours', description: 'Time spent' }
    ];
  }

  // Get filter options
  getFilterOptions(): { 
    statuses: { value: string; label: string }[],
    priorities: { value: string; label: string }[],
    categories: { value: string; label: string }[]
  } {
    return {
      statuses: [
        { value: 'open', label: 'Open' },
        { value: 'in_progress', label: 'In Progress' },
        { value: 'waiting', label: 'Waiting' },
        { value: 'resolved', label: 'Resolved' },
        { value: 'closed', label: 'Closed' },
        { value: 'cancelled', label: 'Cancelled' }
      ],
      priorities: [
        { value: 'low', label: 'Low' },
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' },
        { value: 'critical', label: 'Critical' }
      ],
      categories: [
        { value: 'General', label: 'General' },
        { value: 'Technical', label: 'Technical' },
        { value: 'Billing', label: 'Billing' },
        { value: 'Infrastructure', label: 'Infrastructure' },
        { value: 'Security', label: 'Security' },
        { value: 'Performance', label: 'Performance' }
      ]
    };
  }
}

export const customReportBuilderService = new CustomReportBuilderService();
export default customReportBuilderService;
