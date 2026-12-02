import { apiClient } from '../lib/api-client';

export interface DashboardMetrics {
  totalTickets: number;
  resolvedTickets: number;
  resolutionRate: number;
  avgResolutionTime: number;
  medianResolutionTime?: number;
  slaCompliance: number;
  firstResponseCompliance?: number;
  avgFirstResponseHours?: number | null;
  csatPercent?: number | null;
  openNow?: number;
  activeUsers: number;
  period: string;
  periodLabel?: string;
  lastUpdated: string;
}

export interface TrendData {
  date: string;
  created: number;
  resolved: number;
  open: number;
  urgent: number;
}

export interface TicketAnalytics {
  priorityDistribution: Array<{ priority: string; count: number }>;
  statusDistribution: Array<{ status: string; count: number }>;
  categoryDistribution: Array<{ category: string; count: number }>;
  resolutionTimeByPriority: Array<{ priority: string; avgHours: number; count: number }>;
  period: string;
}

export interface SLAMetrics {
  complianceByPriority: Array<{
    priority: string;
    total: number;
    met: number;
    breached: number;
    compliance: number;
    avgMarginHours?: number;
  }>;
  trends: Array<{
    date: string;
    total: number;
    met: number;
    breached: number;
    compliance: number;
  }>;
  period: string;
}

export interface UserProductivity {
  users: Array<{
    userId: string;
    userName: string;
    userEmail: string;
    ticketsHandled: number;
    ticketsResolved: number;
    resolutionRate: number;
    avgResolutionHours?: number;
    slaCompliance: number;
    slaMet: number;
    slaTotal: number;
  }>;
  period: string;
  totalUsers: number;
}

class AnalyticsProService {
  /**
   * Get Enterprise Dashboard KPI metrics
   */
  async getDashboardMetrics(period: string = '30d'): Promise<DashboardMetrics> {
    try {
      const data = await apiClient.request(`/api/analytics-pro/dashboard?period=${period}`, {
        method: 'GET'
      });

      return data;
    } catch (error: any) {
      console.error('❌ AnalyticsProService: Error fetching dashboard metrics:', error);
      throw error;
    }
  }

  /**
   * Get Enterprise Trend Analysis data
   */
  async getTrendData(period: string = '30d'): Promise<{ trends: TrendData[]; period: string; totalDataPoints: number }> {
    try {
      const data = await apiClient.request(`/api/analytics-pro/trends?period=${period}`, {
        method: 'GET'
      });

      return data;
    } catch (error: any) {
      console.error('❌ AnalyticsProService: Error fetching trend data:', error);
      throw error;
    }
  }

  /**
   * Get Enterprise Ticket Analytics
   */
  async getTicketAnalytics(period: string = '30d'): Promise<TicketAnalytics> {
    try {
      const data = await apiClient.request(`/api/analytics-pro/tickets?period=${period}`, {
        method: 'GET'
      });

      return data;
    } catch (error: any) {
      console.error('❌ AnalyticsProService: Error fetching ticket analytics:', error);
      throw error;
    }
  }

  /**
   * Get Enterprise SLA Performance Metrics
   */
  async getSLAMetrics(period: string = '30d'): Promise<SLAMetrics> {
    try {
      const data = await apiClient.request(`/api/analytics-pro/sla?period=${period}`, {
        method: 'GET'
      });

      return data;
    } catch (error: any) {
      console.error('❌ AnalyticsProService: Error fetching SLA metrics:', error);
      throw error;
    }
  }

  /**
   * Get Enterprise User Productivity Metrics
   */
  async getUserProductivity(period: string = '30d'): Promise<UserProductivity> {
    try {
      const data = await apiClient.request(`/api/analytics-pro/productivity?period=${period}`, {
        method: 'GET'
      });

      return data;
    } catch (error: any) {
      console.error('❌ AnalyticsProService: Error fetching user productivity:', error);
      throw error;
    }
  }

  /**
   * Get comprehensive analytics summary for executive dashboard
   */
  async getExecutiveSummary(period: string = '30d') {
    try {
      const [dashboard, trends, tickets, sla, productivity] = await Promise.all([
        this.getDashboardMetrics(period),
        this.getTrendData(period),
        this.getTicketAnalytics(period),
        this.getSLAMetrics(period),
        this.getUserProductivity(period)
      ]);


      return {
        dashboard,
        trends,
        tickets,
        sla,
        productivity,
        generatedAt: new Date().toISOString()
      };
    } catch (error: any) {
      console.error('❌ AnalyticsProService: Error fetching executive summary:', error);
      throw error;
    }
  }
}

// Export singleton instance
export const analyticsProService = new AnalyticsProService();
export default analyticsProService;
