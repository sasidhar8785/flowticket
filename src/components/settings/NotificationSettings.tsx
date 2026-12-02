import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { CheckCircle2, Loader2, Mail, MessageSquare, Send, Webhook } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/common/appToast';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { useAuth } from '@/contexts/AuthContext';
import { SettingsError, SettingsLayout, SettingsLoading } from '@/components/settings/SettingsLayout';
import {
  TICKET_EVENT_KEYS,
  messageOf,
  notificationAdminApi,
  type ChannelsStatus,
  type EventSwitches,
  type TicketEventKey,
} from '@/services/organizationSettingsService';

const EVENTS: Record<TicketEventKey, { title: string; who: string }> = {
  ticket_created: { title: 'New ticket', who: 'The requester gets a confirmation and the assignee gets the ticket.' },
  ticket_assigned: { title: 'Ticket assigned', who: 'The person the ticket is assigned to.' },
  comment_added: { title: 'New comment', who: 'The requester, the assignee and everyone following the ticket. Internal notes only reach staff.' },
  ticket_status_changed: { title: 'Status change', who: 'The requester and the assignee. Resolved and closed tickets have their own wording.' },
};

type Check = { state: 'ok' | 'error'; text: string } | null;

/**
 * Settings > Organization notifications: which delivery channels are connected for the whole organization (with real
 * connection checks) and which ticket events may notify people at all. Personal choices stay in
 * Notification preferences; a channel switched off here is off for everybody.
 */
