
import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import { Ticket, CreateTicketData, UpdateTicketData } from '@/types';
import { TicketService } from '@/services/ticketService';
import { apiClient } from '@/lib/api-client';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import webSocketService, { TicketUpdateEvent } from '@/services/webSocketService';
import { isStaff } from '@/lib/permissions';

interface Comment {
  id: string;
  content: string;
  createdBy: string;
  author?: string;
  createdAt: string;
  ticketId: string;
}

interface SLA {
  id: string;
  name: string;
  responseTime: number;
  resolutionTime: number;
}

interface User {
  id: string;
  name: string;
  email: string;
  role: string;
  is_active: boolean;
}

interface TicketContextType {
  tickets: Ticket[];
  users: User[];
  loading: boolean;
  error: string | null;
  fetchTickets: () => Promise<void>;
  loadMoreTickets: () => Promise<void>;
  /** Number of tickets of the tenant on the server (can exceed tickets.length) */
  totalTickets: number;
  hasMoreTickets: boolean;
  fetchUsers: () => Promise<void>;
  createTicket: (ticket: Omit<Ticket, 'id' | 'createdAt' | 'updatedAt'>) => Promise<void>;
  updateTicket: (id: string, updates: Partial<Ticket>) => Promise<void>;
  deleteTicket: (id: string) => Promise<void>;
  getTicketById: (id: string) => Promise<Ticket | undefined>;
  getTicketComments: (ticketId: string) => Comment[];
  addComment: (ticketId: string, comment: Omit<Comment, 'id' | 'createdAt'>) => Promise<void>;
  getSLAById: (slaId: string | undefined) => SLA | undefined;
  getSLAs: () => SLA[];
  getUsers: () => User[];
  getUserById: (userId: string | undefined) => User | undefined;
}

const TicketContext = createContext<TicketContextType | undefined>(undefined);

