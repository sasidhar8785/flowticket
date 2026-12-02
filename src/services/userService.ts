import { apiClient } from '@/lib/api-client';

export interface User {
  id: string;
  name: string;
  email: string;
  is_active: boolean;
  email_verified: boolean;
  created_at: string;
  role?: string;
  membership_active?: boolean;
  tenant_id?: string;
  tenant_name?: string;
}

export interface UpdateUserRoleData {
  role: string;
}

export interface UpdateUserStatusData {
  is_active: boolean;
}

export interface UpdateProfileData {
  name?: string;
  email?: string;
}

export class UserService {
  /**
   * Get all users of the current tenant (admin roles only).
   * GET /api/users resolves with {users: [...], pagination: {...}} once apiClient unwrapped the envelope.
   */
  static async getUsers(params: { page?: number; limit?: number; search?: string; role?: string; status?: string } = {}): Promise<User[]> {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') query.append(key, String(value));
    });
    const response = await apiClient.request(`/api/users${query.toString() ? `?${query.toString()}` : ''}`);
    return Array.isArray(response) ? response : (response?.users ?? []);
  }

  /**
   * Get a single user by ID
   */
  static async getUser(id: string): Promise<User> {
    return apiClient.request(`/api/users/${id}`);
  }

  /**
   * Update user role (user-service: PUT /users/:id accepts {role})
   */
  static async updateUserRole(id: string, roleData: UpdateUserRoleData): Promise<User> {
    return apiClient.request(`/api/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(roleData),
    });
  }

  /**
   * Update user status (activate/deactivate) (user-service: PUT /users/:id accepts {is_active})
   */
  static async updateUserStatus(id: string, statusData: UpdateUserStatusData): Promise<User> {
    return apiClient.request(`/api/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(statusData),
    });
  }

  /**
   * Get current user profile (GET /users/me)
   */
  static async getProfile(): Promise<User> {
    return apiClient.request('/api/users/me');
  }

  /**
   * Update current user profile (PUT /users/me; changing email needs `currentPassword`)
   */
  static async updateProfile(profileData: UpdateProfileData & { currentPassword?: string; newPassword?: string }): Promise<User> {
    return apiClient.request('/api/users/me', {
      method: 'PUT',
      body: JSON.stringify(profileData),
    });
  }

  /**
   * Get users by role (helper method)
   */
  static async getUsersByRole(role: string): Promise<User[]> {
    const users = await this.getUsers();
    return users.filter(user => user.role === role);
  }

  /**
   * Get active users (helper method)
   */
  static async getActiveUsers(): Promise<User[]> {
    const users = await this.getUsers();
    return users.filter(user => user.is_active && user.membership_active);
  }

  /**
   * Get admins (helper method)
   */
  static async getAdmins(): Promise<User[]> {
    return this.getUsersByRole('admin');
  }

  /**
   * Get agents (helper method)
   */
  static async getAgents(): Promise<User[]> {
    return this.getUsersByRole('agent');
  }

  /**
   * Get customers (helper method)
   */
  static async getCustomers(): Promise<User[]> {
    return this.getUsersByRole('customer');
  }
}

export default UserService;
