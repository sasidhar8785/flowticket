// Ticket Service - Replace Supabase calls
import { apiClient } from '@/lib/api-client';

export interface Ticket {
  id?: string;
  title: string;
  description: string;
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  category?: string;
  assignee_id?: string;
  reporter_id?: string;
  tenant_id?: string;
  created_at?: string;
  updated_at?: string;
  due_date?: string;
  tags?: string[];
  custom_fields?: any;
}

export interface TicketComment {
  id?: string;
  ticket_id: string;
  user_id: string;
  content: string;
  is_internal?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface TicketAttachment {
  id?: string;
  ticket_id: string;
  filename: string;
  file_url: string;
  file_size?: number;
  content_type?: string;
  uploaded_by?: string;
  created_at?: string;
}

class TicketServiceClass {
  // NOTE: apiClient.request() already unwraps the backend envelope {success, data}, so the values
  // below are the payloads themselves (e.g. GET /api/tickets resolves with {tickets, pagination}).

  /**
   * Get all tickets
   */
  async getTickets(filters?: any): Promise<Ticket[]> {
    try {
      const queryParams = new URLSearchParams();
      if (filters) {
        Object.keys(filters).forEach(key => {
          if (filters[key] !== undefined && filters[key] !== null) {
            queryParams.append(key, String(filters[key]));
          }
        });
      }
      
      const url = `/api/tickets${queryParams.toString() ? '?' + queryParams.toString() : ''}`;
      const response = await apiClient.request(url);
      return Array.isArray(response) ? response : (response?.tickets ?? []);
    } catch (error) {
      console.error('Error fetching tickets:', error);
      throw error instanceof Error ? error : new Error('Failed to fetch tickets');
    }
  }

  /**
   * Get ticket by ID
   */
  async getTicket(id: string): Promise<Ticket | null> {
    try {
      const response = await apiClient.request(`/api/tickets/${id}`);
      return response || null;
    } catch (error) {
      console.error('Error fetching ticket:', error);
      throw error instanceof Error ? error : new Error('Failed to fetch ticket');
    }
  }

  /**
   * Create a new ticket
   */
  async createTicket(ticket: Omit<Ticket, 'id' | 'created_at' | 'updated_at'>): Promise<Ticket> {
    try {
      return await apiClient.request('/api/tickets', {
        method: 'POST',
        body: JSON.stringify(ticket)
      });
    } catch (error) {
      console.error('Error creating ticket:', error);
      throw error instanceof Error ? error : new Error('Failed to create ticket');
    }
  }

  /**
   * Update a ticket
   */
  async updateTicket(id: string, updates: Partial<Ticket>): Promise<Ticket> {
    try {
      return await apiClient.request(`/api/tickets/${id}`, {
        method: 'PUT',
        body: JSON.stringify(updates)
      });
    } catch (error) {
      console.error('Error updating ticket:', error);
      throw error instanceof Error ? error : new Error('Failed to update ticket');
    }
  }

  /**
   * Delete a ticket
   */
  async deleteTicket(id: string): Promise<void> {
    try {
      await apiClient.request(`/api/tickets/${id}`, {
        method: 'DELETE'
      });
    } catch (error) {
      console.error('Error deleting ticket:', error);
      throw error instanceof Error ? error : new Error('Failed to delete ticket');
    }
  }

  /**
   * Get ticket comments
   */
  async getTicketComments(ticketId: string): Promise<TicketComment[]> {
    try {
      const response = await apiClient.request(`/api/tickets/${ticketId}/comments`);
      return Array.isArray(response) ? response : [];
    } catch (error) {
      console.error('Error fetching ticket comments:', error);
      throw error instanceof Error ? error : new Error('Failed to fetch ticket comments');
    }
  }

  /**
   * Add comment to ticket (the backend only needs the text; the author comes from the token)
   */
  async addTicketComment(ticketId: string, comment: Pick<TicketComment, 'content'> & Partial<TicketComment>): Promise<TicketComment> {
    try {
      return await apiClient.request(`/api/tickets/${ticketId}/comments`, {
        method: 'POST',
        body: JSON.stringify({ content: comment.content })
      });
    } catch (error) {
      console.error('Error adding ticket comment:', error);
      throw error instanceof Error ? error : new Error('Failed to add ticket comment');
    }
  }