export function TicketProvider({ children }: { children: ReactNode }) {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [comments, setComments] = useState<Comment[]>([]);
  const [totalTickets, setTotalTickets] = useState(0);
  const nextTicketPageRef = useRef(1);
  // Comments per ticket, updated synchronously so callers can read them right after an await
  const commentsRef = useRef<Record<string, Comment[]>>({});
  const [slaOptions, setSlaOptions] = useState<SLA[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  
  // Get auth context properly
  const { user, tenantId } = useAuth();
  const { toast } = useToast();

  // Map a backend ticket row to the UI ticket shape
  const transformTicket = (ticket: any): Ticket => ({
    id: ticket.id,
    title: ticket.title,
    description: ticket.description,
    status: ticket.status as Ticket['status'],
    priority: ticket.priority,
    category: ticket.category,
    createdBy: ticket.created_by_name || ticket.created_by || ticket.createdBy,
    assignedTo: ticket.assignee_name || ticket.assigned_to || ticket.assignedTo || ticket.assignee_id,
    createdAt: ticket.created_at || ticket.createdAt,
    updatedAt: ticket.updated_at || ticket.updatedAt,
    dueDate: ticket.due_date || ticket.dueDate,
    slaId: ticket.sla_id || ticket.slaId,
    tenantId: ticket.tenant_id || ticket.tenantId,
    // Additional backend fields
    created_at: ticket.created_at || ticket.createdAt,
    updated_at: ticket.updated_at || ticket.updatedAt,
    due_date: ticket.due_date || ticket.dueDate,
    created_by: ticket.created_by,
    assigned_to: ticket.assigned_to,
    tenant_id: ticket.tenant_id,
    created_by_name: ticket.created_by_name,
    created_by_email: ticket.created_by_email,
    assignee_name: ticket.assignee_name,
    assignee_email: ticket.assignee_email,
    requester_email: ticket.requester_email,
    requester_name: ticket.requester_name,
    source: ticket.source
  });

  // `tickets` is a small "recent tickets" window (newest first), not the whole tenant: the ticket list screen
  // filters, sorts and pages on the server (useTicketList), and no other screen reads this array (they use
  // getTicketById / users / createTicket ...). fetchTickets() loads one page; loadMoreTickets() continues from there.
  const TICKET_PAGE_SIZE = 50;
  const INITIAL_PAGES = 1;

  const fetchTicketPages = async (startPage: number, maxPages: number) => {
    const rows: Ticket[] = [];
    let total = 0;
    let page = startPage;
    for (let fetched = 0; fetched < maxPages; fetched++, page++) {
      const response = await TicketService.getTickets({ page, limit: TICKET_PAGE_SIZE });
      rows.push(...response.tickets.map(transformTicket));
      total = response.pagination?.total ?? rows.length;
      if (!response.pagination?.hasNext) break;
    }
    return { rows, total, nextPage: page };
  };

  const fetchTickets = async () => {
    const hasToken = apiClient.hasToken();
    
    if (!hasToken) {
      setTickets([]);
      setTotalTickets(0);
      return;
    }

    setLoading(true);
    setError(null);
    
    try {
      const { rows, total, nextPage } = await fetchTicketPages(1, INITIAL_PAGES);
      nextTicketPageRef.current = nextPage;
      setTickets(rows);
      setTotalTickets(total);
    } catch (err) {
      console.error('Error fetching tickets:', err);
      setError('Failed to fetch tickets');
      toast({
        title: "Error",
        description: "Failed to load tickets",
        variant: "destructive"
      });
    } finally {
      setLoading(false);
    }
  };

  // Append the next batch of tickets when the tenant has more than fetchTickets() loaded
  const loadMoreTickets = async () => {
    try {
      const { rows, total, nextPage } = await fetchTicketPages(nextTicketPageRef.current, INITIAL_PAGES);
      nextTicketPageRef.current = nextPage;
      setTickets(prev => {
        const known = new Set(prev.map(t => t.id));
        return [...prev, ...rows.filter(t => !known.has(t.id))];
      });
      setTotalTickets(total);
    } catch (err) {
      console.error('Error loading more tickets:', err);
      toast({
        title: "Error",
        description: "Failed to load more tickets",
        variant: "destructive"
      });
    }
  };

  const fetchUsers = async () => {
    try {
      // Staff may list the tenant's users (agents only get names, e-mails and roles): the assignee pickers need them.
      const response = await apiClient.request('/api/users?limit=200');
      
      // Handle different response formats
      let usersList = [];
      if (response.users) {
        usersList = response.users;
      } else if (Array.isArray(response)) {
        usersList = response;
      } else if (response.data && response.data.users) {
        usersList = response.data.users;
      }
      
      setUsers(usersList);
    } catch (err) {
      console.error('Error fetching users:', err);
      setUsers([]);
    }
  };

  const getUsers = () => users;
  
  const getUserById = (userId: string | undefined) => {
    if (!userId) return undefined;
    return users.find(user => user.id === userId);
  };

  // Map a ticket-service comment row to the UI comment shape
  const toComment = (row: any, ticketId: string): Comment => ({
    id: String(row.id),
    content: row.content,
    createdBy: row.author || row.user_id,
    author: row.author || row.author_email,
    createdAt: row.created_at,
    ticketId
  });

  // Comments are loaded per ticket (GET /api/tickets/:id/comments)
  const loadTicketComments = async (ticketId: string): Promise<Comment[]> => {
    try {
      const rows = await TicketService.getComments(ticketId);
      const mapped = rows.map(row => toComment(row, ticketId));
      commentsRef.current[ticketId] = mapped;
      setComments(Object.values(commentsRef.current).flat());
      return mapped;
    } catch (err) {
      console.error('Error fetching comments:', err);
      toast({
        title: "Couldn't load comments",
        description: err instanceof Error ? err.message : 'Try reloading the page.',
        variant: 'destructive',
      });
      return commentsRef.current[ticketId] || [];
    }
  };

  // There is no tenant-wide comments endpoint; kept so existing effects keep working
  const fetchComments = async () => {
    if (!tenantId) {
      commentsRef.current = {};
      setComments([]);
    }
  };

  // SLA options come from the SLA service (policy times are stored in minutes)
  const fetchSLAOptions = async () => {
    // SLA policies are staff data: customers do not get them (the server answers 403)
    if (!tenantId || !isStaff(user)) return;

    try {
      const policies = await apiClient.request('/api/sla/policies');
      const list = Array.isArray(policies) ? policies : [];
      setSlaOptions(list.map((policy: any) => ({
        id: policy.id,
        name: policy.name,
        responseTime: Math.round((Number(policy.response_time) || 0) / 60),
        resolutionTime: Math.round((Number(policy.resolution_time) || 0) / 60)
      })));
    } catch (err) {
      console.error('Error fetching SLA options:', err);
      setSlaOptions([]);
    }
  };

  const createTicket = async (ticketData: Omit<Ticket, 'id' | 'createdAt' | 'updatedAt'>) => {
    if (!user || !tenantId) {
      toast({
        title: "Error",
        description: "Authentication required",
        variant: "destructive"
      });
      return;
    }

    try {
      const createData: CreateTicketData = {
        title: ticketData.title,
        description: ticketData.description,
        category: ticketData.category,
        priority: ticketData.priority,
        assignee_id: ticketData.assignedTo || ticketData.assigned_to
      };

      const newTicket = await TicketService.createTicket(createData);

      // Transform the response to match our Ticket interface
      const transformedTicket: Ticket = {
        id: newTicket.id,
        title: newTicket.title,
        description: newTicket.description,
        status: newTicket.status as Ticket['status'],
        priority: newTicket.priority,
        category: newTicket.category,
        createdBy: newTicket.created_by || newTicket.createdBy,
        assignedTo: newTicket.assigned_to || newTicket.assignedTo || newTicket.assignee_id,
        createdAt: newTicket.created_at || newTicket.createdAt || new Date().toISOString(),
        updatedAt: newTicket.updated_at || newTicket.updatedAt || new Date().toISOString(),
        dueDate: newTicket.due_date || newTicket.dueDate,
        slaId: newTicket.sla_id || newTicket.slaId,
        tenantId: newTicket.tenant_id || newTicket.tenantId,
        // Additional backend fields
        created_at: newTicket.created_at,
        updated_at: newTicket.updated_at,
        due_date: newTicket.due_date,
        sla_id: newTicket.sla_id,
        created_by: newTicket.created_by,
        assigned_to: newTicket.assigned_to,
        assignee_id: newTicket.assignee_id,
        tenant_id: newTicket.tenant_id,
        created_by_name: newTicket.created_by_name,
        created_by_email: newTicket.created_by_email,
        assignee_name: newTicket.assignee_name,
        assignee_email: newTicket.assignee_email
      };

      setTickets(prev => [transformedTicket, ...prev]);
      webSocketService.announceTicketEvent('created', { ticketId: transformedTicket.id, title: transformedTicket.title });

      toast({
        title: "Success",
        description: "Ticket created successfully"
      });

      await fetchTickets();
    } catch (err) {
      console.error('Error creating ticket:', err);
      toast({
        title: "Error",
        description: "Failed to create ticket",
        variant: "destructive"
      });
    }
  };

  const updateTicket = async (id: string, updates: Partial<Ticket>) => {
    try {
      const updateData: UpdateTicketData = {};
      
      if (updates.title !== undefined) updateData.title = updates.title;
      if (updates.description !== undefined) updateData.description = updates.description;
      if (updates.status !== undefined) updateData.status = updates.status;
      if (updates.priority !== undefined) updateData.priority = updates.priority;
      if (updates.category !== undefined) updateData.category = updates.category;
      if (updates.assignedTo !== undefined) updateData.assignee_id = updates.assignedTo;

      const updatedTicket = await TicketService.updateTicket(id, updateData);
      webSocketService.announceTicketEvent(updates.status !== undefined ? 'status_changed' : 'updated', { ticketId: id, status: updates.status });

      // Update the local state
      setTickets(prev => prev.map(ticket => {
        if (ticket.id === id) {
          return {
            ...ticket,
            ...updates,
            updatedAt: updatedTicket.updatedAt || new Date().toISOString()
          };
        }
        return ticket;
      }));

    } catch (err) {
      console.error('Error updating ticket:', err);
      // Callers show their own feedback (one toast, in their words); they must know the save failed.
      throw err;
    }
  };

  const deleteTicket = async (id: string) => {
    try {
      await TicketService.deleteTicket(id);

      // Remove from local state
      setTickets(prev => prev.filter(ticket => ticket.id !== id));

      toast({
        title: "Success",
        description: "Ticket deleted successfully"
      });

    } catch (err) {
      console.error('Error deleting ticket:', err);
      toast({
        title: "Error",
        description: "Failed to delete ticket",
        variant: "destructive"
      });
    }
  };

  const getTicketById = async (id: string): Promise<Ticket | undefined> => {
    // Always ask the server: a cached copy can be stale (status, assignee) after a merge or a teammate's change.
    try {
      const apiTicket = await TicketService.getTicket(id);
      if (apiTicket) {
        // Transform the API response to use user names
        const transformedTicket: Ticket = {
          ...(apiTicket as any), // keep every server field (assignee name, requester e-mail, ...) for the detail page
          id: apiTicket.id,
          title: apiTicket.title,
          description: apiTicket.description,
          status: apiTicket.status as Ticket['status'],
          priority: apiTicket.priority,
          category: apiTicket.category,
          createdBy: (apiTicket as any).created_by_name || (apiTicket as any).created_by || apiTicket.createdBy,
          assignedTo: (apiTicket as any).assignee_name || (apiTicket as any).assigned_to || apiTicket.assignedTo,
          createdAt: (apiTicket as any).created_at || apiTicket.createdAt,
          updatedAt: (apiTicket as any).updated_at || apiTicket.updatedAt,
          dueDate: (apiTicket as any).due_date || apiTicket.dueDate,
          slaId: (apiTicket as any).sla_id || apiTicket.slaId,
          tenantId: (apiTicket as any).tenant_id || apiTicket.tenantId || tenantId,
        };
        
        // Update local cache
        setTickets(prev => {
          const existing = prev.find(t => t.id === id);
          if (existing) {
            return prev.map(t => t.id === id ? transformedTicket : t);
          } else {
            return [...prev, transformedTicket];
          }
        });
        
        await loadTicketComments(id);
        return transformedTicket;
      }
    } catch (error) {
      console.error('Error fetching ticket by ID:', error);
      // Let the page show its own error state: returning undefined would look like "ticket not found".
      throw error;
    }
    
    return undefined;
  };

  const getTicketComments = (ticketId: string): Comment[] => {
    return commentsRef.current[ticketId] || comments.filter(comment => comment.ticketId === ticketId);
  };

  const addComment = async (ticketId: string, commentData: Omit<Comment, 'id' | 'createdAt'>) => {
    if (!user) {
      toast({
        title: "Error",
        description: "Authentication required",
        variant: "destructive"
      });
      return;
    }

    try {
      const saved = await TicketService.addComment(ticketId, commentData.content);
      const newComment = toComment({ ...saved, author: saved.author || user.email }, ticketId);

      webSocketService.announceTicketEvent('comment_added', { ticketId });
      commentsRef.current[ticketId] = [...(commentsRef.current[ticketId] || []), newComment];
      setComments(Object.values(commentsRef.current).flat());
      
      toast({
        title: "Success",
        description: "Comment added successfully"
      });
      
    } catch (err) {
      console.error('Error adding comment:', err);
      toast({
        title: "Error",
        description: "Failed to add comment",
        variant: "destructive"
      });
      throw err;
    }
  };

  const getSLAById = (slaId: string | undefined): SLA | undefined => {
    if (!slaId) return undefined;
    return slaOptions.find(sla => sla.id === slaId);
  };

  const getSLAs = (): SLA[] => {
    return slaOptions;
  };

  // Fetch data immediately if token exists, and also when user/tenant become available
  useEffect(() => {
    
    // Check if we're in the middle of tenant switching - if so, delay the fetch
    if ((window as any).isTenantSwitching) {
      // Wait for tenant switching to complete before fetching data
      setTimeout(() => {
        const hasToken = localStorage.getItem('flowticket_auth_token');
        if (hasToken) {
          fetchTickets();
          fetchComments();
          fetchSLAOptions();
        }
      }, 2500); // Wait a bit longer than the API client flag clearing
      return;
    }
    
    // IMMEDIATE FIX: Always try to fetch if we have a token
    const hasToken = localStorage.getItem('flowticket_auth_token');
    
    if (hasToken) {
      fetchTickets();
      fetchComments();
      fetchSLAOptions();
    } else if (user && tenantId) {
      fetchTickets();
      fetchComments();
      fetchSLAOptions();
    } else {
      setTickets([]);
      setComments([]);
      setSlaOptions([]);
    }
  }, [user, tenantId]);

  // ALSO add an immediate fetch on mount
  useEffect(() => {
    const hasToken = localStorage.getItem('flowticket_auth_token');
    if (hasToken) {
      fetchTickets();
      if (isStaff(user)) fetchUsers(); // the user directory is for assignee pickers (staff only)
      // Initialize WebSocket connection only when authenticated
      webSocketService.initialize();
    }
  }, []);

  // Real-time WebSocket event handling
  useEffect(() => {
    
    const handleTicketUpdated = (event: TicketUpdateEvent) => {
      // Refresh tickets to get the latest data
      fetchTickets();
    };

    const handleTicketCreated = (event: TicketUpdateEvent) => {
      // Refresh tickets to include the new ticket
      fetchTickets();
    };

    const handleTicketDeleted = (event: TicketUpdateEvent) => {
      // Remove ticket from local state
      setTickets(prev => prev.filter(ticket => ticket.id !== event.ticketId));
    };

    const handleCommentAdded = (event: TicketUpdateEvent) => {
      // Refresh tickets to update comment counts if needed
      fetchTickets();
    };

    // Set up WebSocket event listeners
    webSocketService.on('ticket_updated', handleTicketUpdated);
    webSocketService.on('ticket_created', handleTicketCreated);
    webSocketService.on('ticket_deleted', handleTicketDeleted);
    webSocketService.on('comment_added', handleCommentAdded);

    // Cleanup function
    return () => {
      webSocketService.off('ticket_updated', handleTicketUpdated);
      webSocketService.off('ticket_created', handleTicketCreated);
      webSocketService.off('ticket_deleted', handleTicketDeleted);
      webSocketService.off('comment_added', handleCommentAdded);
    };
  }, [fetchTickets]);

  return (
    <TicketContext.Provider value={{
      tickets,
      users,
      loading,
      error,
      fetchTickets,
      loadMoreTickets,
      totalTickets,
      hasMoreTickets: tickets.length < totalTickets,
      fetchUsers,
      createTicket,
      updateTicket,
      deleteTicket,
      getTicketById,
      getTicketComments,
      addComment,
      getSLAById,
      getSLAs,
      getUsers,
      getUserById,
    }}>
      {children}
    </TicketContext.Provider>
  );
}

export function useTickets() {
  const context = useContext(TicketContext);
  if (context === undefined) {
    throw new Error('useTickets must be used within a TicketProvider');
  }
  return context;
}
