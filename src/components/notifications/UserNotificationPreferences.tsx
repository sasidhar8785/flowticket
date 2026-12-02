import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Bell, Mail, MessageSquare, Smartphone, Clock, Save, AlertTriangle } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { notificationService } from '@/services/notificationService';
import { toast } from '@/components/common/appToast';
import { getErrorMessage } from '@/lib/form-errors';

interface NotificationTypePreference {
  email: boolean;
  in_app: boolean;
}

/** The ticket events the system really sends. Keep in sync with notification-service ticketNotificationRules.js. */
const TICKET_EVENTS = [
  {
    key: 'ticket_created',
    label: 'Ticket created',
    description: 'When your request is received, or a new ticket is assigned to you.',
  },
  {
    key: 'ticket_assigned',
    label: 'Ticket assigned',
    description: 'When a ticket is assigned to you.',
  },
  {
    key: 'comment_added',
    label: 'New comments',
    description: 'Replies on tickets you opened, work on or follow. Internal notes only ever reach agents.',
  },
  {
    key: 'ticket_status_changed',
    label: 'Status changes',
    description: 'When a ticket you opened or work on is resolved, closed or moves to another status.',
  },
] as const;

type TicketEventKey = (typeof TICKET_EVENTS)[number]['key'];
type NotificationTypePreferences = Record<TicketEventKey, NotificationTypePreference>;

interface UserPreferences {
  email_enabled: boolean;
  sms_enabled: boolean;
  in_app_enabled: boolean;
  webhook_enabled: boolean;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  timezone: string;
  notification_types: NotificationTypePreferences;
  updated_at: string | null;
}

interface RecentNotification {
  notification_id: string;
  title: string;
  message: string;
  notification_type: string;
  channel: string;
  status: string;
  is_read: boolean;
  created_at: string;
}

