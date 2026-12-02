/**
 * Ticket-Board Sync Helper
 * Provides bidirectional synchronization between tickets and Kanban board cards
 * 
 * Status Mapping:
 * - open     → To Do (position 0)
 * - in_progress → In Progress (position 1)
 * - review   → Review (position 2)  
 * - resolved → Done (position 3)
 * - closed   → Done (position 3)
 */

import { pool } from '../microservices/shared/database.js';

// Status to column mapping (column names must match board columns)
const STATUS_TO_COLUMN = {
  'open': 'To Do',
  'new': 'To Do',
  'in_progress': 'In Progress',
  'pending': 'In Progress',
  'review': 'Review',
  'waiting': 'Review',
  'resolved': 'Done',
  'closed': 'Done',
  'completed': 'Done'
};

// Column to status mapping (for when card is moved)
const COLUMN_TO_STATUS = {
  'To Do': 'open',
  'Backlog': 'open',
  'In Progress': 'in_progress',
  'Working': 'in_progress',
  'Review': 'review',
  'Pending Review': 'review',
  'Done': 'resolved',
  'Completed': 'closed',
  'Closed': 'closed'
};

// Default board name for ticket tracking
const TICKETS_BOARD_NAME = 'Tickets Board';

class TicketBoardSync {
  
  /**
   * Get or create the default Tickets Board for a tenant
   */
  async getOrCreateTicketsBoard(tenantId, userId) {
    try {
      // Check if Tickets Board exists
      let boardResult = await pool.query(`
        SELECT id FROM boards 
        WHERE tenant_id = $1 AND name = $2
        LIMIT 1
      `, [tenantId, TICKETS_BOARD_NAME]);

      if (boardResult.rows.length > 0) {
        return boardResult.rows[0].id;
      }

      // Create the Tickets Board with standard columns
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const newBoard = await client.query(`
          INSERT INTO boards (name, description, tenant_id, created_by, updated_by)
          VALUES ($1, $2, $3, $4, $5)
          RETURNING id
        `, [TICKETS_BOARD_NAME, 'Automatically synchronized with tickets', tenantId, userId, userId]);

        const boardId = newBoard.rows[0].id;

        // Create columns matching ticket statuses
        // mapped_status decides which tickets a column shows (and which status a card dropped on it gets);
        // without it every column defaulted to 'open' and every open ticket appeared four times.
        const columns = [
          { name: 'To Do', position: 0, wip_limit: null, mapped_status: 'open', color: '#6B7280' },
          { name: 'In Progress', position: 1, wip_limit: null, mapped_status: 'in_progress', color: '#3B82F6' },
          { name: 'Waiting', position: 2, wip_limit: null, mapped_status: 'waiting', color: '#F59E0B' },
          { name: 'Done', position: 3, wip_limit: null, mapped_status: 'resolved', color: '#10B981' }
        ];

        for (const col of columns) {
          await client.query(`
            INSERT INTO board_columns (board_id, name, position, wip_limit, mapped_status, color)
            VALUES ($1, $2, $3, $4, $5, $6)
          `, [boardId, col.name, col.position, col.wip_limit, col.mapped_status, col.color]);
        }

        await client.query('COMMIT');
        console.log(`📋 Created Tickets Board for tenant ${tenantId}`);
        return boardId;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('Error getting/creating Tickets Board:', error);
      throw error;
    }
  }

  /**
   * Get column ID for a given status
   */
  async getColumnForStatus(boardId, status) {
    const columnName = STATUS_TO_COLUMN[status] || STATUS_TO_COLUMN['open'];
    
    const result = await pool.query(`
      SELECT id FROM board_columns 
      WHERE board_id = $1 AND LOWER(name) = LOWER($2)
      LIMIT 1
    `, [boardId, columnName]);

    if (result.rows.length === 0) {
      // Fallback to first column
      const fallback = await pool.query(`
        SELECT id FROM board_columns 
        WHERE board_id = $1 
        ORDER BY position ASC
        LIMIT 1
      `, [boardId]);
      return fallback.rows[0]?.id;
    }

    return result.rows[0].id;
  }

