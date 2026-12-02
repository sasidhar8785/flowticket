// Legacy {data}/{success,data} wrapper kept for old imports. It delegates to the canonical API client
// (src/lib/api-client.ts) and no longer falls back to invented mock data when a request fails.
import { apiClient } from './api-client';

class ApiClient {
  async get(url: string) {
    const data = await apiClient.request(url);
    return { data };
  }

  async post(url: string, body: any) {
    const data = await apiClient.request(url, { method: 'POST', body: JSON.stringify(body) });
    return { success: true, data };
  }

  async put(url: string, body: any) {
    const data = await apiClient.request(url, { method: 'PUT', body: JSON.stringify(body) });
    return { success: true, data };
  }

  async delete(url: string) {
    const data = await apiClient.request(url, { method: 'DELETE' });
    return { success: true, data };
  }
}

export const api = new ApiClient();
