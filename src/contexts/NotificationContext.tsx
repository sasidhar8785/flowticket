import React, { createContext, useContext, useState, ReactNode, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useWebSocket } from '@/hooks/useWebSocket';
import { apiClient } from '@/lib/api-client';

interface NotificationContextType {
  isConnected: boolean;
  notifications: Notification[];
  userActivities: UserActivity[];
  unreadCount: number;
  markAsRead: (id: string) => void;
  markAllAsRead: () => void;
  clearNotifications: () => void;
  sendUserActivity: (activity: Omit<UserActivity, 'timestamp' | 'userId' | 'userName'>) => void;
}

export interface Notification {
  id: string;
  type: 'ticket_updated' | 'ticket_created' | 'ticket_assigned' | 'ticket_status_changed' | 'ticket_deleted' | 'comment_added' | 'bulk_operation' | 'system';
  title: string;
  message: string;
  ticketId?: string;
  userId?: string;
  userName?: string;
  timestamp: string;
  read: boolean;
  priority: 'low' | 'medium' | 'high';
  /** True for notifications stored by notification-service (they are marked read / dismissed on the server too). */
  persisted?: boolean;
  actions?: NotificationAction[];
}

interface NotificationAction {
  label: string;
  action: () => void;
  variant?: 'default' | 'destructive';
}

export interface UserActivity {
  userId: string;
  userName: string;
  action: string;
  ticketId?: string;
  timestamp: string;
}


const PERSISTED_POLL_MS = 60_000;
const KNOWN_TYPES: Notification['type'][] = ['ticket_updated', 'ticket_created', 'ticket_assigned', 'ticket_status_changed', 'ticket_deleted', 'comment_added', 'bulk_operation', 'system'];

interface ServerNotification {
  id: string;
  title: string;
  message: string;
  notification_type: string;
  priority?: number;
  action_url?: string | null;
  source_entity_type?: string | null;
  source_entity_id?: string | null;
  is_read?: boolean;
  is_dismissed?: boolean;
  created_at: string;
}