  /**
   * Create a board card when a ticket is created
   */
  async onTicketCreated(ticket, tenantId, userId) {
    try {
      const boardId = await this.getOrCreateTicketsBoard(tenantId, userId);
      const columnId = await this.getColumnForStatus(boardId, ticket.status || 'open');

      if (!columnId) {
        console.error('Could not find column for ticket status');
        return null;
      }

      // Get next position in column
      const posResult = await pool.query(`
        SELECT COALESCE(MAX(position), -1) + 1 as next_pos
        FROM board_cards WHERE column_id = $1
      `, [columnId]);
      const position = posResult.rows[0].next_pos;

      // Create the card linked to the ticket
      const cardResult = await pool.query(`
        INSERT INTO board_cards (
          board_id, column_id, title, description, 
          assignee_id, priority, ticket_id, position
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
      `, [
        boardId,
        columnId,
        ticket.title,
        ticket.description?.substring(0, 500), // Truncate description
        ticket.assigned_to || ticket.assignee_id,
        ticket.priority,
        ticket.id,
        position
      ]);

      console.log(`🔗 Created board card for ticket ${ticket.id}`);
      return cardResult.rows[0];
    } catch (error) {
      console.error('Error creating board card for ticket:', error);
      // Don't throw - this is a side effect, shouldn't fail ticket creation
      return null;
    }
  }

  /**
   * Update board card when ticket status changes
   */
  async onTicketStatusChanged(ticketId, newStatus, tenantId) {
    try {
      // Find the card linked to this ticket
      const cardResult = await pool.query(`
        SELECT bc.id, bc.board_id, bc.column_id
        FROM board_cards bc
        JOIN boards b ON bc.board_id = b.id
        WHERE bc.ticket_id = $1 AND b.tenant_id = $2
        LIMIT 1
      `, [ticketId, tenantId]);

      if (cardResult.rows.length === 0) {
        console.log(`No board card found for ticket ${ticketId}`);
        return null;
      }

      const card = cardResult.rows[0];
      const newColumnId = await this.getColumnForStatus(card.board_id, newStatus);

      if (!newColumnId || newColumnId === card.column_id) {
        // Same column, no move needed
        return null;
      }

      // Get next position in target column
      const posResult = await pool.query(`
        SELECT COALESCE(MAX(position), -1) + 1 as next_pos
        FROM board_cards WHERE column_id = $1
      `, [newColumnId]);
      const position = posResult.rows[0].next_pos;

      // Move the card
      await pool.query(`
        UPDATE board_cards 
        SET column_id = $1, position = $2, updated_at = NOW()
        WHERE id = $3
      `, [newColumnId, position, card.id]);

      console.log(`🔄 Moved card ${card.id} for ticket ${ticketId} to column for status: ${newStatus}`);
      return { cardId: card.id, newColumnId };
    } catch (error) {
      console.error('Error updating board card for ticket status change:', error);
      return null;
    }
  }

  /**
   * Update board card when ticket is updated (title, description, assignee, priority)
   */
  async onTicketUpdated(ticket, tenantId) {
    try {
      const result = await pool.query(`
        UPDATE board_cards bc
        SET 
          title = $1,
          description = $2,
          assignee_id = $3,
          priority = $4,
          updated_at = NOW()
        FROM boards b
        WHERE bc.ticket_id = $5 
          AND bc.board_id = b.id 
          AND b.tenant_id = $6
        RETURNING bc.*
      `, [
        ticket.title,
        ticket.description?.substring(0, 500),
        ticket.assigned_to || ticket.assignee_id,
        ticket.priority,
        ticket.id,
        tenantId
      ]);

      if (result.rows.length > 0) {
        console.log(`✏️ Updated board card for ticket ${ticket.id}`);
      }
      return result.rows[0] || null;
    } catch (error) {
      console.error('Error updating board card:', error);
      return null;
    }
  }

