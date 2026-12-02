import { apiClient } from '@/lib/api-client';

export interface DashboardStats {
  totalTickets: number;
  openTickets: number;
  closedTickets: number;
  averageResolutionTime: number;
}

export interface RecentTicket {
  id: string;
  title: string;
  status: string;
  priority: string;
  category: string;
  created_at: string;
  created_by_name?: string;
  assignee_name?: string;
}

export interface StatusDistribution {
  name: string;
  count: number;
}

export interface PriorityDistribution {
  name: string;
  count: number;
}

export interface CategoryDistribution {
  name: string;
  count: number;
}

export interface TicketActivity {
  date: string;
  tickets_created: number;
}

// Cache buster to force fresh data on tenant switch
const getCacheBuster = () => `_t=${Date.now()}`;

export class DashboardService {
  /**
   * Get dashboard statistics (total, open, closed tickets, avg resolution time)
   */
  static async getDashboardStats(): Promise<DashboardStats> {
    const response = await apiClient.request(`/api/dashboard/stats?${getCacheBuster()}`);
    
    // Extract the summary data from the API response structure
    const apiData = response.data || response;
    const summary = apiData.summary || {};
    
    return {
      totalTickets: summary.totalTickets || 0,
      openTickets: summary.openTickets || 0,
      closedTickets: summary.closedTickets || 0,
      averageResolutionTime: summary.averageResolutionHours || 0
    };
  }

  /**
   * Get recent tickets
   */
  static async getRecentTickets(limit = 5): Promise<RecentTicket[]> {
    const response = await apiClient.request(`/api/dashboard/recent-tickets?limit=${limit}&${getCacheBuster()}`);
    const apiData = response.data || response;
    return apiData.data || apiData || [];
  }

  /**
   * Get tickets distribution by status
   */
  static async getTicketsByStatus(): Promise<StatusDistribution[]> {
    const response = await apiClient.request(`/api/dashboard/tickets-by-status?${getCacheBuster()}`);
    const apiData = response.data || response;
    return apiData.data || apiData || [];
  }

  /**
   * Get tickets distribution by priority
   */
  static async getTicketsByPriority(): Promise<PriorityDistribution[]> {
    const response = await apiClient.request(`/api/dashboard/tickets-by-priority?${getCacheBuster()}`);
    const apiData = response.data || response;
    return apiData.data || apiData || [];
  }

  /**
   * Get tickets distribution by category
   */
  static async getTicketsByCategory(): Promise<CategoryDistribution[]> {
    const response = await apiClient.request(`/api/dashboard/tickets-by-category?${getCacheBuster()}`);
    const apiData = response.data || response;
    return apiData.data || apiData || [];
  }

  /**
   * Get ticket activity timeline
   */
  static async getTicketActivity(days = 7): Promise<TicketActivity[]> {
    const response = await apiClient.request(`/api/dashboard/ticket-activity?days=${days}&${getCacheBuster()}`);
    const apiData = response.data || response;
    return apiData.data || apiData || [];
  }

  /**
   * Get all dashboard data in a single call (helper method)
   */
  static async getAllDashboardData() {
    try {
      const [
        stats,
        recentTickets,
        statusData,
        priorityData,
        categoryData,
        activityData
      ] = await Promise.all([
        this.getDashboardStats(),
        this.getRecentTickets(5),
        this.getTicketsByStatus(),
        this.getTicketsByPriority(),
        this.getTicketsByCategory(),
        this.getTicketActivity(7)
      ]);

      return {
        stats,
        recentTickets,
        statusData,
        priorityData,
        categoryData,
        activityData
      };
    } catch (error) {
      console.error('Error fetching dashboard data:', error);
      throw error;
    }
  }
}

export default DashboardService;