/** `embedded`: shown inside another page (Profile > Notifications), so the heading is a section title, not the page title. */
const UserNotificationPreferences: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [recentNotifications, setRecentNotifications] = useState<RecentNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { user } = useAuth();

  useEffect(() => {
    fetchPreferences();
  }, []);

  const fetchPreferences = async () => {
    try {
      setLoading(true);
      const result = await notificationService.getUserPreferences();
      
      if (result.success) {
        const loaded = result.data.preferences as UserPreferences;
        const types = Object.fromEntries(
          TICKET_EVENTS.map(({ key }) => [
            key,
            { email: loaded.notification_types?.[key]?.email !== false, in_app: loaded.notification_types?.[key]?.in_app !== false },
          ])
        ) as NotificationTypePreferences;
        setPreferences({ ...loaded, notification_types: types });
        setRecentNotifications(result.data.recent_notifications || []);
      } else {
        throw new Error(result.error || 'Unknown error');
      }
    } catch (err) {
      setError(getErrorMessage(err, 'An error occurred'));
    } finally {
      setLoading(false);
    }
  };

  const savePreferences = async () => {
    if (!preferences) return;

    try {
      setSaving(true);
      const result = await notificationService.updateUserPreferences(preferences);
      
      if (result.success) {
        toast.success('Preferences saved');
      } else {
        throw new Error(result.error || 'Unknown error');
      }
    } catch (err) {
      toast.error("Couldn't save your preferences", getErrorMessage(err, 'Try again.'));
    } finally {
      setSaving(false);
    }
  };

  const updateGlobalPreference = (key: keyof UserPreferences, value: any) => {
    if (!preferences) return;
    setPreferences({
      ...preferences,
      [key]: value,
    });
  };

  const updateNotificationTypePreference = (
    notificationType: TicketEventKey,
    channel: keyof NotificationTypePreference,
    enabled: boolean
  ) => {
    if (!preferences) return;
    setPreferences({
      ...preferences,
      notification_types: {
        ...preferences.notification_types,
        [notificationType]: {
          ...preferences.notification_types[notificationType],
          [channel]: enabled,
        },
      },
    });
  };

  const formatNotificationType = (type: string): string => {
    return type.split('_').map(word => 
      word.charAt(0).toUpperCase() + word.slice(1)
    ).join(' ');
  };

  const getChannelIcon = (channel: string) => {
    switch (channel) {
      case 'email':
        return <Mail className="h-4 w-4" />;
      case 'sms':
        return <Smartphone className="h-4 w-4" />;
      case 'in_app':
        return <Bell className="h-4 w-4" />;
      default:
        return <MessageSquare className="h-4 w-4" />;
    }
  };

  const getStatusColor = (status: string): string => {
    switch (status) {
      case 'sent':
        return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400';
      case 'pending':
        return 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400';
      case 'failed':
        return 'border-destructive/30 bg-destructive/10 text-destructive';
      default:
        return 'bg-muted text-muted-foreground';
    }
  };

  if (loading) {
    return (
      <div role="status" className="flex items-center justify-center h-64 text-sm text-muted-foreground">
        Loading your preferences…
      </div>
    );
  }

  if (error) {
    return (
      <Card className="border-destructive/40">
        <CardContent className="p-6">
          <div className="flex items-center space-x-2 text-destructive" role="alert">
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            <span>Couldn't load your preferences. {error}</span>
          </div>
          <Button onClick={fetchPreferences} className="mt-4 min-h-[44px]" variant="outline">
            Try again
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!preferences) {
    return <p className="text-sm text-muted-foreground">No preferences are available for your account.</p>;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          {embedded ? (
            <h2 className="text-xl font-semibold tracking-tight text-foreground">Notification preferences</h2>
          ) : (
            <h1 className="text-3xl font-semibold tracking-tight text-foreground">Notification preferences</h1>
          )}
          <p className="text-muted-foreground">Choose how and when you get notified.</p>
        </div>
        <Button 
          onClick={savePreferences} 
          disabled={saving}
          className="flex min-h-[44px] items-center space-x-2"
        >
          <Save className="h-4 w-4" aria-hidden="true" />
          <span>{saving ? 'Saving…' : 'Save changes'}</span>
        </Button>
      </div>

      <Tabs defaultValue="channels" className="space-y-4">
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="channels" className="min-h-[44px]">Channels</TabsTrigger>
          <TabsTrigger value="types" className="min-h-[44px]">By event</TabsTrigger>
          <TabsTrigger value="schedule" className="min-h-[44px]">Quiet hours</TabsTrigger>
          <TabsTrigger value="history" className="min-h-[44px]">Recent</TabsTrigger>
        </TabsList>

        <TabsContent value="channels" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Channels</CardTitle>
              <CardDescription>
                Turn a whole channel on or off.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-3">
                  <Mail className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                  <div>
                    <Label htmlFor="email-enabled" className="text-sm font-medium">
                      Email
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      Get notifications by email.
                    </p>
                  </div>
                </div>
                <Switch
                  id="email-enabled"
                  checked={preferences.email_enabled}
                  onCheckedChange={(checked) => updateGlobalPreference('email_enabled', checked)}
                />
              </div>

              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-3">
                  <Smartphone className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                  <div>
                    <Label htmlFor="sms-enabled" className="text-sm font-medium">
                      SMS
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      Get notifications by text message. Works only if your administrator has set up an SMS provider.
                    </p>
                  </div>
                </div>
                <Switch
                  id="sms-enabled"
                  checked={preferences.sms_enabled}
                  onCheckedChange={(checked) => updateGlobalPreference('sms_enabled', checked)}
                />
              </div>

              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-3">
                  <Bell className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                  <div>
                    <Label htmlFor="in-app-enabled" className="text-sm font-medium">
                      In-app
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      Show notifications in the bell menu.
                    </p>
                  </div>
                </div>
                <Switch
                  id="in-app-enabled"
                  checked={preferences.in_app_enabled}
                  onCheckedChange={(checked) => updateGlobalPreference('in_app_enabled', checked)}
                />
              </div>

              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-3">
                  <MessageSquare className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                  <div>
                    <Label htmlFor="webhook-enabled" className="text-sm font-medium">
                      Webhooks
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      Send notifications to webhooks your administrator has configured.
                    </p>
                  </div>
                </div>
                <Switch
                  id="webhook-enabled"
                  checked={preferences.webhook_enabled}
                  onCheckedChange={(checked) => updateGlobalPreference('webhook_enabled', checked)}
                />
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="types" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>By event</CardTitle>
              <CardDescription>
                Choose how you hear about each ticket event. You never get a notification about something you did yourself.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {TICKET_EVENTS.map(({ key, label, description }) => {
                const prefs = preferences.notification_types[key];
                return (
                  <div key={key} className="rounded-lg border p-4">
                    <h4 className="font-medium">{label}</h4>
                    <p className="mb-3 text-sm text-muted-foreground">{description}</p>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div className="flex min-h-[44px] items-center space-x-2">
                        {getChannelIcon('email')}
                        <Label htmlFor={`${key}-email`} className="text-sm">Email</Label>
                        <Switch
                          id={`${key}-email`}
                          checked={prefs.email}
                          onCheckedChange={(checked) => updateNotificationTypePreference(key, 'email', checked)}
                          disabled={!preferences.email_enabled}
                        />
                      </div>
                      <div className="flex min-h-[44px] items-center space-x-2">
                        {getChannelIcon('in_app')}
                        <Label htmlFor={`${key}-in-app`} className="text-sm">In-app</Label>
                        <Switch
                          id={`${key}-in-app`}
                          checked={prefs.in_app}
                          onCheckedChange={(checked) => updateNotificationTypePreference(key, 'in_app', checked)}
                          disabled={!preferences.in_app_enabled}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
              {(!preferences.email_enabled || !preferences.in_app_enabled) && (
                <p className="text-sm text-muted-foreground">
                  A channel that is switched off under Channels stays off for every event.
                </p>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="schedule" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Quiet hours</CardTitle>
              <CardDescription>
                Pause email and SMS during the hours you choose.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <Label htmlFor="timezone" className="text-sm font-medium">
                    Timezone
                  </Label>
                  <Select 
                    value={preferences.timezone} 
                    onValueChange={(value) => updateGlobalPreference('timezone', value)}
                  >
                    <SelectTrigger id="timezone" className="min-h-[44px]">
                      <SelectValue placeholder="Choose a timezone" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="UTC">UTC</SelectItem>
                      <SelectItem value="America/New_York">Eastern Time</SelectItem>
                      <SelectItem value="America/Chicago">Central Time</SelectItem>
                      <SelectItem value="America/Denver">Mountain Time</SelectItem>
                      <SelectItem value="America/Los_Angeles">Pacific Time</SelectItem>
                      <SelectItem value="Europe/London">London</SelectItem>
                      <SelectItem value="Europe/Paris">Paris</SelectItem>
                      <SelectItem value="Asia/Tokyo">Tokyo</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label htmlFor="quiet-start" className="text-sm font-medium">
                    Quiet hours start
                  </Label>
                  <Input
                    id="quiet-start"
                    type="time"
                    className="min-h-[44px]"
                    value={preferences.quiet_hours_start || ''}
                    onChange={(e) => updateGlobalPreference('quiet_hours_start', e.target.value)}
                  />
                </div>

                <div>
                  <Label htmlFor="quiet-end" className="text-sm font-medium">
                    Quiet hours end
                  </Label>
                  <Input
                    id="quiet-end"
                    type="time"
                    className="min-h-[44px]"
                    value={preferences.quiet_hours_end || ''}
                    onChange={(e) => updateGlobalPreference('quiet_hours_end', e.target.value)}
                  />
                </div>
              </div>

              <div className="rounded-lg border bg-muted/50 p-4">
                <div className="flex items-center space-x-2">
                  <Clock className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                  <h4 className="font-medium">How quiet hours work</h4>
                </div>
                <p className="text-sm text-muted-foreground mt-2">
                  During quiet hours only high-priority notifications are sent by SMS and email.
                  In-app notifications are still delivered.
                </p>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="history" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Recent notifications</CardTitle>
              <CardDescription>
                Your last 10 notifications.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                {recentNotifications.length === 0 ? (
                  <p className="text-center text-muted-foreground py-8">No recent notifications.</p>
                ) : (
                  recentNotifications.map((notification) => (
                    <div key={notification.notification_id} className="border rounded-lg p-4">
                      <div className="flex items-start justify-between">
                        <div className="flex-1">
                          <div className="flex items-center space-x-2 mb-1">
                            <h4 className="font-medium">{notification.title}</h4>
                            <Badge 
                              variant="secondary"
                              className={getStatusColor(notification.status)}
                            >
                              {notification.status}
                            </Badge>
                            {!notification.is_read && (
                              <Badge variant="secondary">Unread</Badge>
                            )}
                          </div>
                          <p className="text-sm text-muted-foreground mb-2">{notification.message}</p>
                          <div className="flex items-center space-x-4 text-xs text-muted-foreground">
                            <span>Type {formatNotificationType(notification.notification_type)}</span>
                            <span>Channel {notification.channel}</span>
                            <span>
                              {new Date(notification.created_at).toLocaleString()}
                            </span>
                          </div>
                        </div>
                        <div className="ml-4">
                          {getChannelIcon(notification.channel)}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default UserNotificationPreferences;
