import { apiClient } from '@/lib/api-client';

export interface Board {
  id: string;
  name: string;
  description?: string;
  tenant_id?: string;
  settings?: {
    filter_criteria?: {
      categories?: string[];
      priorities?: string[];
      tags?: string[];
      assignees?: string[];
    };
  };
  created_at?: string;
  updated_at?: string;
  columns: BoardColumn[];
  ticketCount?: number;
  /** The Tickets Board: system board that shows every ticket, cannot be renamed or deleted. */
  isSystem?: boolean;
  /** Filled by hand (tickets are added to it) as opposed to filling itself from the tickets that match its filters. */
  isManual?: boolean;
  /** Tickets whose status no column of the board shows. */
  unplacedCount?: number;
  /** Finished tickets older than this many days are folded away unless "show all" is on. */
  windowDays?: number;
}

export interface BoardColumn {
  id: string;
  name: string;
  position: number;
  board_id?: string;
  wipLimit?: number;
  color?: string;  // Column color for visual coding
  mappedStatus?: string;  // Which ticket status this column represents
  /** Finished tickets folded away (older than the board's window). */
  hiddenCount?: number;
  cards: BoardCard[];
}

export interface BoardCard {
  id: string;
  title: string;
  description?: string;
  column_id?: string;
  position: number;
  ticket_id?: string;
  assignee_id?: string;
  assignee_name?: string;
  priority?: string;
  category?: string;  // For color coding
  tags?: string[];
  due_date?: string;
  /** Ticket status (ticket cards only). */
  status?: string | null;
  sla_due_at?: string | null;
  sla_paused?: boolean;
  sla_breached?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface CreateBoardData {
  name: string;
  description?: string;
  columns?: { name: string; mapped_status?: string; color?: string; wipLimit?: number }[];
  filter_criteria?: {
    categories?: string[];
    priorities?: string[];
    tags?: string[];
    assignees?: string[];
    auto_sync?: boolean;
  };
}

export interface FilterOptions {
  categories: string[];
  priorities: string[];
  tags: string[];
  assignees: { id: string; name: string; email: string }[];
}

export interface StatusDetails {
  statuses: string[];
  statusDetails: Record<string, { label: string; color: string; description: string }>;
}

export interface CreateCardData {
  title: string;
  description?: string;
  board_id?: string;
  column_id: string;
  ticket_id?: string;
  assignee_id?: string | null;
  assignee_name?: string;
  priority?: string;
  due_date?: string | null;
  /** Create a real ticket (status of the column) instead of a board-only card. */
  as_ticket?: boolean;
}

export interface MoveCardData {
  board_id?: string;
  column_id: string;
  position: number;
  /** The card now below the dropped one (stays correct while filters hide other cards). */
  before_card_id?: string | null;
}

/** One ticket in the picker that adds existing tickets to a board you fill by hand. */
export interface PickerTicket {
  id: string;
  title: string;
  status: string;
  priority?: string;
  category?: string | null;
  assignee_id?: string | null;
  assignee_name?: string | null;
  due_date?: string | null;
  /** Already on the board the picker was opened for. */
  onThisBoard: boolean;
  /** Other boards that show it: hand-filled boards it was added to and filter boards it matches. */
  otherBoards: { id: string; name: string; kind: 'custom' | 'filtered' }[];
  /** The column it would land in on this board (null: no column shows its status). */
  landsIn: { id: string; name: string; full: boolean } | null;
}

export interface PickerQuery {
  q?: string;
  /** Comma separated ticket statuses; empty = any. */
  status?: string;
  /** A user id, or "unassigned". */
  assignee?: string;
  limit?: number;
  offset?: number;
}

export interface AssignTicketsResult {
  added: { id: string; column: string }[];
  skipped: { id: string; reason: string; message: string }[];
}

export interface MoveToBoardResult {
  id: string;
  ticket_id?: string;
  board_id?: string;
  column_id?: string;
  status?: string;
  /** What the move did, in plain sentences (ticket cards). */
  notes?: string[];
}

// Cache buster to force fresh data on tenant switch
const getCacheBuster = () => `_t=${Date.now()}`;

export class BoardService {
  private baseUrl = '/api/boards';

