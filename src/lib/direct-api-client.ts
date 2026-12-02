// Thin compatibility wrapper around the canonical API client (src/lib/api-client.ts).
//
// This class used to bypass the gateway with hand-rolled fetch() calls that sent no x-tenant-id header
// (rejected by the gateway) and did not unwrap the {success, data} envelope consistently.
// Everything now goes through apiClient so base URL, auth, tenant header and token refresh live in one place.
import { apiClient } from './api-client';

export class DirectAPIClient {
  // Transform frontend ticket data to the backend field names
  private static toBackendTicket(data: any, partial: boolean) {
    const assignee = data.assignedTo !== undefined ? data.assignedTo : data.assignee_id;
    const body: Record<string, any> = {};

    if (!partial || data.title) body.title = data.title;
    if (!partial || data.description) body.description = data.description;
    if (!partial || data.category) body.category = data.category;
    if (!partial) body.priority = data.priority || 'medium';
    else if (data.priority) body.priority = data.priority;
    if (partial && data.status) body.status = data.status;
    if (assignee !== undefined || !partial) body.assignee_id = assignee || null;

    return body;
  }

  static async createTicket(data: any) {
    return apiClient.request('/api/tickets', {
      method: 'POST',
      body: JSON.stringify(this.toBackendTicket(data, false))
    });
  }

  static async updateTicket(id: string, data: any) {
    return apiClient.request(`/api/tickets/${id}`, {
      method: 'PUT',
      body: JSON.stringify(this.toBackendTicket(data, true))
    });
  }

  static async deleteTicket(id: string) {
    return apiClient.request(`/api/tickets/${id}`, { method: 'DELETE' });
  }

  static async getTickets(_params?: any) {
    return apiClient.request('/api/tickets', { method: 'GET' });
  }

  static async getTicket(id: string) {
    return apiClient.request(`/api/tickets/${id}`);
  }

  // Resolves with the array of users (the endpoint returns {users, pagination})
  static async getUsers() {
    const result = await apiClient.request('/api/users');
    return Array.isArray(result) ? result : (result?.users ?? []);
  }
}

export default DirectAPIClient;