/** Maps a row of GET /api/notifications to the panel's shape. The ticket comes from the entity id or the action URL. */
export function fromServerNotification(row: ServerNotification): Notification {
  const fromUrl = /^\/tickets\/([^/?#]+)/.exec(row.action_url || '')?.[1];
  const ticketId = row.source_entity_type === 'ticket' && row.source_entity_id ? row.source_entity_id : fromUrl ? decodeURIComponent(fromUrl) : undefined;
  const priority = (row.priority ?? 3) <= 2 ? 'high' : (row.priority ?? 3) === 3 ? 'medium' : 'low';
  return {
    id: row.id,
    type: (KNOWN_TYPES as string[]).includes(row.notification_type) ? (row.notification_type as Notification['type']) : 'system',
    title: row.title,
    message: row.message,
    ticketId,
    timestamp: row.created_at,
    read: row.is_read === true,
    priority,
    persisted: true,
  };
}

const NotificationContext = createContext<NotificationContextType | undefined>(undefined);

export const useNotifications = () => {
  const context = useContext(NotificationContext);
  if (context === undefined) {
    throw new Error('useNotifications must be used within a NotificationProvider');
  }
  return context;
};

interface NotificationProviderProps {
  children: ReactNode;
}

export const NotificationProvider: React.FC<NotificationProviderProps> = ({ children }) => {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [userActivities, setUserActivities] = useState<UserActivity[]>([]);
  const { user } = useAuth();
  
  // Use WebSocket hook for real-time functionality
  const { isConnected, lastMessage, sendUserActivity: sendWSActivity, onlineUsers } = useWebSocket();


  // Convert WebSocket messages to notifications
  useEffect(() => {
    if (!lastMessage) return;

    const { type, data, timestamp } = lastMessage;
    
    // Convert WebSocket events to notifications
    let notification: Omit<Notification, 'id' | 'timestamp' | 'read'> | null = null;

    switch (type) {
      case 'ticket:new':
        notification = {
          type: 'ticket_created',
          title: 'New Ticket Created',
          message: `${data.createdBy || 'Someone'} created a new ticket: ${data.title || data.ticketId}`,
          ticketId: data.ticketId,
          userId: data.createdBy,
          userName: data.createdBy,
          priority: 'medium'
        };
        break;
      
      case 'ticket:updated':
        notification = {
          type: 'ticket_updated',
          title: 'Ticket Updated',
          message: `Ticket #${data.ticketId} has been updated`,
          ticketId: data.ticketId,
          userId: data.updatedBy,
          userName: data.updatedBy,
          priority: 'low'
        };
        break;
      
      case 'ticket:status_changed':
        notification = {
          type: 'ticket_updated',
          title: 'Ticket Status Changed',
          message: `${data.changedBy} changed ticket #${data.ticketId} to ${data.status}`,
          ticketId: data.ticketId,
          userId: data.changedBy,
          userName: data.changedBy,
          priority: 'medium'
        };
        break;
      
      case 'ticket:comment_added':
        notification = {
          type: 'comment_added',
          title: 'New Comment',
          message: `${data.addedBy || 'Someone'} added a comment to ticket #${data.ticketId}`,
          ticketId: data.ticketId,
          userId: data.addedBy,
          userName: data.addedBy,
          priority: 'low'
        };
        break;
      
      case 'sla:breach':
        notification = {
          type: 'system',
          title: 'SLA Breach Alert',
          message: `Ticket #${data.ticketId} has breached SLA requirements`,
          ticketId: data.ticketId,
          priority: 'high'
        };
        break;
      
      case 'bulk:operation':
        notification = {
          type: 'bulk_operation',
          title: 'Bulk Operation Completed',
          message: `${data.performedBy} performed ${data.operation} on ${data.count} items`,
          userId: data.performedBy,
          userName: data.performedBy,
          priority: 'medium'
        };
        break;
      
      case 'workflow:executed':
        notification = {
          type: 'system',
          title: 'Workflow Executed',
          message: `${data.executedBy} executed workflow: ${data.workflowName}`,
          userId: data.executedBy,
          userName: data.executedBy,
          priority: 'low'
        };
        break;
      
      case 'system:maintenance':
        notification = {
          type: 'system',
          title: 'System Announcement',
          message: data.message,
          priority: 'medium'
        };
        break;
    }

    if (notification) {
      addNotification(notification);
    }
  }, [lastMessage]);

  // Update user activities from WebSocket
  useEffect(() => {
    const activities = onlineUsers.map(user => ({
      userId: user.userId,
      userName: user.email,
      action: user.activity,
      timestamp: typeof user.timestamp === 'string' 
        ? user.timestamp 
        : user.timestamp instanceof Date 
          ? user.timestamp.toISOString() 
          : new Date().toISOString()
    }));
    setUserActivities(activities);
  }, [onlineUsers]);

  // Notifications stored by notification-service (ticket created / assigned / comment / status): load them on start,
  // then every minute and when the tab regains focus. Failures are silent: the live socket events still work.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const load = async () => {
      try {
        const result = await apiClient.get<{ notifications?: ServerNotification[] }>('/api/notifications', { params: { limit: 30 } });
        if (cancelled) return;
        const persisted = (result?.notifications || []).filter((row) => !row.is_dismissed).map(fromServerNotification);
        setNotifications((prev) => [...prev.filter((n) => !n.persisted), ...persisted]
          .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
          .slice(0, 100));
      } catch {
        // keep what we have
      }
    };
    load();
    const timer = window.setInterval(load, PERSISTED_POLL_MS);
    const onFocus = () => { load(); };
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [user?.id]);

  const addNotification = (notification: Omit<Notification, 'id' | 'timestamp' | 'read'>) => {
    const newNotification: Notification = {
      id: `notif_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      timestamp: new Date().toISOString(),
      read: false,
      ...notification,
    };
    setNotifications(prev => [newNotification, ...prev.slice(0, 99)]); // Keep last 100
  };

  // Server side state of stored notifications is updated best effort; the panel never waits for it.
  const syncServer = (method: 'read' | 'dismiss', ids: string[]) => {
    ids.forEach((id) => {
      apiClient.put(`/api/notifications/${id}/${method}`).catch(() => {});
    });
  };

  const markAsRead = (id: string) => {
    const target = notifications.find((n) => n.id === id);
    if (target?.persisted && !target.read) syncServer('read', [id]);
    setNotifications(prev =>
      prev.map(notification =>
        notification.id === id ? { ...notification, read: true } : notification
      )
    );
  };

  const markAllAsRead = () => {
    syncServer('read', notifications.filter((n) => n.persisted && !n.read).map((n) => n.id));
    setNotifications(prev =>
      prev.map(notification => ({ ...notification, read: true }))
    );
  };

  const clearNotifications = () => {
    syncServer('dismiss', notifications.filter((n) => n.persisted).map((n) => n.id));
    setNotifications([]);
  };

  const sendUserActivity = (activity: Omit<UserActivity, 'timestamp' | 'userId' | 'userName'>) => {
    if (user && sendWSActivity) {
      sendWSActivity(activity.action, window.location.pathname);
    }
  };

  const unreadCount = notifications.filter(n => !n.read).length;

  const value: NotificationContextType = {
    isConnected,
    notifications,
    userActivities,
    unreadCount,
    markAsRead,
    markAllAsRead,
    clearNotifications,
    sendUserActivity,
  };

  return (
    <NotificationContext.Provider value={value}>
      {children}
    </NotificationContext.Provider>
  );
};
