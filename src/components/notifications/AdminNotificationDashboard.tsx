import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { RefreshCw, Bell, TrendingUp, AlertTriangle, CheckCircle, Clock, X } from 'lucide-react';
import { notificationService } from '@/services/notificationService';
import { getErrorMessage } from '@/lib/form-errors';

interface NotificationStats {
  total_notifications: number;
  sent_count: number;
  pending_count: number;
  failed_count: number;
  read_count: number;
  last_24h_count: number;
  last_7d_count: number;
  success_rate: string;
  read_rate: string;
}

interface NotificationType {
  notification_type: string;
  count: number;
  sent_count: number;
}

interface Channel {
  channel: string;
  count: number;
  sent_count: number;
  failed_count: number;
}

interface DashboardData {
  overview: NotificationStats;
  notification_types: NotificationType[];
  channels: Channel[];
  recent_activity: Array<{ hour: string; count: number }>;
  active_rules: number;
  user_role: string;
  tenant_id: string;
}

const AdminNotificationDashboard: React.FC = () => {
  const [dashboardData, setDashboardData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchDashboardData();
    // Refresh every 30 seconds
    const interval = setInterval(fetchDashboardData, 30000);
    return () => clearInterval(interval);
  }, []);

  const fetchDashboardData = async () => {
    try {
      setRefreshing(true);
      const result = await notificationService.getAdminDashboard();

      if (result.success) {
        setDashboardData(result.data);
        setError(null);
      } else {
        throw new Error(result.error || 'Unknown error');
      }
    } catch (err) {
      setError(getErrorMessage(err, 'An error occurred'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const formatNumber = (num: number): string => {
    return new Intl.NumberFormat().format(num);
  };

  const getSuccessRateColor = (rate: string): string => {
    const numRate = parseFloat(rate);
    if (numRate >= 95) return 'text-emerald-600 dark:text-emerald-400';
    if (numRate >= 90) return 'text-amber-600 dark:text-amber-400';
    return 'text-destructive';
  };

  if (loading) {
    return (
      <div role="status" className="flex items-center justify-center h-64 text-sm text-muted-foreground">
        Loading notification stats…
      </div>
    );
  }

  if (error && !dashboardData) {
    return (
      <Card className="border-destructive/40">
        <CardContent className="p-6">
          <div className="flex items-center space-x-2 text-destructive" role="alert">
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            <span>Couldn't load notification stats. {error}</span>
          </div>
          <Button onClick={fetchDashboardData} className="mt-4 min-h-[44px]" variant="outline">
            Try again
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!dashboardData) {
    return <p className="text-sm text-muted-foreground">No notification data is available yet.</p>;
  }

  const { overview, notification_types, channels, recent_activity, active_rules } = dashboardData;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-foreground">Notification delivery</h1>
          <p className="text-muted-foreground">Delivery results across email, in-app and other channels.</p>
        </div>
        <Button onClick={fetchDashboardData} variant="outline" disabled={refreshing} className="flex min-h-[44px] items-center space-x-2">
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      {error && (
        <div role="alert" className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Couldn't refresh. Showing the last data we loaded.</span>
        </div>
      )}

      {/* Overview Stats */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total notifications</CardTitle>
            <Bell className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{formatNumber(overview.total_notifications)}</div>
            <p className="text-xs text-muted-foreground">
              {formatNumber(overview.last_24h_count)} in last 24h
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Delivery rate</CardTitle>
            <TrendingUp className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className={`text-2xl font-semibold ${getSuccessRateColor(overview.success_rate)}`}>
              {overview.success_rate}%
            </div>
            <p className="text-xs text-muted-foreground">
              {formatNumber(overview.sent_count)} delivered
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Pending</CardTitle>
            <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold text-amber-600 dark:text-amber-400">
              {formatNumber(overview.pending_count)}
            </div>
            <p className="text-xs text-muted-foreground">
              Awaiting delivery
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Failed</CardTitle>
            <X className="h-4 w-4 text-destructive" aria-hidden="true" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold text-destructive">
              {formatNumber(overview.failed_count)}
            </div>
            <p className="text-xs text-muted-foreground">
              Delivery failed
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Detailed Analytics */}
      <Tabs defaultValue="types" className="space-y-4">
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="types" className="min-h-[44px]">By type</TabsTrigger>
          <TabsTrigger value="channels" className="min-h-[44px]">By channel</TabsTrigger>
          <TabsTrigger value="activity" className="min-h-[44px]">Last 24 hours</TabsTrigger>
          <TabsTrigger value="settings" className="min-h-[44px]">Details</TabsTrigger>
        </TabsList>

        <TabsContent value="types" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>By type</CardTitle>
              <CardDescription>Notifications grouped by type, with how many were delivered.</CardDescription>
            </CardHeader>
            <CardContent>
              {notification_types.length === 0 && <p className="text-sm text-muted-foreground">No notifications have been sent yet.</p>}
              <div className="space-y-4">
                {notification_types.map((type) => (
                  <div key={type.notification_type} className="flex items-center justify-between">
                    <div className="flex items-center space-x-3">
                      <Badge variant="outline">{type.notification_type}</Badge>
                      <span className="text-sm text-muted-foreground">
                        {formatNumber(type.count)} total
                      </span>
                    </div>
                    <div className="flex items-center space-x-2">
                      <CheckCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                      <span className="text-sm font-medium">
                        {formatNumber(type.sent_count)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="channels" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>By channel</CardTitle>
              <CardDescription>Delivery results for each channel.</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                {channels.map((channel) => (
                  <div key={channel.channel} className="border rounded-lg p-4">
                    <div className="flex items-center justify-between mb-2">
                      <h4 className="font-medium capitalize">{channel.channel}</h4>
                      <Badge variant="secondary">
                        {formatNumber(channel.count)} total
                      </Badge>
                    </div>
                    <div className="grid grid-cols-2 gap-4 text-sm">
                      <div className="flex items-center space-x-2">
                        <CheckCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                        <span>Delivered {formatNumber(channel.sent_count)}</span>
                      </div>
                      <div className="flex items-center space-x-2">
                        <X className="h-4 w-4 text-red-600" />
                        <span>Failed {formatNumber(channel.failed_count)}</span>
                      </div>
                    </div>
                    <div className="mt-2">
                      <div className="w-full bg-muted rounded-full h-2">
                        <div 
                          className="bg-primary h-2 rounded-full" 
                          style={{ 
                            width: `${channel.count > 0 ? (channel.sent_count / channel.count) * 100 : 0}%` 
                          }}
                        ></div>
                      </div>
                      <p className="text-xs text-muted-foreground mt-1">
                        Delivery rate {channel.count > 0 ? ((channel.sent_count / channel.count) * 100).toFixed(1) : 0}%
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="activity" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Last 24 hours</CardTitle>
              <CardDescription>Notifications created per hour.</CardDescription>
            </CardHeader>
            <CardContent>
              {recent_activity.length === 0 && <p className="text-sm text-muted-foreground">No notifications in the last 24 hours.</p>}
              <div className="space-y-2">
                {recent_activity.slice(0, 12).map((activity, index) => (
                  <div key={index} className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">
                      {new Date(activity.hour).toLocaleTimeString([], { 
                        hour: '2-digit', 
                        minute: '2-digit' 
                      })}
                    </span>
                    <div className="flex items-center space-x-2">
                      <div 
                        className="bg-primary/40 h-2 rounded" 
                        style={{ width: `${Math.max(activity.count * 10, 20)}px` }}
                      ></div>
                      <span className="text-sm font-medium">
                        {formatNumber(activity.count)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="settings" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
              <CardDescription>Rules and read rate for this tenant.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium text-muted-foreground">Active rules</label>
                  <p className="text-lg font-semibold">{formatNumber(active_rules)}</p>
                </div>
                <div>
                  <label className="text-sm font-medium text-muted-foreground">Read rate</label>
                  <p className="text-lg font-semibold">{overview.read_rate}%</p>
                </div>
                <div>
                  <label className="text-sm font-medium text-muted-foreground">Your role</label>
                  <Badge variant="outline">{dashboardData.user_role}</Badge>
                </div>
                <div>
                  <label className="text-sm font-medium text-muted-foreground">Tenant ID</label>
                  <p className="text-sm text-muted-foreground font-mono">{dashboardData.tenant_id}</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default AdminNotificationDashboard;
