import React, { useState } from 'react';
import {
  Bell, BellRing, Check, Trash2, MoreHorizontal, Ticket, MessageSquare, Settings, Layers, Plus, UserCheck, RefreshCw,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useNotifications, Notification } from '@/contexts/NotificationContext';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { cn } from '@/lib/utils';
import { formatDistanceToNow } from 'date-fns';
import { useNavigate } from 'react-router';

interface NotificationPanelProps {
  className?: string;
}

const TYPE_ICONS: Record<string, React.ElementType> = {
  ticket_created: Plus,
  ticket_assigned: UserCheck,
  ticket_status_changed: RefreshCw,
  ticket_updated: Ticket,
  comment_added: MessageSquare,
  ticket_deleted: Trash2,
  bulk_operation: Layers,
  system: Settings,
};

// Fallback titles for notifications that arrive without one.
const TYPE_LABELS: Record<string, string> = {
  ticket_created: 'New ticket',
  ticket_assigned: 'Ticket assigned to you',
  ticket_status_changed: 'Ticket status changed',
  comment_added: 'New comment',
  ticket_updated: 'Ticket updated',
  ticket_deleted: 'Ticket deleted',
  bulk_operation: 'Bulk operation',
  system: 'System',
};

// Tinted backgrounds work in both light and dark themes.
const PRIORITY_STYLES: Record<string, string> = {
  high: 'border-destructive/30 bg-destructive/10 text-destructive',
  medium: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  low: 'border-primary/30 bg-primary/10 text-primary',
};

