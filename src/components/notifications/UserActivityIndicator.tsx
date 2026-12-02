import React, { useEffect, useState } from 'react';
import { Users, Eye, Edit, MessageCircle, Clock } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useNotifications } from '@/contexts/NotificationContext';
import { cn } from '@/lib/utils';
import { formatDistanceToNow } from 'date-fns';

interface UserActivityIndicatorProps {
  ticketId?: string;
  className?: string;
  showTitle?: boolean;
}

export const UserActivityIndicator: React.FC<UserActivityIndicatorProps> = ({ 
  ticketId,
  className,
  showTitle = true
}) => {
  const { userActivities, isConnected } = useNotifications();
  const [recentActivities, setRecentActivities] = useState<any[]>([]);

  useEffect(() => {
    // Filter activities for specific ticket if provided
    const filtered = ticketId 
      ? userActivities.filter(activity => activity.ticketId === ticketId)
      : userActivities;
    
    // Take only the most recent 5 activities
    setRecentActivities(filtered.slice(0, 5));
  }, [userActivities, ticketId]);

  const getActivityIcon = (action: string) => {
    if (action.includes('view')) return <Eye className="h-3 w-3" />;
    if (action.includes('edit') || action.includes('update')) return <Edit className="h-3 w-3" />;
    if (action.includes('comment')) return <MessageCircle className="h-3 w-3" />;
    return <Clock className="h-3 w-3" />;
  };

  const getActivityColor = (action: string) => {
    if (action.includes('view')) return 'border-primary/30 bg-primary/10 text-primary';
    if (action.includes('edit') || action.includes('update')) return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400';
    if (action.includes('comment')) return 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400';
    return 'bg-muted text-muted-foreground';
  };

  if (!isConnected || recentActivities.length === 0) {
    return null;
  }

  return (
    <Card className={cn("border-l-4 border-l-primary", className)}>
      {showTitle && (
        <div className="p-3 pb-2">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-primary" aria-hidden="true" />
            <span className="text-sm font-medium">Live activity</span>
            <div className="h-2 w-2 bg-emerald-500 rounded-full" aria-hidden="true" />
          </div>
        </div>
      )}
      <CardContent className={cn("space-y-2", showTitle ? "pt-0" : "py-3")}>
        <ScrollArea className="max-h-32">
          {recentActivities.map((activity, index) => (
            <div 
              key={`${activity.userId}-${activity.timestamp}-${index}`}
              className="flex items-center gap-2 py-1 text-xs"
            >
              <Badge 
                variant="outline" 
                className={cn("p-1 h-6 w-6 rounded-full", getActivityColor(activity.action))}
              >
                {getActivityIcon(activity.action)}
              </Badge>
              <div className="flex-1 min-w-0">
                <span className="font-medium">{activity.userName}</span>
                <span className="text-muted-foreground ml-1">{activity.action}</span>
                {activity.ticketId && !ticketId && (
                  <span className="text-muted-foreground ml-1">
                    on #{activity.ticketId}
                  </span>
                )}
              </div>
              <span className="text-muted-foreground text-xs">
                {formatDistanceToNow(new Date(activity.timestamp), { addSuffix: true })}
              </span>
            </div>
          ))}
        </ScrollArea>
      </CardContent>
    </Card>
  );
};

// Real-time connection status indicator
interface ConnectionStatusProps {
  className?: string;
}

export const ConnectionStatus: React.FC<ConnectionStatusProps> = ({ className }) => {
  const { isConnected } = useNotifications();

  return (
    <div className={cn("flex items-center gap-2 text-sm", className)}>
      <div 
        className={cn(
          "h-2 w-2 rounded-full",
          isConnected ? "bg-emerald-500" : "bg-destructive"
        )}
      />
      <span className="text-muted-foreground">
        {isConnected ? 'Live updates on' : 'Offline'}
      </span>
    </div>
  );
};

// Live user count indicator for tickets page
interface LiveUserCountProps {
  ticketId?: string;
  className?: string;
}

export const LiveUserCount: React.FC<LiveUserCountProps> = ({ ticketId, className }) => {
  const { userActivities } = useNotifications();
  const [activeUsers, setActiveUsers] = useState<Set<string>>(new Set());

  useEffect(() => {
    // Get users active in the last 5 minutes
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
    
    const recentActivities = userActivities.filter(activity => {
      const activityTime = new Date(activity.timestamp);
      return activityTime > fiveMinutesAgo && 
             (!ticketId || activity.ticketId === ticketId);
    });

    const activeUserIds = new Set(recentActivities.map(activity => activity.userId));
    setActiveUsers(activeUserIds);
  }, [userActivities, ticketId]);

  if (activeUsers.size === 0) {
    return null;
  }

  return (
    <div className={cn("flex items-center gap-2", className)}>
      <Users className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
      <Badge variant="secondary">
        {activeUsers.size} active user{activeUsers.size !== 1 ? 's' : ''}
      </Badge>
    </div>
  );
};
