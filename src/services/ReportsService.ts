import { apiClient } from '@/lib/api-client';

export interface DashboardMetrics {
  total_tickets: number;
  open_tickets: number;
  closed_tickets: number;
  cancelled_tickets?: number;
  avg_resolution_hours: number;
  median_resolution_hours?: number | null;
  /** Open, in progress or waiting right now, whatever the range. */
  open_now?: number;
  first_response_compliance_rate?: number | null;
  csat_percent?: number | null;
  csat_responses?: number;
  /** Hours; null until sla-service has evaluated tickets in the range. */
  avg_first_response_hours?: number | null;
  tickets_with_first_response?: number;
  resolution_rate?: number;
  sla_tracked_tickets?: number;
  /** Percent of SLA-tracked tickets that met their targets; null when no ticket in the range has an SLA policy. */
  sla_compliance_rate?: number | null;
}

export interface StatusDistribution {
  status: string;
  count: number;
}

export interface PriorityDistribution {
  priority: string;
  count: number;
}

export interface CategoryDistribution {
  category: string;
  count: number;
}

export interface RecentTicket {
  id: string;
  title: string;
  status: string;
  priority: string;
  category: string;
  created_at: string;
  updated_at: string;
}

export interface DashboardReport {
  dashboard: DashboardMetrics;
  status_distribution: StatusDistribution[];
  priority_distribution: PriorityDistribution[];
  category_distribution: CategoryDistribution[];
  recent_tickets: RecentTicket[];
}

export interface TimeSeriesData {
  period: string;
  tickets_created: number;
  tickets_resolved: number;
  avg_resolution_hours: number;
}

export interface AgentPerformance {
  agent_id: string;
  agent_email: string;
  agent_name: string;
  total_assigned: number;
  resolved_count: number;
  avg_resolution_hours: number;
  resolution_rate: number;
}

export interface SLAPerformance {
  priority: string;
  total_tickets: number;
  within_sla: number;
  sla_compliance_rate: number;
}

export interface AnalyticsReport {
  time_series: TimeSeriesData[];
  agent_performance: AgentPerformance[];
  sla_performance: SLAPerformance[];
}

export interface CustomReportFilter {
  status?: string[];
  priority?: string[];
  category?: string[];
  startDate?: string;
  endDate?: string;
  assignedTo?: string;
}

export interface CustomReportDefinition {
  reportName: string;
  description?: string;
  filters: CustomReportFilter;
  columns: string[];
  groupBy?: string;
  sortBy?: string;
  limit?: number;
}

export interface SavedReport {
  id: string;
  name: string;
  description: string;
  configuration: any; // The report configuration object
  report_type?: string;
  is_public?: boolean;
  created_at: string;
  updated_at: string;
}

export interface ReportTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  report_type: string;
  configuration: any;
  tags: string[];
}

export interface CustomReportResult {
  report_name: string;
  description: string;
  results: any[];
  total_records: number;
}

class ReportsService {
  private baseUrl = '/api/reports';

  /**
   * Get dashboard metrics and summary data
   */
  async getDashboardReport(
    tenantId?: string,
    startDate?: string,
    endDate?: string
  ): Promise<DashboardReport> {
    try {
      const params = new URLSearchParams();
      
      if (startDate) params.append('startDate', startDate);
      if (endDate) params.append('endDate', endDate);
      
      const queryString = params.toString();
      const url = `${this.baseUrl}/dashboard${queryString ? `?${queryString}` : ''}`;
      
      const response = await apiClient.request(url);
      return response;
    } catch (error) {
      console.error('Error fetching dashboard report:', error);
      throw error;
    }
  }

  /**
   * Get detailed analytics with time series data
   */
  async getAnalyticsReport(
    tenantId?: string,
    options: {
      startDate?: string;
      endDate?: string;
      groupBy?: 'hour' | 'day' | 'week' | 'month';
      metrics?: string;
    } = {}
  ): Promise<AnalyticsReport> {
    try {
      const params = new URLSearchParams();
      
      if (options.startDate) params.append('startDate', options.startDate);
      if (options.endDate) params.append('endDate', options.endDate);
      if (options.groupBy) params.append('groupBy', options.groupBy);
      if (options.metrics) params.append('metrics', options.metrics);
      
      const queryString = params.toString();
      const url = `${this.baseUrl}/analytics${queryString ? `?${queryString}` : ''}`;
      
      const response = await apiClient.request(url);
      return response;
    } catch (error) {
      console.error('Error fetching analytics report:', error);
      throw error;
    }
  }

  /**
   * Generate a custom report
   */
  async generateCustomReport(
    tenantId: string,
    reportDefinition: CustomReportDefinition
  ): Promise<CustomReportResult> {
    try {
      const headers = tenantId ? { 'X-Tenant-ID': tenantId } : {};
      
      const response = await apiClient.request(`${this.baseUrl}/custom`, {
        method: 'POST',
        headers,
        body: JSON.stringify(reportDefinition)
      });
      
      return response;
    } catch (error) {
      console.error('Error generating custom report:', error);
      throw error;
    }
  }

  /**
   * Get saved reports for a tenant
   */
  // Get saved reports
  async getSavedReports(tenantId: string): Promise<SavedReport[]> {
    try {
      const response = await apiClient.request(`/api/reports/saved`, {
        method: 'GET',
        headers: { 'x-tenant-id': tenantId }
      });
      // request() already unwrapped {success, data}
      return Array.isArray(response) ? response : (response?.data ?? []);
    } catch (error) {
      console.error('Error fetching saved reports:', error);
      throw error;
    }
  }