  /**
   * Delete board card when ticket is deleted
   */
  async onTicketDeleted(ticketId, tenantId) {
    try {
      const result = await pool.query(`
        DELETE FROM board_cards bc
        USING boards b
        WHERE bc.ticket_id = $1 
          AND bc.board_id = b.id 
          AND b.tenant_id = $2
        RETURNING bc.id
      `, [ticketId, tenantId]);

      if (result.rows.length > 0) {
        console.log(`🗑️ Deleted board card for ticket ${ticketId}`);
      }
      return result.rows.length > 0;
    } catch (error) {
      console.error('Error deleting board card:', error);
      return false;
    }
  }

  /**
   * Update ticket status when card is moved (called from board-service)
   */
  async onCardMoved(cardId, newColumnName, tenantId) {
    try {
      // Get the ticket linked to this card
      const cardResult = await pool.query(`
        SELECT ticket_id FROM board_cards WHERE id = $1
      `, [cardId]);

      if (cardResult.rows.length === 0 || !cardResult.rows[0].ticket_id) {
        // Card not linked to a ticket
        return null;
      }

      const ticketId = cardResult.rows[0].ticket_id;
      const newStatus = COLUMN_TO_STATUS[newColumnName] || COLUMN_TO_STATUS['To Do'];

      // Update the ticket status
      const updateResult = await pool.query(`
        UPDATE tickets 
        SET status = $1, updated_at = NOW()
        WHERE id = $2 AND tenant_id = $3
        RETURNING *
      `, [newStatus, ticketId, tenantId]);

      if (updateResult.rows.length > 0) {
        console.log(`🎫 Updated ticket ${ticketId} status to ${newStatus} from card move`);
        return updateResult.rows[0];
      }
      return null;
    } catch (error) {
      console.error('Error updating ticket from card move:', error);
      return null;
    }
  }

  /**
   * Get status mapping for external use
   */
  getStatusToColumnMapping() {
    return STATUS_TO_COLUMN;
  }

  getColumnToStatusMapping() {
    return COLUMN_TO_STATUS;
  }

  /**
   * Sync all existing tickets to the Tickets Board
   * Creates cards for tickets that don't have one
   */
  async syncAllTickets(tenantId, userId) {
    try {
      const boardId = await this.getOrCreateTicketsBoard(tenantId, userId);
      
      // Get all tickets that don't have a board card
      const ticketsResult = await pool.query(`
        SELECT t.id, t.title, t.description, t.status, t.priority, t.assigned_to
        FROM tickets t
        LEFT JOIN board_cards bc ON bc.ticket_id = t.id
        WHERE t.tenant_id = $1 AND bc.id IS NULL
        ORDER BY t.created_at ASC
      `, [tenantId]);

      const tickets = ticketsResult.rows;
      console.log(`📋 Found ${tickets.length} tickets without board cards`);

      let synced = 0;
      let errors = 0;

      for (const ticket of tickets) {
        try {
          const columnId = await this.getColumnForStatus(boardId, ticket.status || 'open');
          
          if (!columnId) {
            console.error(`No column found for status: ${ticket.status}`);
            errors++;
            continue;
          }

          // Get next position in column
          const posResult = await pool.query(`
            SELECT COALESCE(MAX(position), -1) + 1 as next_pos
            FROM board_cards WHERE column_id = $1
          `, [columnId]);
          const position = posResult.rows[0].next_pos;

          // Create card for this ticket
          await pool.query(`
            INSERT INTO board_cards (
              board_id, column_id, title, description, 
              assignee_id, priority, ticket_id, position
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          `, [
            boardId,
            columnId,
            ticket.title,
            ticket.description?.substring(0, 500),
            ticket.assigned_to,
            ticket.priority,
            ticket.id,
            position
          ]);

          synced++;
        } catch (err) {
          console.error(`Error syncing ticket ${ticket.id}:`, err.message);
          errors++;
        }
      }

      console.log(`✅ Synced ${synced} tickets to Kanban board (${errors} errors)`);
      
      return {
        total: tickets.length,
        synced,
        errors,
        boardId
      };
    } catch (error) {
      console.error('Error syncing all tickets:', error);
      throw error;
    }
  }

