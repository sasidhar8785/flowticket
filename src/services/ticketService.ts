import { apiClient } from '@/lib/api-client';
import type { Ticket, CreateTicketData, UpdateTicketData } from '@/types';

export interface TicketFilters {
  page?: number;
  limit?: number;
  status?: string;
  priority?: string;
  category?: string;
  assignee_id?: string;
  created_by?: string;
  search?: string;
  /** Server-side list parameters (GET /api/tickets): see ticket-service lib/ticket-list.js */
  q?: string;
  sort?: string;
  dir?: string;
  assignee?: string;
  tags?: string;
  requester?: string;
  created_from?: string;
  created_to?: string;
  updated_from?: string;
  updated_to?: string;
  due_from?: string;
  due_to?: string;
  created_within?: string;
  updated_within?: string;
  overdue?: string;
  sla_breached?: string;
  has_attachments?: string;
  tz?: string;
  /** Comma list of: stats, ids, categories */
  include?: string;
}

/** Counts of the whole filtered set (not just the page), from `include=stats` */
export interface TicketListStats {
  total: number;
  byStatus: Record<string, number>;
  byPriority: Record<string, number>;
  overdue: number;
  highPriority: number;
  /** Staff only */
  slaBreached?: number;
}

export interface TicketResponse {
  tickets: Ticket[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    hasPrev: boolean;
  };
  /** Present when requested with include=stats */
  stats?: TicketListStats;
  /** include=ids (staff): every matching id, at most 5000 */
  ids?: string[];
  idsTruncated?: boolean;
  /** include=categories: categories in use */
  categories?: string[];
}

// Shapes returned by the ticket-service bulk endpoints (envelope already unwrapped by apiClient)
export interface BulkUpdateResult {
  updatedCount: number;
  updatedTickets: Array<Pick<Ticket, 'id' | 'title' | 'status' | 'priority'>>;
}
export interface BulkDeleteResult {
  deletedCount: number;
  deletedTickets: Array<{ id: string; title: string }>;
}
export interface BulkCommentResult {
  commentedCount: number;
  commentedTickets: Array<{ id: string; title: string }>;
  comment: string;
}

export interface CommentAttachmentRecord {
  id: string;
  name: string;
  mimeType: string;
  size: number;
}

export interface TicketCommentRecord {
  id: string | number;
  ticket_id: string;
  user_id: string;
  content: string;
  author?: string;
  author_email?: string;
  /** Role of the author in this tenant (not sent to customers) */
  author_role?: string;
  /** true = internal note, visible to staff only */
  is_internal?: boolean;
  /** 'email' when the comment arrived by e-mail */
  source?: string | null;
  created_at: string;
  updated_at?: string;
  edited_at?: string | null;
  attachments?: CommentAttachmentRecord[];
}

/** One entry of the ticket history (GET /tickets/:id/activities) */
export interface TicketActivity {
  id: string;
  type: string;
  createdAt: string;
  actor: { id: string; name: string | null; email: string | null } | null;
  source: 'user' | 'workflow' | 'system';
  workflow: { id: string | null; name: string | null } | null;
  field: string | null;
  from: unknown;
  to: unknown;
  comment: { id: number | string | null; excerpt: string | null; isInternal: boolean } | null;
  attachment: { id: string | null; name: string | null; size: number | null; mimeType: string | null } | null;
  changes: Record<string, unknown> | null;
}

export interface TicketActivityPage {
  activities: TicketActivity[];
  pagination: { page: number; limit: number; total: number; totalPages: number; hasNext: boolean; hasPrev: boolean };
}

