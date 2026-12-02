
// Roles stored by the backend (tenant_memberships.role enum). global_admin is never assignable through the API.
export type UserRole = 'global_admin' | 'tenant_admin' | 'agent' | 'viewer';
// Legacy names still accepted/normalised by the services: admin -> tenant_admin, customer -> viewer.
// ('editor' has no backend equivalent and is kept only so old data keeps type-checking.)
export type LegacyUserRole = 'admin' | 'customer' | 'editor';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole | LegacyUserRole;
  avatar?: string;
  tenantId: string;
}

export interface Tenant {
  id: string;
  name: string;
  domain: string;
  logo?: string;
  settings: TenantSettings;
  userRole?: string;
}

export interface TenantSettings {
  primaryColor?: string;
  supportEmail: string;
  ticketCategories: string[];
  priorities: string[];
  slaOptions: SLAOption[];
  users?: User[];
}

export interface SLAOption {
  id: string;
  name: string;
  responseTime: number; // in hours
  resolutionTime: number; // in hours
}

export interface Ticket {
  id: string;
  title: string;
  description: string;
  status: 'open' | 'in_progress' | 'waiting' | 'resolved' | 'closed' | 'cancelled';
  priority: string;
  category: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  assignedTo?: string;
  tenantId: string;
  dueDate?: string;
  slaId?: string;
  customFields?: Record<string, any>;
  // Additional fields from backend (snake_case versions)
  created_at?: string;
  updated_at?: string;
  due_date?: string;
  sla_id?: string;
  created_by?: string;
  assignee_id?: string;
  assigned_to?: string;
  tenant_id?: string;
  created_by_name?: string;
  created_by_email?: string;
  assignee_name?: string;
  assignee_email?: string;
  /** Who really asked, for tickets created from e-mail by people without an account */
  requester_email?: string | null;
  requester_name?: string | null;
  /** Where the ticket came from: 'email', 'webhook', 'slack' ... (empty = created in the app) */
  source?: string | null;
}

export interface CreateTicketData {
  title: string;
  description: string;
  category: string;
  priority?: string;
  assignee_id?: string;
}

export interface UpdateTicketData {
  title?: string;
  description?: string;
  category?: string;
  priority?: string;
  status?: string;
  assignee_id?: string;
}

export interface Comment {
  id: string;
  content: string;
  createdAt: string;
  createdBy: string;
  ticketId: string;
}

export interface DashboardStats {
  totalTickets: number;
  openTickets: number;
  resolvedTickets: number;
  avgResolutionTime: string;
}