  /**
   * Get sync status - count tickets with/without cards
   */
  async getSyncStatus(tenantId) {
    try {
      const result = await pool.query(`
        SELECT 
          COUNT(t.id) as total_tickets,
          COUNT(bc.id) as synced_tickets,
          COUNT(t.id) - COUNT(bc.id) as unsynced_tickets
        FROM tickets t
        LEFT JOIN board_cards bc ON bc.ticket_id = t.id
        WHERE t.tenant_id = $1
      `, [tenantId]);

      return result.rows[0];
    } catch (error) {
      console.error('Error getting sync status:', error);
      throw error;
    }
  }

  /**
   * Sync tickets matching filter criteria to a specific board
   * Used when creating a filtered board (category-based, priority-based, etc.)
   */
  async syncMatchingTickets(boardId, filterCriteria, tenantId, userId) {
    try {
      // Build WHERE clause based on filter criteria
      const conditions = ['t.tenant_id = $1'];
      const params = [tenantId];
      let paramIndex = 2;

      if (filterCriteria.categories && filterCriteria.categories.length > 0) {
        conditions.push(`t.category = ANY($${paramIndex})`);
        params.push(filterCriteria.categories);
        paramIndex++;
      }

      if (filterCriteria.priorities && filterCriteria.priorities.length > 0) {
        conditions.push(`t.priority::text = ANY($${paramIndex})`);
        params.push(filterCriteria.priorities);
        paramIndex++;
      }

      if (filterCriteria.tags && filterCriteria.tags.length > 0) {
        conditions.push(`t.tags && $${paramIndex}`);
        params.push(filterCriteria.tags);
        paramIndex++;
      }

      if (filterCriteria.assignees && filterCriteria.assignees.length > 0) {
        conditions.push(`t.assigned_to = ANY($${paramIndex}::uuid[])`);
        params.push(filterCriteria.assignees);
        paramIndex++;
      }

      // Get matching tickets that don't already have a card in this board
      const ticketsResult = await pool.query(`
        SELECT t.id, t.title, t.description, t.status, t.priority, t.assigned_to, t.category
        FROM tickets t
        LEFT JOIN board_cards bc ON bc.ticket_id = t.id AND bc.board_id = $${paramIndex}
        WHERE ${conditions.join(' AND ')} AND bc.id IS NULL
        ORDER BY t.created_at DESC
      `, [...params, boardId]);

      const tickets = ticketsResult.rows;
      console.log(`📋 Found ${tickets.length} matching tickets for filtered board`);

      if (tickets.length === 0) {
        return { total: 0, synced: 0, errors: 0, boardId };
      }

      // Get the first column (To Do) for new cards based on status
      const columnsResult = await pool.query(`
        SELECT id, name FROM board_columns 
        WHERE board_id = $1 
        ORDER BY position ASC
      `, [boardId]);

      const columns = columnsResult.rows;
      const columnMap = {};
      for (const col of columns) {
        columnMap[col.name.toLowerCase()] = col.id;
      }

      let synced = 0;
      let errors = 0;

      for (const ticket of tickets) {
        try {
          // Determine column based on ticket status
          const columnName = STATUS_TO_COLUMN[ticket.status] || 'To Do';
          const columnId = columnMap[columnName.toLowerCase()] || columns[0]?.id;

          if (!columnId) {
            console.error(`No column found for board ${boardId}`);
            errors++;
            continue;
          }

          // Get next position in column
          const posResult = await pool.query(`
            SELECT COALESCE(MAX(position), -1) + 1 as next_pos
            FROM board_cards WHERE column_id = $1
          `, [columnId]);
          const position = posResult.rows[0].next_pos;

          // Create card for this ticket
          await pool.query(`
            INSERT INTO board_cards (
              board_id, column_id, title, description, 
              assignee_id, priority, ticket_id, position
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          `, [
            boardId,
            columnId,
            ticket.title,
            ticket.description?.substring(0, 500),
            ticket.assigned_to,
            ticket.priority,
            ticket.id,
            position
          ]);

          synced++;
        } catch (err) {
          console.error(`Error syncing ticket ${ticket.id} to filtered board:`, err.message);
          errors++;
        }
      }

      console.log(`✅ Synced ${synced} tickets to filtered board (${errors} errors)`);
      
      return {
        total: tickets.length,
        synced,
        errors,
        boardId
      };
    } catch (error) {
      console.error('Error syncing matching tickets:', error);
      throw error;
    }
  }

