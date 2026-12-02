import { io, Socket } from 'socket.io-client';
import { WEBSOCKET_URL } from '@/lib/websocket-url';

export interface TicketUpdateEvent {
  type: 'ticket_updated' | 'ticket_created' | 'ticket_deleted' | 'comment_added';
  ticketId: string;
  data: any;
  userId: string;
  timestamp: string;
}

export interface UserActivity {
  userId: string;
  userName: string;
  action: string;
  ticketId?: string;
  timestamp: string;
}

class WebSocketService {
  private socket: Socket | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;
  private reconnectDelay = 1000;
  private listeners: Map<string, ((...args: any[]) => void)[]> = new Map();
  private isInitialized = false;

  constructor() {
    // Don't auto-connect - wait for explicit initialization
    // This prevents WebSocket errors on public pages like landing page
  }

  // Initialize WebSocket connection - should only be called when user is authenticated
  initialize() {
    // Skip if already initialized or no auth token
    const token = localStorage.getItem('flowticket_auth_token');
    if (this.isInitialized || !token) {
      return;
    }
    
    this.isInitialized = true;
    this.connect();
  }

  private connect() {
    // Double-check for auth token before connecting
    const token = localStorage.getItem('flowticket_auth_token');
    if (!token) {
      return;
    }

    try {
      // Connect to the WebSocket service (see src/lib/websocket-url.ts)
      const backendUrl = WEBSOCKET_URL;
      
      
      // Drop a previous (disconnected) socket so its listeners and timers do not pile up
      this.socket?.removeAllListeners();
      this.socket?.disconnect();

      this.socket = io(backendUrl, {
        transports: ['websocket', 'polling'],
        timeout: 5000,
        reconnection: true,
        reconnectionAttempts: this.maxReconnectAttempts,
        reconnectionDelay: this.reconnectDelay,
        // The server authenticates the handshake and puts the socket in its tenant's room. A callback (instead of a
        // fixed object) sends the CURRENT access token on every reconnect, after it was refreshed.
        auth: (callback) => callback({ token: localStorage.getItem('flowticket_auth_token') || '' })
      });

      this.setupEventListeners();
    } catch (error) {
      console.error('❌ WebSocket connection failed:', error);
      this.handleReconnect();
    }
  }

  private setupEventListeners() {
    if (!this.socket) return;

    this.socket.on('connect', () => {
      this.reconnectAttempts = 0;
      this.emit('connection_status', { connected: true });
    });

    this.socket.on('disconnect', (reason) => {
      this.emit('connection_status', { connected: false, reason });
      
      if (reason === 'io server disconnect') {
        // Server initiated disconnect, attempt reconnection
        this.handleReconnect();
      }
    });

    this.socket.on('connect_error', (error) => {
      console.error('❌ WebSocket connection error:', error);
      this.emit('connection_failed', { error });
      this.handleReconnect();
    });

    // Authentication happens in the handshake: a refused token surfaces as a 'connect_error' (handled above).

    // websocket-service (backend-ex/microservices/websocket-service) relays events between the clients of a
    // tenant using colon-separated names. Translate them to the names the app listens for.
    const relayed: Array<[string, string]> = [
      ['ticket:new', 'ticket_created'],
      ['ticket:updated', 'ticket_updated'],
      ['ticket:status_changed', 'ticket_updated'],
      ['ticket:assigned', 'ticket_updated'],
      ['ticket:comment_added', 'comment_added'],
      ['user:activity', 'user_activity'],
      ['bulk:operation', 'bulk_operation_complete']
    ];
    relayed.forEach(([serverEvent, appEvent]) => {
      this.socket!.on(serverEvent, (data: any) => this.emit(appEvent, data));
    });

    // Ticket-related events
    this.socket.on('ticket_updated', (data: TicketUpdateEvent) => {
      this.emit('ticket_updated', data);
    });

    this.socket.on('ticket_created', (data: TicketUpdateEvent) => {
      this.emit('ticket_created', data);
    });

    this.socket.on('ticket_deleted', (data: TicketUpdateEvent) => {
      this.emit('ticket_deleted', data);
    });

    this.socket.on('comment_added', (data: TicketUpdateEvent) => {
      this.emit('comment_added', data);
    });

    // User activity events
    this.socket.on('user_activity', (data: UserActivity) => {
      this.emit('user_activity', data);
    });

    // Bulk operation events
    this.socket.on('bulk_operation_complete', (data: any) => {
      this.emit('bulk_operation_complete', data);
    });
  }

  private handleReconnect() {
    if (this.reconnectAttempts < this.maxReconnectAttempts) {
      this.reconnectAttempts++;
      const delay = this.reconnectDelay * Math.pow(2, this.reconnectAttempts - 1);
      
      
      setTimeout(() => {
        this.connect();
      }, delay);
    } else {
      console.error('❌ Max reconnection attempts reached. WebSocket service stopped.');
      this.emit('connection_failed', { maxAttemptsReached: true });
    }
  }

  // Join a room (for ticket-specific updates)
  joinTicketRoom(ticketId: string) {
    if (this.socket?.connected) {
      this.socket.emit('join_ticket_room', { ticketId });
    }
  }

  // Leave a room
  leaveTicketRoom(ticketId: string) {
    if (this.socket?.connected) {
      this.socket.emit('leave_ticket_room', { ticketId });
    }
  }

  // The websocket service only relays what clients send, so the client that changes a ticket announces it
  // to the other clients of its tenant (payload must contain ticketId).
  announceTicketEvent(event: 'created' | 'updated' | 'status_changed' | 'assigned' | 'comment_added', data: Record<string, any> & { ticketId: string }) {
    if (this.socket?.connected) {
      this.socket.emit(`ticket:${event}`, data);
    }
  }

  // Send user activity
  sendUserActivity(activity: Omit<UserActivity, 'timestamp'>) {
    if (this.socket?.connected) {
      this.socket.emit('user_activity', {
        ...activity,
        timestamp: new Date().toISOString(),
      });
    }
  }

  // Event listener management
  on(event: string, callback: (...args: any[]) => void) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, []);
    }
    this.listeners.get(event)!.push(callback);
  }

  off(event: string, callback: (...args: any[]) => void) {
    const eventListeners = this.listeners.get(event);
    if (eventListeners) {
      const index = eventListeners.indexOf(callback);
      if (index > -1) {
        eventListeners.splice(index, 1);
      }
    }
  }

  private emit(event: string, data: any) {
    const eventListeners = this.listeners.get(event);
    if (eventListeners) {
      eventListeners.forEach(callback => callback(data));
    }
  }

  // Get connection status
  isConnected(): boolean {
    return this.socket?.connected || false;
  }

  // Disconnect and reset
  disconnect() {
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
    this.isInitialized = false;
    this.reconnectAttempts = 0;
  }
}

// Singleton instance
export const webSocketService = new WebSocketService();
export default webSocketService;