export const NotificationPanel: React.FC<NotificationPanelProps> = ({ className }) => {
  const {
    notifications,
    unreadCount,
    markAsRead,
    markAllAsRead,
    clearNotifications,
    isConnected,
  } = useNotifications();
  const [isOpen, setIsOpen] = useState(false);
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [visibleCount, setVisibleCount] = useState(10);
  const navigate = useNavigate();
  const { confirm, confirmDialog } = useConfirm();

  const handleNotificationClick = (notification: Notification) => {
    markAsRead(notification.id);
    if (notification.ticketId) {
      navigate(`/tickets/${notification.ticketId}`);
      setIsOpen(false);
    }
  };

  const handleClearAll = async () => {
    const ok = await confirm({
      title: 'Clear all notifications?',
      description: 'This removes every notification from the list. It cannot be undone.',
      confirmLabel: 'Clear all',
      destructive: true,
    });
    if (ok) clearNotifications();
  };

  const matching = onlyUnread ? notifications.filter((n) => !n.read) : notifications;
  const recentNotifications = matching.slice(0, visibleCount);
  const hasNotifications = notifications.length > 0;

  return (
    <>
      <Popover open={isOpen} onOpenChange={setIsOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className={cn('relative h-11 w-11', className)}
            aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
          >
            {isConnected ? (
              <BellRing className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Bell className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            )}
            {unreadCount > 0 && (
              <Badge
                variant="destructive"
                className="absolute -top-1 -right-1 h-5 min-w-5 flex items-center justify-center text-xs px-1"
              >
                {unreadCount > 99 ? '99+' : unreadCount}
              </Badge>
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-96 max-w-[calc(100vw-2rem)] p-0" align="end">
          <Card className="border-0 shadow-lg">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-lg">Notifications</CardTitle>
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1" role="status">
                    <div
                      aria-hidden="true"
                      className={cn('h-2 w-2 rounded-full', isConnected ? 'bg-emerald-500' : 'bg-destructive')}
                    />
                    <span className="text-xs text-muted-foreground">
                      {isConnected ? 'Live' : 'Offline'}
                    </span>
                  </div>

                  {hasNotifications && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Notification actions">
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem className="min-h-[44px]" onClick={markAllAsRead}>
                          <Check className="h-4 w-4 mr-2" aria-hidden="true" />
                          Mark all as read
                        </DropdownMenuItem>
                        <DropdownMenuItem className="min-h-[44px] text-destructive focus:text-destructive" onClick={handleClearAll}>
                          <Trash2 className="h-4 w-4 mr-2" aria-hidden="true" />
                          Clear all
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </div>
              {unreadCount > 0 && (
                <p className="text-sm text-muted-foreground">
                  {unreadCount} unread
                </p>
              )}
            </CardHeader>
            {hasNotifications && (
              <div className="flex gap-2 px-4 pb-3" role="group" aria-label="Show notifications">
                <Button type="button" variant={onlyUnread ? 'outline' : 'secondary'} className="h-11 flex-1" aria-pressed={!onlyUnread} onClick={() => { setOnlyUnread(false); setVisibleCount(10); }}>
                  All ({notifications.length})
                </Button>
                <Button type="button" variant={onlyUnread ? 'secondary' : 'outline'} className="h-11 flex-1" aria-pressed={onlyUnread} onClick={() => { setOnlyUnread(true); setVisibleCount(10); }}>
                  Unread ({unreadCount})
                </Button>
              </div>
            )}
            <Separator />
            <CardContent className="p-0">
              {hasNotifications && matching.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center" role="status">
                  <Check className="h-10 w-10 text-muted-foreground mb-4" aria-hidden="true" />
                  <h3 className="text-base font-medium mb-1">You are all caught up</h3>
                  <p className="text-sm text-muted-foreground max-w-sm">There is nothing unread.</p>
                  <Button type="button" variant="outline" className="mt-3 h-11" onClick={() => setOnlyUnread(false)}>Show all</Button>
                </div>
              ) : hasNotifications ? (
                <ScrollArea className="h-96">
                  <ul className="space-y-1 p-4">
                    {recentNotifications.map((notification) => {
                      const Icon = TYPE_ICONS[notification.type] || Bell;
                      return (
                        <li key={notification.id}>
                          <button
                            type="button"
                            className={cn(
                              'flex w-full min-h-[44px] items-start gap-3 rounded-lg p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                              notification.read
                                ? 'bg-muted/30 hover:bg-muted/50'
                                : 'bg-primary/5 hover:bg-primary/10 border border-primary/20'
                            )}
                            onClick={() => handleNotificationClick(notification)}
                          >
                            <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <div className="flex-1 space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-sm font-medium">{notification.title || TYPE_LABELS[notification.type] || 'Notification'}</p>
                                <div className="flex items-center gap-2">
                                  <Badge
                                    variant="outline"
                                    className={cn('text-xs capitalize', PRIORITY_STYLES[notification.priority] || 'bg-muted text-muted-foreground')}
                                  >
                                    {notification.priority}
                                  </Badge>
                                  {!notification.read && (
                                    <>
                                      <span className="h-2 w-2 rounded-full bg-primary" aria-hidden="true" />
                                      <span className="sr-only">Unread</span>
                                    </>
                                  )}
                                </div>
                              </div>
                              <p className="text-sm text-muted-foreground">{notification.message}</p>
                              <div className="flex items-center justify-between">
                                <p className="text-xs text-muted-foreground">
                                  {formatDistanceToNow(new Date(notification.timestamp), { addSuffix: true })}
                                </p>
                                {notification.ticketId && (
                                  <Badge variant="secondary" className="text-xs">
                                    #{notification.ticketId}
                                  </Badge>
                                )}
                              </div>
                            </div>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {matching.length > visibleCount && (
                    <div className="px-4 pb-4">
                      <Button type="button" variant="outline" className="h-11 w-full" onClick={() => setVisibleCount((n) => n + 20)}>
                        Show more ({matching.length - visibleCount} more)
                      </Button>
                    </div>
                  )}
                </ScrollArea>
              ) : (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <Bell className="h-10 w-10 text-muted-foreground mb-4" aria-hidden="true" />
                  <h3 className="text-base font-medium mb-1">No notifications</h3>
                  <p className="text-sm text-muted-foreground max-w-sm">
                    Activity on your tickets will show up here.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        </PopoverContent>
      </Popover>
      {confirmDialog}
    </>
  );
};

export default NotificationPanel;