  /**
   * When a new ticket is created, check if it matches any filtered boards
   * and automatically create cards in those boards
   */
  async syncTicketToFilteredBoards(ticket, tenantId, userId) {
    try {
      // Get all boards with filter criteria for this tenant
      const boardsResult = await pool.query(`
        SELECT id, name, settings FROM boards 
        WHERE tenant_id = $1 
          AND settings->'filter_criteria' IS NOT NULL
          AND (settings->'filter_criteria'->>'auto_sync')::boolean = true
      `, [tenantId]);

      const boards = boardsResult.rows;
      let syncedCount = 0;

      for (const board of boards) {
        const criteria = board.settings?.filter_criteria;
        if (!criteria) continue;

        // Check if ticket matches this board's filter criteria
        let matches = true;

        if (criteria.categories && criteria.categories.length > 0) {
          if (!criteria.categories.includes(ticket.category)) {
            matches = false;
          }
        }

        if (matches && criteria.priorities && criteria.priorities.length > 0) {
          if (!criteria.priorities.includes(ticket.priority)) {
            matches = false;
          }
        }

        if (matches && criteria.tags && criteria.tags.length > 0) {
          const ticketTags = ticket.tags || [];
          if (!criteria.tags.some(t => ticketTags.includes(t))) {
            matches = false;
          }
        }

        if (matches && criteria.assignees && criteria.assignees.length > 0) {
          if (!criteria.assignees.includes(ticket.assigned_to)) {
            matches = false;
          }
        }

        if (matches) {
          try {
            // Check if card already exists for this ticket in this board
            const existingCard = await pool.query(`
              SELECT id FROM board_cards WHERE board_id = $1 AND ticket_id = $2
            `, [board.id, ticket.id]);

            if (existingCard.rows.length === 0) {
              // Get column based on ticket status
              const columnId = await this.getColumnForStatus(board.id, ticket.status || 'open');
              
              if (columnId) {
                const posResult = await pool.query(`
                  SELECT COALESCE(MAX(position), -1) + 1 as next_pos
                  FROM board_cards WHERE column_id = $1
                `, [columnId]);
                const position = posResult.rows[0].next_pos;

                await pool.query(`
                  INSERT INTO board_cards (
                    board_id, column_id, title, description, 
                    assignee_id, priority, ticket_id, position
                  ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                `, [
                  board.id,
                  columnId,
                  ticket.title,
                  ticket.description?.substring(0, 500),
                  ticket.assigned_to,
                  ticket.priority,
                  ticket.id,
                  position
                ]);

                syncedCount++;
                console.log(`🔗 Auto-added ticket ${ticket.id} to filtered board "${board.name}"`);
              }
            }
          } catch (err) {
            console.error(`Error syncing to filtered board ${board.id}:`, err.message);
          }
        }
      }

      return syncedCount;
    } catch (error) {
      console.error('Error syncing ticket to filtered boards:', error);
      return 0;
    }
  }
}

// Export singleton instance
export const ticketBoardSync = new TicketBoardSync();
export default ticketBoardSync;