export class TicketService {
  /**
   * Get all tickets with optional filters and pagination
   */
  static async getTickets(filters: TicketFilters = {}): Promise<TicketResponse> {
    const queryParams = new URLSearchParams();
    
    Object.entries(filters).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        queryParams.append(key, value.toString());
      }
    });
    
    const url = `/api/tickets${queryParams.toString() ? `?${queryParams.toString()}` : ''}`;
    
    const response = await apiClient.request(url);
    
    // Response is already processed by api-client handleResponse
    // It should be the data object: {tickets: [...], pagination: {...}}
    return response;
  }

  /** Every id matching a filter (for "select all matching"); staff only. Resolves { ids, truncated }. */
  static async getMatchingTicketIds(filters: TicketFilters): Promise<{ ids: string[]; truncated: boolean }> {
    const { page: _page, limit: _limit, ...rest } = filters;
    const response = await TicketService.getTickets({ ...rest, page: 1, limit: 1, include: 'ids' });
    return { ids: response.ids ?? [], truncated: Boolean(response.idsTruncated) };
  }

  /** Downloads the tickets matching a filter as CSV (staff only; the server stops at 10,000 rows). */
  static async exportMatchingTickets(filters: TicketFilters): Promise<void> {
    const query = new URLSearchParams();
    Object.entries({ ...filters, format: 'csv' }).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '' && !['page', 'limit', 'include'].includes(key)) query.append(key, String(value));
    });
    const blob = await apiClient.requestBlob(`/api/tickets?${query.toString()}`);
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `tickets_${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
  }

  /**
   * Get a single ticket by ID
   */
  static async getTicket(id: string): Promise<Ticket> {
    const response = await apiClient.request(`/api/tickets/${id}`);
    return response;
  }

  /**
   * Create a new ticket
   */
  static async createTicket(ticketData: CreateTicketData): Promise<Ticket> {
    const response = await apiClient.request('/api/tickets', {
      method: 'POST',
      body: JSON.stringify(ticketData)
    });
    return response;
  }

  /**
   * Update an existing ticket
   */
  static async updateTicket(id: string, updates: UpdateTicketData): Promise<Ticket> {
    const response = await apiClient.request(`/api/tickets/${id}`, {
      method: 'PUT',
      body: JSON.stringify(updates)
    });
    return response;
  }

  /**
   * Delete a ticket
   */
  static async deleteTicket(id: string): Promise<{ message: string }> {
    const response = await apiClient.request(`/api/tickets/${id}`, { method: 'DELETE' });
    return response ?? { message: 'Ticket deleted' };
  }

  /**
   * Get tickets by status (helper method)
   */
  static async getTicketsByStatus(status: string, page = 1, limit = 10): Promise<TicketResponse> {
    return this.getTickets({ status, page, limit });
  }

  /**
   * Get tickets by priority (helper method)
   */
  static async getTicketsByPriority(priority: string, page = 1, limit = 10): Promise<TicketResponse> {
    return this.getTickets({ priority, page, limit });
  }

  /**
   * Get tickets by category (helper method)
   */
  static async getTicketsByCategory(category: string, page = 1, limit = 10): Promise<TicketResponse> {
    return this.getTickets({ category, page, limit });
  }

  /**
   * Search tickets (helper method)
   */
  static async searchTickets(query: string, page = 1, limit = 10): Promise<TicketResponse> {
    return this.getTickets({ search: query, page, limit });
  }

  /**
   * Get tickets assigned to a specific user (helper method)
   */
  static async getAssignedTickets(userId: string, page = 1, limit = 10): Promise<TicketResponse> {
    return this.getTickets({ assignee_id: userId, page, limit });
  }

  /**
   * Get tickets created by a specific user (helper method)
   */
  static async getCreatedTickets(userId: string, page = 1, limit = 10): Promise<TicketResponse> {
    return this.getTickets({ created_by: userId, page, limit });
  }

  // ===== COMMENTS =====

  /**
   * List the comments of a ticket (oldest first)
   */
  static async getComments(ticketId: string): Promise<TicketCommentRecord[]> {
    const response = await apiClient.request(`/api/tickets/${ticketId}/comments`);
    return Array.isArray(response) ? response : [];
  }

  /**
   * Add a comment to a ticket: a public reply, or an internal note (staff only; the server refuses it for customers)
   */
  static async addComment(ticketId: string, content: string, options: { isInternal?: boolean } = {}): Promise<TicketCommentRecord> {
    return apiClient.request(`/api/tickets/${ticketId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content, ...(options.isInternal ? { is_internal: true } : {}) })
    });
  }

  /** Edit the text of a comment (author or admin) */
  static async updateComment(ticketId: string, commentId: string | number, content: string): Promise<TicketCommentRecord> {
    return apiClient.request(`/api/tickets/${ticketId}/comments/${commentId}`, {
      method: 'PUT',
      body: JSON.stringify({ content })
    });
  }

  /** Delete a comment (author or admin) */
  static async deleteComment(ticketId: string, commentId: string | number): Promise<void> {
    await apiClient.request(`/api/tickets/${ticketId}/comments/${commentId}`, { method: 'DELETE' });
  }

  // ===== HISTORY =====

  /** One page of the ticket history, newest first (customers only receive customer-safe events) */
  static async getActivities(ticketId: string, page = 1, limit = 20): Promise<TicketActivityPage> {
    const response = await apiClient.request(`/api/tickets/${ticketId}/activities?page=${page}&limit=${limit}`);
    return {
      activities: Array.isArray(response?.activities) ? response.activities : [],
      pagination: response?.pagination ?? { page, limit, total: 0, totalPages: 0, hasNext: false, hasPrev: false },
    };
  }

  // ===== BULK OPERATIONS =====
  
  /**
   * Bulk update multiple tickets
   */
  static async bulkUpdateTickets(ticketIds: string[], updates: Partial<UpdateTicketData>): Promise<BulkUpdateResult> {
    const response = await apiClient.request('/api/tickets/bulk/update', {
      method: 'PUT',
      body: JSON.stringify({
        ticketIds,
        updates
      })
    });
    return response;
  }

  /**
   * Bulk delete multiple tickets
   */
  static async bulkDeleteTickets(ticketIds: string[]): Promise<BulkDeleteResult> {
    const response = await apiClient.request('/api/tickets/bulk/delete', {
      method: 'DELETE',
      body: JSON.stringify({
        ticketIds
      })
    });
    return response;
  }

  /**
   * Bulk add comment to multiple tickets
   */
  static async bulkAddComment(ticketIds: string[], comment: string): Promise<BulkCommentResult> {
    const response = await apiClient.request('/api/tickets/bulk/comment', {
      method: 'POST',
      body: JSON.stringify({
        ticketIds,
        comment
      })
    });
    return response;
  }

  /**
   * Bulk export tickets to CSV
   */
  static async bulkExportTickets(ticketIds: string[]): Promise<Blob> {
    // CSV export is not a JSON response, so read it as a blob through the shared client
    // (gateway base URL, auth + tenant headers, token refresh)
    const blob = await apiClient.requestBlob('/api/tickets/bulk/export', {
      method: 'POST',
      body: JSON.stringify({ ticketIds })
    });

    // Offer the file to the user
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `tickets_export_${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);

    return blob;
  }

  /**
   * Bulk operations helper - Update status for multiple tickets
   */
  static async bulkUpdateStatus(ticketIds: string[], status: string): Promise<BulkUpdateResult> {
    return this.bulkUpdateTickets(ticketIds, { status });
  }

  /**
   * Bulk operations helper - Update priority for multiple tickets
   */
  static async bulkUpdatePriority(ticketIds: string[], priority: string): Promise<BulkUpdateResult> {
    return this.bulkUpdateTickets(ticketIds, { priority });
  }

  /**
   * Bulk operations helper - Assign multiple tickets
   */
  static async bulkAssignTickets(ticketIds: string[], assigneeId: string): Promise<BulkUpdateResult> {
    return this.bulkUpdateTickets(ticketIds, { assignee_id: assigneeId });
  }
}

export default TicketService;
