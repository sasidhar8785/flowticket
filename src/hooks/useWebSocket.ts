import { useEffect, useRef, useState, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import { WEBSOCKET_URL } from '@/lib/websocket-url';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';

interface WebSocketMessage {
  type: string;
  data: any;
  timestamp: Date;
}

interface NotificationData {
  type: 'ticket_assigned' | 'ticket_comment' | 'sla_breach' | 'system_maintenance';
  title: string;
  message: string;
  ticketId?: string;
  from?: string;
  severity?: 'low' | 'medium' | 'high' | 'critical';
  timestamp: Date;
}

interface UserActivity {
  userId: string;
  email: string;
  activity: string;
  page: string;
  timestamp: Date;
}

interface WebSocketHookReturn {
  socket: Socket | null;
  isConnected: boolean;
  lastMessage: WebSocketMessage | null;
  connectionError: string | null;
  sendMessage: (event: string, data: any) => void;
  sendUserActivity: (activity: string, page: string) => void;
  sendTicketEvent: (event: string, ticketData: any) => void;
  onlineUsers: UserActivity[];
}

export const useWebSocket = (): WebSocketHookReturn => {
  const { user } = useAuth();
  const { toast } = useToast();
  const [socket, setSocket] = useState<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [lastMessage, setLastMessage] = useState<WebSocketMessage | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [onlineUsers, setOnlineUsers] = useState<UserActivity[]>([]);
  const reconnectAttempts = useRef(0);
  const maxReconnectAttempts = 5;

  const connect = useCallback(() => {
    if (!user?.email) {
      return;
    }

    const token = localStorage.getItem('flowticket_auth_token');
    if (!token) {
      setConnectionError('No authentication token available');
      return;
    }

    setConnectionError(null);

    const socketInstance = io(WEBSOCKET_URL, {
      // Sent in the handshake (the server verifies it and joins the socket to its tenant's room); a callback so that
      // reconnects use the current, possibly refreshed, access token.
      auth: (callback) => callback({ token: localStorage.getItem('flowticket_auth_token') || token }),
      transports: ['websocket', 'polling'],
      timeout: 20000,
      forceNew: true
    });

    // Connection successful
    socketInstance.on('connect', () => {
      setIsConnected(true);
      setConnectionError(null);
      reconnectAttempts.current = 0;
    });

    // Connection confirmation from server
    // The server's handshake confirmation needs no toast: a silent connection is the normal state.
    socketInstance.on('connected', () => {
      setIsConnected(true);
    });

    // Handle authentication errors
    socketInstance.on('connect_error', (error) => {
      console.error('❌ WebSocket: Connection error:', error.message);
      setIsConnected(false);
      setConnectionError(error.message);

      if (error.message.includes('Authentication')) {
        toast({
          title: 'Connection Error',
          description: 'Authentication failed. Please log in again.',
          variant: 'destructive'
        });
      } else if (reconnectAttempts.current < maxReconnectAttempts) {
        reconnectAttempts.current++;
        setTimeout(() => {
          socketInstance.connect();
        }, Math.pow(2, reconnectAttempts.current) * 1000); // Exponential backoff
      }
    });

    // Handle disconnection
    socketInstance.on('disconnect', (reason) => {
      setIsConnected(false);
      
      if (reason === 'io server disconnect') {
        // Server initiated disconnect, don't reconnect automatically
        setConnectionError('Server disconnected the connection');
      }
    });

    // Ticket events
    socketInstance.on('ticket:new', (data) => {
      setLastMessage({ type: 'ticket:new', data, timestamp: new Date() });
      
      toast({
        title: 'New Ticket',
        description: `${data.createdBy} created a new ticket: ${data.title || data.ticketId}`,
        duration: 5000
      });
    });

    socketInstance.on('ticket:updated', (data) => {
      setLastMessage({ type: 'ticket:updated', data, timestamp: new Date() });
    });

    socketInstance.on('ticket:status_changed', (data) => {
      setLastMessage({ type: 'ticket:status_changed', data, timestamp: new Date() });
      
      toast({
        title: 'Ticket Status Changed',
        description: `${data.changedBy} changed ticket #${data.ticketId} to ${data.status}`,
        duration: 4000
      });
    });

    socketInstance.on('ticket:assigned', (data) => {
      setLastMessage({ type: 'ticket:assigned', data, timestamp: new Date() });
    });

    socketInstance.on('ticket:comment_added', (data) => {
      setLastMessage({ type: 'ticket:comment_added', data, timestamp: new Date() });
    });

    // Notification events
    socketInstance.on('notification', (data: NotificationData) => {
      setLastMessage({ type: 'notification', data, timestamp: new Date() });
      
      toast({
        title: data.title,
        description: data.message,
        variant: data.severity === 'high' || data.severity === 'critical' ? 'destructive' : 'default',
        duration: data.severity === 'high' || data.severity === 'critical' ? 8000 : 5000
      });
    });

    // SLA events
    socketInstance.on('sla:breach', (data) => {
      setLastMessage({ type: 'sla:breach', data, timestamp: new Date() });
      
      toast({
        title: 'SLA Breach Alert',
        description: `Ticket #${data.ticketId} has breached SLA requirements`,
        variant: 'destructive',
        duration: 10000
      });
    });

    // User activity events
    socketInstance.on('user:online', (data) => {
      setOnlineUsers(prev => [...prev.filter(u => u.userId !== data.userId), data]);
    });

    socketInstance.on('user:offline', (data) => {
      setOnlineUsers(prev => prev.filter(u => u.userId !== data.userId));
    });

    socketInstance.on('user:activity', (data: UserActivity) => {
      setOnlineUsers(prev => 
        prev.map(u => u.userId === data.userId ? { ...u, ...data } : u)
      );
    });

    // Workflow events
    socketInstance.on('workflow:executed', (data) => {
      setLastMessage({ type: 'workflow:executed', data, timestamp: new Date() });
      
      toast({
        title: 'Workflow Executed',
        description: `${data.executedBy} executed workflow: ${data.workflowName}`,
        duration: 4000
      });
    });

    // Bulk operation events
    socketInstance.on('bulk:operation', (data) => {
      setLastMessage({ type: 'bulk:operation', data, timestamp: new Date() });
      
      toast({
        title: 'Bulk Operation',
        description: `${data.performedBy} performed ${data.operation} on ${data.count} items`,
        duration: 4000
      });
    });

    // System events
    socketInstance.on('system:maintenance', (data) => {
      setLastMessage({ type: 'system:maintenance', data, timestamp: new Date() });
      
      toast({
        title: 'System Announcement',
        description: data.message,
        variant: 'default',
        duration: 10000
      });
    });

    // Typing indicators
    socketInstance.on('comment:typing', (data) => {
      if (data.userId !== user.id) {
        setLastMessage({ type: 'comment:typing', data, timestamp: new Date() });
      }
    });

    setSocket(socketInstance);

    return () => {
      socketInstance.disconnect();
    };
  }, [user, toast]);

  const sendMessage = useCallback((event: string, data: any) => {
    if (socket && isConnected) {
      socket.emit(event, data);
    } else {
      console.warn('❌ WebSocket: Cannot send message - not connected');
    }
  }, [socket, isConnected]);

  const sendUserActivity = useCallback((activity: string, page: string) => {
    sendMessage('user:activity', { activity, page });
  }, [sendMessage]);

  const sendTicketEvent = useCallback((event: string, ticketData: any) => {
    sendMessage(event, ticketData);
  }, [sendMessage]);

  // Initialize connection when user is available
  useEffect(() => {
    let cleanup: (() => void) | undefined;

    if (user?.email) {
      cleanup = connect();
    }

    return () => {
      if (cleanup) cleanup();
    };
  }, [user, connect]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (socket) {
        socket.disconnect();
      }
    };
  }, [socket]);

  return {
    socket,
    isConnected,
    lastMessage,
    connectionError,
    sendMessage,
    sendUserActivity,
    sendTicketEvent,
    onlineUsers
  };
};

export default useWebSocket;