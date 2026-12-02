// Notification service for frontend - handles API calls through API Gateway

import { apiClient } from '@/lib/api-client';

export interface CreateNotificationRequest {
  tenantId: string;
  userId: string;
  title: string;
  message: string;
  notificationType: string;
  priority?: number;
  channel?: 'email' | 'sms' | 'in_app' | 'webhook';
  actionUrl?: string;
  actionText?: string;
  sourceEntityType?: string;
  sourceEntityId?: string;
}

export interface NotificationResponse {
  success: boolean;
  notification_id?: string;
  error?: string;
}

export interface GetNotificationsParams {
  tenantId: string;
  userId?: string;
  status?: string;
  type?: string;
  limit?: number;
  offset?: number;
}

class NotificationService {
  // Goes through the shared API client (base URL from VITE_API_BASE_URL, auth + tenant headers, token
  // refresh). Resolves with the raw JSON body ({success, data, ...}) that the notification UI expects.
  private async makeRequest(endpoint: string, options: RequestInit = {}) {
    try {
      const response = await apiClient.fetchRaw(endpoint, options);
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        const message = typeof data.error === 'string' ? data.error : data.error?.message;
        throw new Error(message || data.message || `HTTP error! status: ${response.status}`);
      }

      return data;
    } catch (error) {
      console.error(`API request failed: ${endpoint}`, error);
      throw error;
    }
  }

  // Admin endpoints
  async getAdminDashboard() {
    return this.makeRequest('/api/admin/notifications/dashboard');
  }

  async getAdminSettings() {
    return this.makeRequest('/api/admin/notifications/settings');
  }

  async updateAdminSettings(settings: any) {
    return this.makeRequest('/api/admin/notifications/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings }),
    });
  }

  async getAdminUsers(page = 1, limit = 20) {
    return this.makeRequest(`/api/admin/notifications/users?page=${page}&limit=${limit}`);
  }

  // User endpoints
  async getUserPreferences() {
    return this.makeRequest('/api/user/notifications/preferences');
  }

  async updateUserPreferences(preferences: any) {
    return this.makeRequest('/api/user/notifications/preferences', {
      method: 'PUT',
      body: JSON.stringify(preferences),
    });
  }

  async getUserHistory(page = 1, limit = 20, filters: any = {}) {
    const params = new URLSearchParams({
      page: page.toString(),
      limit: limit.toString(),
      ...filters,
    });
    return this.makeRequest(`/api/user/notifications/history?${params}`);
  }

  async markNotificationAsRead(notificationId: string) {
    return this.makeRequest(`/api/user/notifications/${notificationId}/read`, {
      method: 'PUT',
    });
  }

  // Legacy methods (for compatibility)
  async createNotification(notification: CreateNotificationRequest): Promise<NotificationResponse> {
    return this.makeRequest('/api/notifications', {
      method: 'POST',
      body: JSON.stringify(notification),
    });
  }

  async getNotifications(params: GetNotificationsParams | any = {}) {
    const queryParams = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined) {
        queryParams.append(key, value.toString());
      }
    });
    return this.makeRequest(`/api/notifications?${queryParams}`);
  }

  async markAsRead(notificationId: string) {
    return this.makeRequest(`/api/notifications/${notificationId}/read`, {
      method: 'PUT',
    });
  }

  async dismissNotification(notificationId: string) {
    return this.makeRequest(`/api/notifications/${notificationId}/dismiss`, {
      method: 'PUT',
    });
  }

  async getRules() {
    return this.makeRequest('/api/rules');
  }

  async getTemplates() {
    return this.makeRequest('/api/templates');
  }

  async getAnalytics(params: any = {}) {
    const queryParams = new URLSearchParams(params);
    // notification-service analytics live under /api/analytics/overview (routed to port 3009 by the gateway)
    return this.makeRequest(`/api/analytics/overview?${queryParams}`);
  }

  // Health check
  async healthCheck() {
    return this.makeRequest('/health');
  }
}

export const notificationService = new NotificationService();
export default notificationService;
