// Auth Service - Replace Supabase authentication calls
import { apiClient } from '@/lib/api-client';

export interface AuthUser {
  id: string;
  email: string;
  name?: string;
  role?: string;
  avatar_url?: string;
  email_verified?: boolean;
  created_at?: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface SignupRequest {
  email: string;
  password: string;
  name?: string;
  tenant_id?: string;
}

export interface ResetPasswordRequest {
  email: string;
}

export interface AuthSession {
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
  user: AuthUser;
}

class AuthServiceClass {
  private currentSession: AuthSession | null = null;

  /**
   * Login with email and password
   */
  async signInWithPassword(credentials: LoginRequest): Promise<{ user: AuthUser; session: AuthSession }> {
    try {
      const response = await apiClient.request('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(credentials)
      });

      this.currentSession = response.data.session;
      this.storeSession(response.data.session);

      return {
        user: response.data.user,
        session: response.data.session
      };
    } catch (error) {
      console.error('Error signing in:', error);
      throw new Error('Failed to sign in');
    }
  }

  /**
   * Sign up new user
   */
  async signUp(userData: SignupRequest): Promise<{ user: AuthUser; session?: AuthSession }> {
    try {
      const response = await apiClient.request('/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify(userData)
      });

      if (response.data.session) {
        this.currentSession = response.data.session;
        this.storeSession(response.data.session);
      }

      return {
        user: response.data.user,
        session: response.data.session
      };
    } catch (error) {
      console.error('Error signing up:', error);
      throw new Error('Failed to sign up');
    }
  }

  /**
   * Sign out current user
   */
  async signOut(): Promise<void> {
    try {
      await apiClient.request('/api/auth/logout', {
        method: 'POST'
      });
    } catch (error) {
      console.error('Error signing out:', error);
    } finally {
      this.currentSession = null;
      this.clearSession();
    }
  }

  /**
   * Get current session
   */
  async getSession(): Promise<{ session: AuthSession | null; error?: any }> {
    try {
      // Try to get from memory first
      if (this.currentSession) {
        return { session: this.currentSession };
      }

      // Try to restore from storage
      const storedSession = this.getStoredSession();
      if (storedSession) {
        // Validate session with server
        const response = await apiClient.request('/api/auth/session');
        if (response.data.valid) {
          this.currentSession = storedSession;
          return { session: storedSession };
        } else {
          this.clearSession();
        }
      }

      return { session: null };
    } catch (error) {
      console.error('Error getting session:', error);
      return { session: null, error };
    }
  }

  /**
   * Get current user
   */
  async getUser(): Promise<{ user: AuthUser | null; error?: any }> {
    try {
      const response = await apiClient.request('/api/auth/user');
      return { user: response.data };
    } catch (error) {
      console.error('Error getting user:', error);
      return { user: null, error };
    }
  }

  /**
   * Refresh session token
   */
  async refreshSession(): Promise<{ session: AuthSession | null; error?: any }> {
    try {
      const response = await apiClient.request('/api/auth/refresh', {
        method: 'POST'
      });

      this.currentSession = response.data.session;
      this.storeSession(response.data.session);

      return { session: response.data.session };
    } catch (error) {
      console.error('Error refreshing session:', error);
      this.clearSession();
      return { session: null, error };
    }
  }

  /**
   * Reset password
   */
  async resetPasswordForEmail(email: string): Promise<void> {
    try {
      await apiClient.request('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ email })
      });
    } catch (error) {
      console.error('Error resetting password:', error);
      throw new Error('Failed to reset password');
    }
  }

  /**
   * Subscribe to auth state changes
   */
  onAuthStateChange(callback: (event: string, session: AuthSession | null) => void): { unsubscribe: () => void } {
    // For microservices, we'll implement a simple polling mechanism
    // In a real implementation, you might use WebSockets or Server-Sent Events
    const checkAuthState = async () => {
      try {
        const { session } = await this.getSession();
        if (session && !this.currentSession) {
          callback('SIGNED_IN', session);
        } else if (!session && this.currentSession) {
          callback('SIGNED_OUT', null);
        }
      } catch (error) {
        console.error('Error checking auth state:', error);
      }
    };

    // Check every 30 seconds
    const intervalId = setInterval(checkAuthState, 30000);

    return {
      unsubscribe: () => {
        if (intervalId) {
          clearInterval(intervalId);
        }
      }
    };
  }

  /**
   * Store session in localStorage
   */
  private storeSession(session: AuthSession): void {
    try {
      localStorage.setItem('auth_session', JSON.stringify(session));
      localStorage.setItem('auth_token', session.access_token);
    } catch (error) {
      console.error('Error storing session:', error);
    }
  }

  /**
   * Get stored session from localStorage
   */
  private getStoredSession(): AuthSession | null {
    try {
      const stored = localStorage.getItem('auth_session');
      return stored ? JSON.parse(stored) : null;
    } catch (error) {
      console.error('Error getting stored session:', error);
      return null;
    }
  }

  /**
   * Clear stored session
   */
  private clearSession(): void {
    try {
      localStorage.removeItem('auth_session');
      localStorage.removeItem('auth_token');
    } catch (error) {
      console.error('Error clearing session:', error);
    }
  }
}

export const authService = new AuthServiceClass();
export default authService;

// Backward compatibility for existing Supabase code
export const supabaseAuth = {
  signInWithPassword: (credentials: any) => authService.signInWithPassword(credentials),
  signUp: (userData: any) => authService.signUp(userData),
  signOut: () => authService.signOut(),
  getSession: () => authService.getSession(),
  getUser: () => authService.getUser(),
  onAuthStateChange: (callback: any) => authService.onAuthStateChange(callback),
  resetPasswordForEmail: (email: string) => authService.resetPasswordForEmail(email)
};