  /**
   * Get ticket attachments (served by the files service: GET /api/files/ticket/:ticketId)
   */
  async getTicketAttachments(ticketId: string): Promise<TicketAttachment[]> {
    try {
      const response = await apiClient.request(`/api/files/ticket/${ticketId}`);
      return Array.isArray(response) ? response : (response?.files ?? []);
    } catch (error) {
      console.error('Error fetching ticket attachments:', error);
      throw error instanceof Error ? error : new Error('Failed to fetch ticket attachments');
    }
  }

  /**
   * Upload attachment to ticket (files service: POST /api/files/upload, multipart field `files` + `ticketId`)
   */
  async uploadTicketAttachment(ticketId: string, file: File): Promise<TicketAttachment> {
    try {
      const formData = new FormData();
      formData.append('files', file);
      formData.append('ticketId', ticketId);

      // apiClient skips the JSON content type for FormData and adds auth + tenant headers
      const response = await apiClient.request('/api/files/upload', {
        method: 'POST',
        body: formData
      });

      const uploaded = Array.isArray(response?.files) ? response.files[0] : response;
      return uploaded?.file ?? uploaded;
    } catch (error) {
      console.error('Error uploading ticket attachment:', error);
      throw error instanceof Error ? error : new Error('Failed to upload ticket attachment');
    }
  }

  /**
   * Set custom field value for ticket.
   * ticket-service stores values for a ticket as a whole: POST /tickets/:id/custom-fields replaces them
   * with `fieldValues: [{fieldId, value}]`, so merge the new value into the existing ones first.
   */
  async setTicketCustomField(ticketId: string, fieldId: string, value: any): Promise<void> {
    try {
      const existing = await this.getTicketCustomFields(ticketId);
      const fieldValues = existing
        .filter((entry: any) => entry.field_id !== fieldId)
        .map((entry: any) => ({ fieldId: entry.field_id, value: entry.value }));
      fieldValues.push({ fieldId, value });

      await apiClient.request(`/api/tickets/${ticketId}/custom-fields`, {
        method: 'POST',
        body: JSON.stringify({ fieldValues })
      });
    } catch (error) {
      console.error('Error setting ticket custom field:', error);
      throw error instanceof Error ? error : new Error('Failed to set ticket custom field');
    }
  }

  /**
   * Get custom field values for ticket
   */
  async getTicketCustomFields(ticketId: string): Promise<any[]> {
    try {
      const response = await apiClient.request(`/api/tickets/${ticketId}/custom-fields`);
      return Array.isArray(response) ? response : [];
    } catch (error) {
      console.error('Error fetching ticket custom fields:', error);
      throw error instanceof Error ? error : new Error('Failed to fetch ticket custom fields');
    }
  }

  /**
   * Search tickets (GET /api/tickets supports a `search` filter; there is no /tickets/search route)
   */
  async searchTickets(query: string): Promise<Ticket[]> {
    return this.getTickets({ search: query });
  }

  /**
   * Get tickets by status
   */
  async getTicketsByStatus(status: string): Promise<Ticket[]> {
    return this.getTickets({ status });
  }

  /**
   * Get tickets by priority
   */
  async getTicketsByPriority(priority: string): Promise<Ticket[]> {
    return this.getTickets({ priority });
  }

  /**
   * Get tickets by assignee
   */
  async getTicketsByAssignee(assigneeId: string): Promise<Ticket[]> {
    return this.getTickets({ assignee_id: assigneeId });
  }

  /**
   * Get recent tickets (the list endpoint is already ordered newest first)
   */
  async getRecentTickets(limit: number = 10): Promise<Ticket[]> {
    return this.getTickets({ limit });
  }
}

export const ticketService = new TicketServiceClass();
export default ticketService;