  /**
   * Get all boards for the current tenant
   */
  async getBoards(): Promise<{ success: boolean; data: Board[] }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}?${getCacheBuster()}`, {
        method: 'GET'
      });
      // apiClient unwraps the response, wrap it back
      return { success: true, data: (Array.isArray(response) ? response : []) as Board[] };
    } catch (error) {
      console.error('BoardService: Error fetching boards:', error);
      throw error;
    }
  }

  /**
   * Get a specific board by ID
   */
  async getBoard(boardId: string, options: { allDone?: boolean } = {}): Promise<{ success: boolean; data: Board }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}/${boardId}?${options.allDone ? 'done=all&' : ''}${getCacheBuster()}`, {
        method: 'GET'
      });
      // apiClient unwraps the response, wrap it back
      return { success: true, data: response as Board };
    } catch (error) {
      console.error('BoardService: Error fetching board:', error);
      throw error;
    }
  }

  /**
   * Create a new board
   */
  async createBoard(data: CreateBoardData): Promise<{ success: boolean; data: Board }> {
    try {
      const response = await apiClient.request(this.baseUrl, {
        method: 'POST',
        body: JSON.stringify(data)
      });
      // apiClient unwraps the response, so response is the board data directly
      // We need to wrap it back for consistency
      return { success: true, data: response as Board };
    } catch (error) {
      console.error('BoardService: Error creating board:', error);
      throw error;
    }
  }

  /**
   * Update a board
   */
  async updateBoard(boardId: string, data: Partial<CreateBoardData>): Promise<{ success: boolean; data: Board }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}/${boardId}`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
      return response;
    } catch (error) {
      console.error('BoardService: Error updating board:', error);
      throw error;
    }
  }

  /**
   * Delete a board
   */
  async deleteBoard(boardId: string): Promise<{ success: boolean; message: string }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}/${boardId}`, {
        method: 'DELETE'
      });
      return response;
    } catch (error) {
      console.error('BoardService: Error deleting board:', error);
      throw error;
    }
  }

  /**
   * Create a new card
   */
  async createCard(data: CreateCardData): Promise<{ success: boolean; data: BoardCard }> {
    try {
      // Use the board_id and column_id to construct the proper URL
      const { board_id, column_id, ...cardData } = data;
      if (!board_id) {
        throw new Error('board_id is required to create a card');
      }
      const response = await apiClient.request(`${this.baseUrl}/${board_id}/columns/${column_id}/cards`, {
        method: 'POST',
        body: JSON.stringify(cardData)
      });
      // apiClient unwraps the response, wrap it back
      return { success: true, data: response as BoardCard };
    } catch (error) {
      console.error('BoardService: Error creating card:', error);
      throw error;
    }
  }

  /**
   * Update a card
   */
  async updateCard(cardId: string, data: Partial<CreateCardData>): Promise<{ success: boolean; data: BoardCard }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}/cards/${cardId}`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
      // apiClient unwraps the response, wrap it back
      return { success: true, data: response as BoardCard };
    } catch (error) {
      console.error('BoardService: Error updating card:', error);
      throw error;
    }
  }

  /**
   * Move a card to a different column or position
   */
  async moveCard(cardId: string, data: MoveCardData): Promise<{ success: boolean; data: BoardCard }> {
    try {
      const { board_id, ...moveData } = data;
      if (!board_id) {
        throw new Error('board_id is required to move a card');
      }
      const response = await apiClient.request(`${this.baseUrl}/${board_id}/cards/${cardId}/move`, {
        method: 'PATCH',
        body: JSON.stringify(moveData)
      });
      // apiClient unwraps the response, wrap it back
      return { success: true, data: response as BoardCard };
    } catch (error) {
      console.error('BoardService: Error moving card:', error);
      throw error;
    }
  }

  /**
   * Delete a card
   */
  async deleteCard(cardId: string): Promise<{ success: boolean; message: string }> {
    try {
      await apiClient.request(`${this.baseUrl}/cards/${cardId}`, {
        method: 'DELETE'
      });
      // apiClient unwraps the response, wrap it back
      return { success: true, message: 'Card deleted successfully' };
    } catch (error) {
      console.error('BoardService: Error deleting card:', error);
      throw error;
    }
  }

  /**
   * Move a card to a different board
   */
  async moveCardToBoard(cardId: string, targetBoardId: string, targetColumnId: string, sourceBoardId?: string): Promise<{ success: boolean; data: MoveToBoardResult; message: string }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}/cards/${cardId}/move-to-board`, {
        method: 'PATCH',
        body: JSON.stringify({ target_board_id: targetBoardId, target_column_id: targetColumnId, source_board_id: sourceBoardId })
      });
      // apiClient unwraps the response, wrap it back
      return { success: true, data: response as MoveToBoardResult, message: 'Card moved successfully' };
    } catch (error) {
      console.error('BoardService: Error moving card to board:', error);
      throw error;
    }
  }



  /**
   * Get ticket sync status
   */
  async getSyncStatus(): Promise<{ success: boolean; data: { totalTickets: number; syncedTickets: number; unsyncedTickets: number } }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}/sync/status?${getCacheBuster()}`, {
        method: 'GET'
      });
      return { success: true, data: response as { totalTickets: number; syncedTickets: number; unsyncedTickets: number } };
    } catch (error) {
      console.error('BoardService: Error getting sync status:', error);
      throw error;
    }
  }

  /**
   * Sync all tickets to Kanban board
   */
  async syncTickets(): Promise<{ success: boolean; data: { total: number; synced: number; errors: number; boardId: string }; message: string }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}/sync/tickets`, {
        method: 'POST'
      });
      return response as { success: boolean; data: { total: number; synced: number; errors: number; boardId: string }; message: string };
    } catch (error) {
      console.error('BoardService: Error syncing tickets:', error);
      throw error;
    }
  }

  /**
   * Get filter options for board creation (categories, priorities, tags, assignees)
   */
  async getFilterOptions(): Promise<{ success: boolean; data: FilterOptions }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}/filter-options?${getCacheBuster()}`, {
        method: 'GET'
      });
      return { success: true, data: response as FilterOptions };
    } catch (error) {
      console.error('BoardService: Error getting filter options:', error);
      throw error;
    }
  }

  /**
   * Get available ticket statuses with colors
   */
  async getStatuses(): Promise<{ success: boolean; data: StatusDetails }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}/statuses?${getCacheBuster()}`, {
        method: 'GET'
      });
      return { success: true, data: response as StatusDetails };
    } catch (error) {
      console.error('BoardService: Error getting statuses:', error);
      throw error;
    }
  }

  /**
   * Add column to board
   */
  async addColumn(boardId: string, data: { name: string; mapped_status?: string; color?: string; wipLimit?: number }): Promise<{ success: boolean; data: BoardColumn }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}/${boardId}/columns`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
      return { success: true, data: response as BoardColumn };
    } catch (error) {
      console.error('BoardService: Error adding column:', error);
      throw error;
    }
  }

  /**
   * Update column
   */
  async updateColumn(columnId: string, data: { name?: string; color?: string; mapped_status?: string; wipLimit?: number | null }): Promise<{ success: boolean; data: BoardColumn }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}/columns/${columnId}`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
      return { success: true, data: response as BoardColumn };
    } catch (error) {
      console.error('BoardService: Error updating column:', error);
      throw error;
    }
  }

  /**
   * Delete column
   */
  async deleteColumn(columnId: string): Promise<{ success: boolean; message: string }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}/columns/${columnId}`, {
        method: 'DELETE'
      });
      return { success: true, message: 'Column deleted' };
    } catch (error) {
      console.error('BoardService: Error deleting column:', error);
      throw error;
    }
  }

  /**
   * Save the order of the columns (all column ids, left to right)
   */
  async reorderColumns(boardId: string, columnIds: string[]): Promise<{ success: boolean }> {
    await apiClient.request(`${this.baseUrl}/${boardId}/column-order`, {
      method: 'PUT',
      body: JSON.stringify({ columnIds })
    });
    return { success: true };
  }

  /**
   * Assign ticket to board manually
   */
  async assignTicketToBoard(boardId: string, ticketId: string): Promise<{ success: boolean; message: string }> {
    try {
      const response = await apiClient.request(`${this.baseUrl}/${boardId}/assign-ticket`, {
        method: 'POST',
        body: JSON.stringify({ ticketId })
      });
      return { success: true, message: 'Ticket assigned' };
    } catch (error) {
      console.error('BoardService: Error assigning ticket:', error);
      throw error;
    }
  }

  /**
   * Tickets that can be pulled onto a board you fill by hand (search, status and assignee filters)
   */
  async getTicketPicker(boardId: string, query: PickerQuery = {}): Promise<{ tickets: PickerTicket[]; total: number; hasMore: boolean }> {
    const params = new URLSearchParams();
    if (query.q) params.set('q', query.q);
    if (query.status) params.set('status', query.status);
    if (query.assignee) params.set('assignee', query.assignee);
    if (query.limit) params.set('limit', String(query.limit));
    if (query.offset) params.set('offset', String(query.offset));
    params.set('_t', String(Date.now()));
    const response = await apiClient.request(`${this.baseUrl}/${boardId}/ticket-picker?${params.toString()}`, { method: 'GET' });
    return response as { tickets: PickerTicket[]; total: number; hasMore: boolean };
  }

  /**
   * Add several existing tickets to a board you fill by hand; the result says which were not added and why
   */
  async assignTickets(boardId: string, ticketIds: string[]): Promise<AssignTicketsResult> {
    const response = await apiClient.request(`${this.baseUrl}/${boardId}/assign-tickets`, {
      method: 'POST',
      body: JSON.stringify({ ticketIds })
    });
    return response as AssignTicketsResult;
  }

  /**
   * Remove ticket from board
   */
  async removeTicketFromBoard(boardId: string, ticketId: string): Promise<{ success: boolean; message: string }> {
    try {
      await apiClient.request(`${this.baseUrl}/${boardId}/tickets/${ticketId}`, {
        method: 'DELETE'
      });
      return { success: true, message: 'Ticket removed' };
    } catch (error) {
      console.error('BoardService: Error removing ticket:', error);
      throw error;
    }
  }
}

// Export singleton instance
export const boardService = new BoardService();