  // ========================
  // CUSTOM REPORT BUILDER METHODS
  // ========================

  // Get report templates
  async getReportTemplates(): Promise<ReportTemplate[]> {
    try {
      const response = await apiClient.request('/api/reports/templates', {
        method: 'GET'
      });
      return Array.isArray(response) ? response : (response?.data ?? []);
    } catch (error) {
      console.error('Error fetching report templates:', error);
      throw error;
    }
  }

  // Create custom report (POST /api/reports/custom)
  async createCustomReport(reportData: CustomReportDefinition): Promise<any> {
    try {
      const response = await apiClient.request('/api/reports/custom', {
        method: 'POST',
        body: JSON.stringify(reportData)
      });
      return response;
    } catch (error) {
      console.error('Error creating custom report:', error);
      throw error;
    }
  }

  // Update custom report (saved reports live under /api/reports/saved/:id)
  async updateCustomReport(reportId: string, reportData: Partial<CustomReportDefinition>): Promise<any> {
    try {
      const response = await apiClient.request(`/api/reports/saved/${reportId}`, {
        method: 'PUT',
        body: JSON.stringify(reportData)
      });
      return response;
    } catch (error) {
      console.error('Error updating custom report:', error);
      throw error;
    }
  }

  // Delete custom report
  async deleteCustomReport(reportId: string): Promise<any> {
    try {
      const response = await apiClient.request(`/api/reports/saved/${reportId}`, {
        method: 'DELETE'
      });
      return response;
    } catch (error) {
      console.error('Error deleting custom report:', error);
      throw error;
    }
  }

  // Execute/Preview custom report
  async executeCustomReport(reportId: string, preview: boolean = false): Promise<CustomReportResult> {
    try {
      const response = await apiClient.request(`/api/reports/saved/${reportId}/execute?preview=${preview}`, {
        method: 'POST'
      });
      return response;
    } catch (error) {
      console.error('Error executing custom report:', error);
      throw error;
    }
  }

  /**
   * Export report data
   */
  async exportReport(
    reportId: string,
    tenantId?: string,
    format: 'csv' | 'json' = 'csv'
  ): Promise<Blob | any> {
    try {
      const headers = tenantId ? { 'x-tenant-id': tenantId } : {};
      const params = new URLSearchParams({ format });
      
      // Shared client: base URL, auth + tenant headers and token refresh
      const response = await apiClient.fetchRaw(`/api/reports/export/${reportId}?${params.toString()}`, { headers });
      
      if (!response.ok) {
        throw new Error(`Export failed: ${response.statusText}`);
      }
      
      if (format === 'csv') {
        return await response.blob();
      } else {
        return await response.json();
      }
    } catch (error) {
      console.error('Error exporting report:', error);
      throw error;
    }
  }

  /**
   * Download CSV export
   */
  async downloadCSV(
    reportId: string,
    fileName: string,
    tenantId?: string
  ): Promise<void> {
    try {
      const blob = await this.exportReport(reportId, tenantId, 'csv');
      
      if (blob instanceof Blob) {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName.endsWith('.csv') ? fileName : `${fileName}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
      }
    } catch (error) {
      console.error('Error downloading CSV:', error);
      throw error;
    }
  }



  /**
   * Validate date range
   */
  validateDateRange(startDate: string, endDate: string): boolean {
    const start = new Date(startDate);
    const end = new Date(endDate);
    const now = new Date();
    
    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      throw new Error('Invalid date format');
    }
    
    if (start > end) {
      throw new Error('Start date cannot be after end date');
    }
    
    if (end > now) {
      throw new Error('End date cannot be in the future');
    }
    
    // Limit to 1 year max range for performance
    const oneYear = 365 * 24 * 60 * 60 * 1000;
    if (end.getTime() - start.getTime() > oneYear) {
      throw new Error('Date range cannot exceed 1 year');
    }
    
    return true;
  }

  /**
   * Format data for charts
   */
  formatChartData(
    data: any[],
    xField: string,
    yField: string,
    groupField?: string
  ): any[] {
    if (!Array.isArray(data) || data.length === 0) {
      return [];
    }
    
    return data.map(item => ({
      name: item[xField] || 'Unknown',
      value: item[yField] || 0,
      group: groupField ? item[groupField] : undefined,
      ...item
    }));
  }

  /**
   * Calculate trend percentage
   */
  calculateTrend(current: number, previous: number): number {
    if (previous === 0) return current > 0 ? 100 : 0;
    return Math.round(((current - previous) / previous) * 100);
  }

  /**
   * Get color for status
   */
  getStatusColor(status: string): string {
    const colors: Record<string, string> = {
      'open': '#3b82f6',
      'in_progress': '#f59e0b',
      'resolved': '#10b981',
      'closed': '#6b7280',
      'on_hold': '#8b5cf6',
      'cancelled': '#ef4444'
    };
    
    return colors[status?.toLowerCase()] || '#6b7280';
  }

  /**
   * Get color for priority
   */
  getPriorityColor(priority: string): string {
    const colors: Record<string, string> = {
      'critical': '#ef4444',
      'high': '#f97316',
      'medium': '#eab308',
      'low': '#22c55e'
    };
    
    return colors[priority?.toLowerCase()] || '#6b7280';
  }
}

export const reportsService = new ReportsService();