const NotificationSettings: React.FC = () => {
  const { user } = useAuth();
  const [channels, setChannels] = useState<ChannelsStatus | null>(null);
  const [switches, setSwitches] = useState<EventSwitches | null>(null);
  const [saved, setSaved] = useState<EventSwitches | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<'verify' | 'test' | null>(null);
  const [check, setCheck] = useState<Check>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [status, events] = await Promise.all([notificationAdminApi.channels(), notificationAdminApi.eventSwitches()]);
      setChannels(status);
      setSwitches(events);
      setSaved(events);
    } catch (e) {
      setError(messageOf(e, "Notification settings couldn't be loaded."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = useMemo(() => !!switches && !!saved && JSON.stringify(switches) !== JSON.stringify(saved), [switches, saved]);
  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({ when: dirty });

  const flip = (event: TicketEventKey, channel: 'email' | 'in_app', value: boolean) =>
    setSwitches((current) => (current ? { ...current, [event]: { ...current[event], [channel]: value } } : current));

  const save = async () => {
    if (!switches) return;
    setSaving(true);
    try {
      await notificationAdminApi.saveEventSwitches(switches);
      setSaved(switches);
      toast.success('Notification settings saved');
    } catch (e) {
      toast.error("Couldn't save the settings", messageOf(e, 'Try again in a moment.'));
    } finally {
      setSaving(false);
    }
  };

  const verify = async () => {
    setBusy('verify');
    setCheck(null);
    try {
      const res = await notificationAdminApi.verifyEmail();
      setCheck({ state: 'ok', text: `Connected${res?.provider ? ` to ${res.provider}` : ''}.` });
    } catch (e) {
      setCheck({ state: 'error', text: messageOf(e, "The connection couldn't be checked.") });
    } finally {
      setBusy(null);
    }
  };

  const sendTest = async () => {
    setBusy('test');
    setCheck(null);
    try {
      const res = await notificationAdminApi.sendTestEmail(user?.email);
      setCheck({ state: 'ok', text: res?.message ?? `Test email sent to ${user?.email}.` });
    } catch (e) {
      setCheck({ state: 'error', text: messageOf(e, "The test email wasn't sent.") });
    } finally {
      setBusy(null);
    }
  };

  const emailOn = channels?.email.status === 'configured';

  return (
    <SettingsLayout title="Organization notifications" description="Connect delivery channels and decide which ticket events can notify people.">
      {error ? (
        <SettingsError message={error} onRetry={load} />
      ) : !channels || !switches ? (
        <SettingsLoading label="Loading notification settings…" />
      ) : (
        <>
          <section aria-labelledby="channels-heading" className="space-y-3">
            <h2 id="channels-heading" className="text-sm font-medium uppercase tracking-wide text-muted-foreground">Delivery channels</h2>
            <Card>
              <CardContent className="divide-y p-0">
                <div className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <Mail className="h-5 w-5 text-primary" aria-hidden={true} />
                      <div>
                        <p className="font-medium">Email</p>
                        <p className="text-sm text-muted-foreground">
                          {emailOn ? `Sending through ${channels.email.source === 'tenant' ? 'your own' : 'the shared'} ${channels.email.provider ?? 'provider'}.` : 'Not connected.'}{' '}
                          <Link className="text-primary underline-offset-4 hover:underline" to="/settings/email">{emailOn && channels.email.source === 'tenant' ? 'Change email settings' : 'Set up your own email'}</Link>
                        </p>
                      </div>
                    </div>
                    <Badge className="shrink-0" variant={emailOn ? 'default' : 'secondary'}>{emailOn ? 'Connected' : 'Not connected'}</Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy !== null || !emailOn} onClick={verify}>
                      {busy === 'verify' && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />}
                      Check connection
                    </Button>
                    <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy !== null || !emailOn || !user?.email} onClick={sendTest}>
                      {busy === 'test' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} /> : <Send className="mr-2 h-4 w-4" aria-hidden={true} />}
                      Send a test email to me
                    </Button>
                    {check && (
                      <p role={check.state === 'error' ? 'alert' : 'status'} className={`flex items-center gap-1 text-sm ${check.state === 'error' ? 'text-destructive' : 'text-green-700 dark:text-green-400'}`}>
                        {check.state === 'ok' && <CheckCircle2 className="h-4 w-4" aria-hidden={true} />}
                        {check.text}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex items-start justify-between gap-3 p-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <MessageSquare className="h-5 w-5 text-primary" aria-hidden={true} />
                    <div>
                      <p className="font-medium">Text messages (SMS)</p>
                      <p className="text-sm text-muted-foreground">
                        {channels.sms.status === 'configured' ? `Sending through ${channels.sms.provider ?? 'your provider'}.` : 'Not connected. SMS needs a provider configured for the notification service.'}
                      </p>
                    </div>
                  </div>
                  <Badge className="shrink-0" variant={channels.sms.status === 'configured' ? 'default' : 'secondary'}>{channels.sms.status === 'configured' ? 'Connected' : 'Not connected'}</Badge>
                </div>

                <div className="flex items-start justify-between gap-3 p-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <Webhook className="h-5 w-5 text-primary" aria-hidden={true} />
                    <div>
                      <p className="font-medium">Webhooks</p>
                      <p className="text-sm text-muted-foreground">
                        Requests to private addresses are {channels.webhook.ssrf_protection === 'disabled' ? 'allowed' : 'blocked'}; payloads are {channels.webhook.signing === 'enabled' ? 'signed' : 'not signed'}.
                        {' '}
                        <Link to="/settings/webhooks" className="underline underline-offset-2">Manage webhooks</Link>
                      </p>
                    </div>
                  </div>
                  <Badge className="shrink-0" variant="default">Available</Badge>
                </div>
              </CardContent>
            </Card>
          </section>

          <section aria-labelledby="events-heading" className="space-y-3">
            <h2 id="events-heading" className="text-sm font-medium uppercase tracking-wide text-muted-foreground">Ticket events</h2>
            <Card>
              <CardHeader>
                <CardTitle className="text-lg">Who may be notified</CardTitle>
                <CardDescription>
                  Switching a channel off here turns it off for everybody in your organization. People still choose their own settings in{' '}
                  <Link to="/settings/notifications" className="underline underline-offset-2">Notification preferences</Link>.
                </CardDescription>
              </CardHeader>
              <CardContent className="p-0">
                <ul className="divide-y border-t">
                  {TICKET_EVENT_KEYS.map((event) => (
                    <li key={event} className="flex flex-wrap items-center justify-between gap-4 p-4">
                      <div className="min-w-0 flex-1 basis-64">
                        <p className="font-medium">{EVENTS[event].title}</p>
                        <p className="text-sm text-muted-foreground">{EVENTS[event].who}</p>
                      </div>
                      <div className="flex items-center gap-6">
                        <label className="flex min-h-[44px] items-center gap-2 text-sm">
                          <Switch checked={switches[event].email} onCheckedChange={(v) => flip(event, 'email', v)} aria-label={`${EVENTS[event].title}: email`} />
                          Email
                        </label>
                        <label className="flex min-h-[44px] items-center gap-2 text-sm">
                          <Switch checked={switches[event].in_app} onCheckedChange={(v) => flip(event, 'in_app', v)} aria-label={`${EVENTS[event].title}: in-app`} />
                          In-app
                        </label>
                      </div>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </section>

          <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t bg-background/95 py-4 backdrop-blur">
            <p role="status" className="text-sm text-muted-foreground">{dirty ? 'You have unsaved changes.' : 'All changes saved.'}</p>
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="min-h-[44px]" disabled={!dirty || saving} onClick={() => setSwitches(saved)}>Discard changes</Button>
              <Button type="button" className="min-h-[44px]" disabled={!dirty || saving} onClick={save}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />}
                Save changes
              </Button>
            </div>
          </div>
        </>
      )}
      <UnsavedChangesDialog open={showPrompt} onConfirm={confirmNavigation} onCancel={cancelNavigation} />
    </SettingsLayout>
  );
};

export default NotificationSettings;
