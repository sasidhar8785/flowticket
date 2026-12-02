import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, CircleDashed, Loader2, Mail, MessageSquare, Plus, Webhook, XCircle } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { toast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';
import {
  inboundChannelsService, inboundPublicUrl,
  type WebhookPreset,
  type EmailProvider, type InboundActivity, type InboundChannel, type InboundChannelSettings, type InboundCheck, type InboundOverview,
} from '@/services/inboundChannelsService';
import CopyField from './CopyField';
import { WebFormSection } from './WebFormSection';
import { TeamsSection } from './TeamsSection';
import CodeExamples from './CodeExamples';
import { signedWebhookExamples } from './intakeExamples';
import {
  ADMIN_ROLES, ActiveBadge, ActivityList, ChannelSettingsForm, CheckList, CodeBlock, Mono, Steps, TestOutcome, errorMessage, useChannelActions,
  type ChannelCommon, type Confirm,
} from './inboundShared';

/**
 * Inbound channels: how tickets get INTO the system from outside.
 *  - E-mail to ticket (SendGrid Inbound Parse, Mailgun routes, Postmark inbound)
 *  - Inbound webhooks (signed JSON from monitoring tools, scripts, other systems)
 *  - Slack slash command
 *  - Microsoft Teams outgoing webhook
 * Receiver URLs contain a secret token; signing secrets are shown once when created or rotated.
 */

// ---------------------------------------------------------------------------------------------------------------------
// E-mail to ticket
// ---------------------------------------------------------------------------------------------------------------------

const PROVIDERS: { id: EmailProvider; name: string }[] = [
  { id: 'sendgrid', name: 'SendGrid' },
  { id: 'mailgun', name: 'Mailgun' },
  { id: 'postmark', name: 'Postmark' },
];

const EmailCard = ({ channel, ...common }: { channel: InboundChannel } & ChannelCommon) => {
  const { overview, isAdmin } = common;
  const a = useChannelActions(channel, common);
  const [mailgunKey, setMailgunKey] = useState('');
  const url = (provider: EmailProvider) => inboundPublicUrl(channel.paths[provider], overview.publicBaseUrl);
  const address = channel.inboundAddress;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle className="flex items-center gap-2">
              <Mail className="h-5 w-5" aria-hidden="true" />
              Email to ticket
            </CardTitle>
            <CardDescription>Customers write to one address; each new message becomes a ticket and each reply becomes a comment.</CardDescription>
          </div>
          <div className="flex items-center gap-3">
            <ActiveBadge channel={channel} />
            {isAdmin && (
              <div className="flex items-center gap-2">
                <Switch id={`${channel.id}-active`} checked={channel.isActive} onCheckedChange={a.setActive} disabled={a.busy === 'active'} aria-label="Receive email" />
                <Label htmlFor={`${channel.id}-active`} className="text-sm">Receive</Label>
              </div>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-8">
        {channel.error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" aria-hidden="true" />
            <AlertTitle>Needs attention</AlertTitle>
            <AlertDescription>{channel.error}</AlertDescription>
          </Alert>
        )}

        <section className="space-y-3" aria-labelledby={`${channel.id}-addr`}>
          <h3 id={`${channel.id}-addr`} className="text-base font-semibold">Your inbound address</h3>
          {address ? (
            <CopyField id={`${channel.id}-address`} label="Address customers reply to" value={address} mono={false} hint="Outgoing ticket e-mails use this as Reply-To and carry the ticket number in the subject, so replies land on the right ticket." />
          ) : (
            <Alert>
              <AlertCircle className="h-4 w-4" aria-hidden="true" />
              <AlertTitle>No inbound address yet</AlertTitle>
              <AlertDescription>
                Ask your administrator to set <Mono>INBOUND_EMAIL_DOMAIN</Mono> on the server (the domain you point at your mail provider), or enter your own support address under Settings below.
              </AlertDescription>
            </Alert>
          )}
          {!overview.outboundEmailConfigured && (
            <p className="text-sm text-muted-foreground">Outgoing e-mail (SendGrid or SMTP) is not configured on the server, so customers will not receive notifications yet.</p>
          )}
        </section>

        <section className="space-y-3" aria-labelledby={`${channel.id}-prov`}>
          <h3 id={`${channel.id}-prov`} className="text-base font-semibold">Connect your mail provider</h3>
          <Tabs defaultValue="sendgrid">
            <TabsList className="h-auto flex-wrap">
              {PROVIDERS.map((p) => (
                <TabsTrigger key={p.id} value={p.id} className="min-h-11">{p.name}</TabsTrigger>
              ))}
            </TabsList>

            <TabsContent value="sendgrid" className="space-y-4 pt-2">
              <CopyField id={`${channel.id}-sg`} label="SendGrid destination URL" value={url('sendgrid')} hint="Contains a secret token. Treat it like a password." />
              <Steps>
                <li>Add an <Mono>MX</Mono> record for your receiving domain (for example <Mono>{overview.inboundEmailDomain || 'inbound.yourcompany.com'}</Mono>) pointing to <Mono>mx.sendgrid.net</Mono>.</li>
                <li>In SendGrid open <strong>Settings → Inbound Parse → Add Host &amp; URL</strong>, pick that domain and paste the destination URL above.</li>
                <li>Leave <strong>POST the raw, full MIME message</strong> off. SendGrid does not sign Inbound Parse, so the secret in the URL is what protects it.</li>
              </Steps>
            </TabsContent>

            <TabsContent value="mailgun" className="space-y-4 pt-2">
              <CopyField id={`${channel.id}-mg`} label="Mailgun forward URL" value={url('mailgun')} hint="Contains a secret token. Treat it like a password." />
              <Steps>
                <li>Point your receiving domain's <Mono>MX</Mono> records to Mailgun.</li>
                <li>In Mailgun open <strong>Receiving → Create route</strong>. Expression type <strong>Match recipient</strong> with {address ? <Mono>{address}</Mono> : 'your address'}, action <strong>Forward</strong> to the URL above.</li>
                <li>Paste the <strong>HTTP webhook signing key</strong> (Mailgun → Settings → API security) below. Without it every request is rejected.</li>
              </Steps>
              <div className="space-y-2 sm:max-w-md">
                <Label htmlFor={`${channel.id}-mgkey`}>Mailgun signing key</Label>
                <div className="flex gap-2">
                  <Input
                    id={`${channel.id}-mgkey`}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={mailgunKey}
                    onChange={(e) => setMailgunKey(e.target.value)}
                    placeholder={channel.mailgunSigningKeySet ? 'Saved. Enter a new value to replace it' : 'Signing key'}
                    disabled={!isAdmin}
                    className="h-11"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 shrink-0"
                    disabled={!isAdmin || !mailgunKey.trim() || a.busy === 'save'}
                    onClick={async () => {
                      await a.save({ mailgunSigningKey: mailgunKey.trim() });
                      setMailgunKey('');
                    }}
                  >
                    Save key
                  </Button>
                </div>
              </div>
            </TabsContent>

            <TabsContent value="postmark" className="space-y-4 pt-2">
              <CopyField id={`${channel.id}-pm`} label="Postmark inbound webhook URL" value={url('postmark')} hint="Contains a secret token. Treat it like a password." />
              <Steps>
                <li>Point your receiving domain's <Mono>MX</Mono> record to <Mono>inbound.postmarkapp.com</Mono>.</li>
                <li>In Postmark open your server's <strong>Inbound</strong> stream → <strong>Settings</strong> and paste the webhook URL above.</li>
                <li>Postmark does not sign inbound webhooks, so the secret in the URL is what protects it.</li>
              </Steps>
            </TabsContent>
          </Tabs>
        </section>

        <section className="space-y-3" aria-labelledby={`${channel.id}-test`}>
          <h3 id={`${channel.id}-test`} className="text-base font-semibold">Try it</h3>
          <div className="flex flex-wrap gap-3">
            <Button type="button" variant="outline" className="min-h-11" onClick={() => a.test(false)} disabled={!isAdmin || a.busy === 'test'}>
              {a.busy === 'test' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Check setup
            </Button>
            <Button type="button" className="min-h-11" onClick={() => a.test(true)} disabled={!isAdmin || a.busy === 'test' || !channel.isActive}>
              Send test ticket
            </Button>
          </div>
          <TestOutcome result={a.testResult} />
          <ActivityList channelId={channel.id} refreshKey={a.activityKey + channel.receivedCount} />
        </section>

        <section className="space-y-3" aria-labelledby={`${channel.id}-settings`}>
          <h3 id={`${channel.id}-settings`} className="text-base font-semibold">Settings</h3>
          <ChannelSettingsForm channel={channel} disabled={!isAdmin} saving={a.busy === 'save'} onSave={a.save} showEmailRules />
        </section>

        {isAdmin && (
          <div className="flex flex-wrap gap-3 border-t pt-5">
            <Button type="button" variant="outline" className="min-h-11" onClick={a.rotateUrl}>Create new URLs</Button>
            <Button type="button" variant="ghost" className="min-h-11 text-destructive hover:text-destructive" onClick={() => a.remove('email to ticket')}>
              Turn off email to ticket
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

// ---------------------------------------------------------------------------------------------------------------------
// Inbound webhooks
// ---------------------------------------------------------------------------------------------------------------------

const FIELD_ROWS: [string, string][] = [
  ['title', 'Required for a new ticket (aliases: subject, summary).'],
  ['description', 'Optional (aliases: body, text, message). Defaults to the title.'],
  ['priority', 'low, medium, high or critical. Also accepts urgent, normal, p1 to p4, 1 to 4.'],
  ['category', 'Optional text.'],
  ['external_id', 'Your own id. The first call creates the ticket, later calls with the same id update it instead of creating a duplicate.'],
  ['status', 'Updates only: open, in_progress, waiting, resolved, closed, cancelled.'],
  ['requester_email, requester_name', 'Who the ticket is for.'],
  ['tags, custom_fields, comment', 'A list of tags, an object of custom field values by name, and a comment to append.'],
];

const URL_ONLY_NOTE = 'This tool cannot send a secret, so the address itself is the credential. Treat it like a password.';

const authHint = (auth: string | undefined) =>
  auth === 'token' ? 'The tool sends your secret in the Authorization header. The address contains a secret token as well.'
  : auth === 'sentry' || auth === 'github' ? 'Requests are checked with the signature your tool adds, using your secret.'
  : auth === 'url' ? URL_ONLY_NOTE
  : 'POST signed JSON here. The URL contains a secret token.';

const fillPreset = (text: string, url: string) => text.replace(/\$URL/g, url).replace(/\$SECRET/g, 'YOUR_WEBHOOK_SECRET');

const WebhookCard = ({ channel, ...common }: { channel: InboundChannel } & ChannelCommon) => {
  const { overview, isAdmin } = common;
  const a = useChannelActions(channel, common);
  const [rotatedSecret, setRotatedSecret] = useState<string | null>(null);
  const url = inboundPublicUrl(channel.paths.webhook, overview.publicBaseUrl);
  const preset: WebhookPreset | undefined = overview.presets?.find((p) => p.id === (channel.preset || 'generic'));
  const auth = channel.auth || 'hmac';
  const genericFields = !preset || preset.id === 'generic' || preset.id === 'simple';

  const rotateSecret = () =>
    common.askConfirm({
      title: 'Create a new secret?',
      description: 'Requests that use the old secret are rejected immediately. You will see the new secret once, and must enter it in the sending tool.',
      action: 'Create new secret',
      run: async () => {
        const result = await inboundChannelsService.rotate(channel.id, 'secret');
        setRotatedSecret(result.secret || null);
        await common.reload();
      },
    });

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <Webhook className="h-5 w-5" aria-hidden="true" />
            {channel.name}
          </CardTitle>
          <div className="flex items-center gap-3">
            <ActiveBadge channel={channel} />
            {isAdmin && <Switch checked={channel.isActive} onCheckedChange={a.setActive} disabled={a.busy === 'active'} aria-label={`Receive requests for ${channel.name}`} />}
          </div>
        </div>
        <CardDescription>
          {preset ? `${preset.label}. ` : ''}
          {channel.receivedCount} request{channel.receivedCount === 1 ? '' : 's'} received
          {channel.lastReceivedAt ? `, last ${new Date(channel.lastReceivedAt).toLocaleString()}` : ''}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <CopyField id={`${channel.id}-url`} label="Webhook URL" value={url} hint={authHint(auth)} />

        <Tabs defaultValue="example">
          <TabsList>
            <TabsTrigger value="example" className="min-h-11">How to connect</TabsTrigger>
            <TabsTrigger value="fields" className="min-h-11">{genericFields ? 'Fields' : 'Sample message'}</TabsTrigger>
            <TabsTrigger value="settings" className="min-h-11">Settings</TabsTrigger>
          </TabsList>
          <TabsContent value="example" className="space-y-3 pt-2">
            {auth === 'hmac' || !preset ? (
              <>
                <p className="text-sm text-muted-foreground">
                  Sign <Mono>{'<timestamp>.<raw body>'}</Mono> with HMAC-SHA256 and your signing secret. Requests older than 5 minutes are rejected.
                </p>
                <CodeExamples examples={signedWebhookExamples(url)} name="Signed webhook example" />
              </>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">{preset.summary}</p>
                {preset.example && <CodeBlock label={`${preset.label} setup`}>{fillPreset(preset.example, url)}</CodeBlock>}
                {auth !== 'url' && <p className="text-sm text-muted-foreground">Your secret was shown once when you created this webhook. If you lost it, use &quot;New secret&quot; below.</p>}
              </>
            )}
          </TabsContent>
          <TabsContent value="fields" className="pt-2">
            {genericFields ? (
              <dl className="divide-y rounded-lg border text-sm">
                {FIELD_ROWS.map(([name, text]) => (
                  <div key={name} className="grid gap-1 px-3 py-2 sm:grid-cols-[14rem_1fr] sm:gap-4">
                    <dt className="font-mono text-[0.8125rem]">{name}</dt>
                    <dd className="text-muted-foreground">{text}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <CodeBlock label={`${preset?.label} sample message`}>{JSON.stringify(preset?.sample, null, 2)}</CodeBlock>
            )}
          </TabsContent>
          <TabsContent value="settings" className="pt-2">
            <ChannelSettingsForm channel={channel} disabled={!isAdmin} saving={a.busy === 'save'} onSave={a.save} showEmailRules={false} />
          </TabsContent>
        </Tabs>

        <div className="space-y-3">
          <div className="flex flex-wrap gap-3">
            <Button type="button" variant="outline" className="min-h-11" onClick={() => a.test(true)} disabled={!isAdmin || a.busy === 'test' || !channel.isActive}>
              {a.busy === 'test' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Send a test request
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">Sends a sample message through the real path and creates a ticket marked [Test].</p>
          <TestOutcome result={a.testResult} />
          <ActivityList channelId={channel.id} refreshKey={a.activityKey + channel.receivedCount} />
        </div>

        {isAdmin && (
          <div className="flex flex-wrap gap-3 border-t pt-5">
            {auth !== 'url' && <Button type="button" variant="outline" className="min-h-11" onClick={rotateSecret}>New secret</Button>}
            <Button type="button" variant="outline" className="min-h-11" onClick={a.rotateUrl}>New URL</Button>
            <Button type="button" variant="ghost" className="min-h-11 text-destructive hover:text-destructive" onClick={() => a.remove(`webhook "${channel.name}"`)}>
              Remove
            </Button>
          </div>
        )}
      </CardContent>

      <SecretDialog secret={rotatedSecret} onClose={() => setRotatedSecret(null)} title="New secret" />
    </Card>
  );
};

const SecretDialog = ({ secret, onClose, title }: { secret: string | null; onClose: () => void; title: string }) => (
  <Dialog open={Boolean(secret)} onOpenChange={(open) => !open && onClose()}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>Copy it now and store it in your secret manager. For security it is not shown again.</DialogDescription>
      </DialogHeader>
      {secret && <CopyField id="inbound-secret" label="Secret" value={secret} />}
      <DialogFooter>
        <Button className="min-h-11" onClick={onClose}>Done</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
);

const NewWebhook = ({ onCreated, disabled, presets }: { onCreated: (secret: string | null) => Promise<void>; disabled: boolean; presets: WebhookPreset[] }) => {
  const [presetId, setPresetId] = useState('generic');
  const [name, setName] = useState('');
  const [ownSecret, setOwnSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const preset = presets.find((p) => p.id === presetId);

  const choose = (id: string) => {
    setPresetId(id);
    setOwnSecret('');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const finalName = (name.trim() || preset?.label || '').slice(0, 100);
    if (!finalName) return;
    setSaving(true);
    try {
      const { secret } = await inboundChannelsService.createWebhook(finalName, { preset: presetId, ...(ownSecret.trim() && { secret: ownSecret.trim() }) });
      setName('');
      setOwnSecret('');
      await onCreated(preset?.auth === 'url' || ownSecret.trim() ? null : secret);
    } catch (error) {
      toast({ title: "Couldn't create the webhook", description: errorMessage(error, 'Please try again.'), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="new-webhook-source">What will send the requests?</Label>
          <Select value={presetId} onValueChange={choose} disabled={disabled}>
            <SelectTrigger id="new-webhook-source" className="h-11"><SelectValue /></SelectTrigger>
            <SelectContent>
              {presets.map((p) => <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="new-webhook-name">Name</Label>
          <Input id="new-webhook-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={preset?.label || 'Monitoring alerts'} maxLength={100} disabled={disabled} className="h-11" />
        </div>
      </div>
      {preset && <p className="text-sm text-muted-foreground">{preset.summary}</p>}
      {preset?.acceptsOwnSecret && (
        <div className="space-y-2 sm:max-w-md">
          <Label htmlFor="new-webhook-secret">
            Secret from {preset.id === 'sentry' ? 'Sentry' : 'GitHub'} <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input id="new-webhook-secret" type="password" autoComplete="off" spellCheck={false} value={ownSecret} onChange={(e) => setOwnSecret(e.target.value)} disabled={disabled} className="h-11" />
          <p className="text-sm text-muted-foreground">
            {preset.id === 'sentry' ? 'Paste the Client Secret of your Sentry integration. Leave empty to let FlowTicket make one.' : 'The secret you typed into the GitHub webhook. Leave empty to let FlowTicket make one and copy it into GitHub.'}
          </p>
        </div>
      )}
      <Button type="submit" className="min-h-11" disabled={disabled || saving}>
        {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
        Add webhook
      </Button>
    </form>
  );
};

// ---------------------------------------------------------------------------------------------------------------------
// Slack
// ---------------------------------------------------------------------------------------------------------------------

const SlackCard = ({ channel, ...common }: { channel: InboundChannel } & ChannelCommon) => {
  const { overview, isAdmin } = common;
  const a = useChannelActions(channel, common);
  const url = inboundPublicUrl(channel.paths.slack, overview.publicBaseUrl);
  const ready = overview.slack.connected && overview.slack.signingSecretSet;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <MessageSquare className="h-5 w-5" aria-hidden="true" />
            Slack slash command
          </CardTitle>
          <ActiveBadge channel={channel} />
        </div>
        <CardDescription>Type <Mono>/ticket Printer is jammed | Third floor</Mono> in Slack to create a ticket.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {!ready && (
          <Alert>
            <AlertCircle className="h-4 w-4" aria-hidden="true" />
            <AlertTitle>Finish the Slack connection first</AlertTitle>
            <AlertDescription>
              Connect Slack on the <strong>Connections</strong> tab and fill in its <strong>Signing secret</strong>. Requests are always verified with it; without it the command is refused.
            </AlertDescription>
          </Alert>
        )}
        <CopyField id={`${channel.id}-slack`} label="Request URL" value={url} hint="Contains a secret token." />
        <Steps>
          <li>In your Slack app open <strong>Slash Commands → Create New Command</strong>.</li>
          <li>Command <Mono>/ticket</Mono>, Request URL as above. Optionally add <Mono>[!high] title | description</Mono> as the usage hint.</li>
          <li>Reinstall the app to your workspace.</li>
        </Steps>
        <div className="space-y-3">
          <div className="flex flex-wrap gap-3">
            <Button type="button" variant="outline" className="min-h-11" onClick={() => a.test(false)} disabled={!isAdmin || a.busy === 'test'}>
              {a.busy === 'test' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Check setup
            </Button>
            <Button type="button" className="min-h-11" onClick={() => a.test(true)} disabled={!isAdmin || a.busy === 'test' || !channel.isActive || !ready}>
              Send test ticket
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">The test ticket is created as if /ticket had been typed in Slack (no message is sent to Slack) and is marked [Test].</p>
          <TestOutcome result={a.testResult} />
          <ActivityList channelId={channel.id} refreshKey={a.activityKey + channel.receivedCount} />
        </div>
        <ChannelSettingsForm channel={channel} disabled={!isAdmin} saving={a.busy === 'save'} onSave={a.save} showEmailRules={false} />
        {isAdmin && (
          <div className="flex flex-wrap gap-3 border-t pt-5">
            <Button type="button" variant="outline" className="min-h-11" onClick={a.rotateUrl}>New URL</Button>
            <Button type="button" variant="ghost" className="min-h-11 text-destructive hover:text-destructive" onClick={() => a.remove('the Slack slash command')}>
              Turn off
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

// ---------------------------------------------------------------------------------------------------------------------
// Page body
// ---------------------------------------------------------------------------------------------------------------------

const Section = ({ id, title, description, children }: { id: string; title: string; description: string; children: React.ReactNode }) => (
  <section id={`inbound-${id}`} className="scroll-mt-6 space-y-4" aria-labelledby={`inbound-${id}-title`}>
    <div>
      <h2 id={`inbound-${id}-title`} className="text-xl font-semibold tracking-tight">{title}</h2>
      <p className="text-sm text-muted-foreground">{description}</p>
    </div>
    {children}
  </section>
);

const InboundChannelsSettings = ({ focus }: { focus?: string } = {}) => {
  const { user } = useAuth();
  const isAdmin = ADMIN_ROLES.includes(user?.role || '');
  const [overview, setOverview] = useState<InboundOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [enabling, setEnabling] = useState<'email' | 'slack' | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [confirming, setConfirming] = useState(false);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setOverview(await inboundChannelsService.overview());
      setLoadError(null);
    } catch (error) {
      setLoadError(errorMessage(error, 'Inbound channels could not be loaded'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Arriving from "Connect your systems": scroll to the section that was asked for, once the page has loaded.
  useEffect(() => {
    if (loading || !focus || focused === focus) return;
    document.getElementById(`inbound-${focus}`)?.scrollIntoView({ block: 'start', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    setFocused(focus);
  }, [loading, focus, focused]);

  const enable = async (type: 'email' | 'slack') => {
    setEnabling(type);
    try {
      await (type === 'email' ? inboundChannelsService.enableEmail() : inboundChannelsService.enableSlack());
      await load();
    } catch (error) {
      toast({ title: "Couldn't turn it on", description: errorMessage(error, 'Please try again.'), variant: 'destructive' });
    } finally {
      setEnabling(null);
    }
  };

  const runConfirm = async () => {
    if (!confirm) return;
    setConfirming(true);
    try {
      await confirm.run();
      setConfirm(null);
    } catch (error) {
      toast({ title: 'That did not work', description: errorMessage(error, 'Please try again.'), variant: 'destructive' });
    } finally {
      setConfirming(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (loadError || !overview) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" aria-hidden="true" />
        <AlertTitle>Inbound channels could not be loaded</AlertTitle>
        <AlertDescription className="space-y-3">
          <p>{loadError}</p>
          <Button variant="outline" className="min-h-11" onClick={() => { setLoading(true); load(); }}>Try again</Button>
        </AlertDescription>
      </Alert>
    );
  }

  const email = overview.channels.find((c) => c.type === 'email');
  const slack = overview.channels.find((c) => c.type === 'slack');
  const webhooks = overview.channels.filter((c) => c.type === 'webhook');
  const forms = overview.channels.filter((c) => c.type === 'form');
  const teams = overview.channels.filter((c) => c.type === 'teams');
  const common: ChannelCommon = { overview, isAdmin, reload: load, askConfirm: setConfirm };
  const encryptionOff = overview.encryption !== 'configured';

  return (
    <div className="space-y-10">
      {encryptionOff && (
        <Alert>
          <AlertCircle className="h-4 w-4" aria-hidden="true" />
          <AlertTitle>Inbound channels are turned off on this server</AlertTitle>
          <AlertDescription>Ask your administrator to set INTEGRATION_ENCRYPTION_KEY. It protects the secrets of these channels.</AlertDescription>
        </Alert>
      )}
      {!isAdmin && <p className="text-sm text-muted-foreground">Only administrators can change inbound channels.</p>}

      <Section id="form" title="Web request forms" description="A public page and an embeddable form for people who have no account, such as customers or colleagues on your intranet.">
        <WebFormSection forms={forms} encryptionOff={encryptionOff} {...common} />
      </Section>

      <Section id="email" title="Email" description="Turn incoming mail into tickets and keep the conversation in one place.">
        {email ? (
          <EmailCard channel={email} {...common} />
        ) : (
          <Card>
            <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
              <p className="max-w-xl text-sm text-muted-foreground">
                Email to ticket is off. Turn it on to get an inbound address and the setup steps for SendGrid, Mailgun or Postmark.
              </p>
              <Button className="min-h-11" onClick={() => enable('email')} disabled={!isAdmin || encryptionOff || enabling === 'email'}>
                {enabling === 'email' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                Turn on email to ticket
              </Button>
            </CardContent>
          </Card>
        )}
      </Section>

      <Section id="webhook" title="Webhooks" description="Let monitoring tools, scripts and other systems create and update tickets. Pick your tool and the mapping is done for you.">
        <div className="space-y-4">
          {webhooks.map((w) => (
            <WebhookCard key={w.id} channel={w} {...common} />
          ))}
          {isAdmin && !encryptionOff && (
            <Card>
              <CardContent className="pt-6">
                <NewWebhook
                  disabled={!isAdmin}
                  presets={overview.presets || []}
                  onCreated={async (secret) => {
                    if (secret) setNewSecret(secret);
                    else toast({ title: 'Webhook created', description: 'Copy its address into your tool.' });
                    await load();
                  }}
                />
              </CardContent>
            </Card>
          )}
          {webhooks.length === 0 && !isAdmin && <p className="text-sm text-muted-foreground">No webhooks yet.</p>}
        </div>
      </Section>

      <Section id="slack" title="Slack" description="Create tickets from Slack with a slash command.">
        {slack ? (
          <SlackCard channel={slack} {...common} />
        ) : (
          <Card>
            <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
              <p className="max-w-xl text-sm text-muted-foreground">The Slack slash command is off. It needs Slack to be connected with its signing secret on the Connections tab.</p>
              <Button className="min-h-11" onClick={() => enable('slack')} disabled={!isAdmin || encryptionOff || enabling === 'slack'}>
                {enabling === 'slack' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                Turn on slash command
              </Button>
            </CardContent>
          </Card>
        )}
      </Section>

      <Section id="teams" title="Microsoft Teams" description="Write @FlowTicket in a Teams channel to open a ticket. Uses a Teams outgoing webhook: no Azure bot needed.">
        <TeamsSection teams={teams} encryptionOff={encryptionOff} {...common} />
      </Section>

      <SecretDialog secret={newSecret} onClose={() => setNewSecret(null)} title="Your webhook secret" />

      <AlertDialog open={Boolean(confirm)} onOpenChange={(open) => !open && !confirming && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirm?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11" disabled={confirming}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={cn('min-h-11', confirm?.destructive && 'bg-destructive text-destructive-foreground hover:bg-destructive/90')}
              disabled={confirming}
              onClick={(e) => {
                e.preventDefault();
                runConfirm();
              }}
            >
              {confirming && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {confirm?.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default InboundChannelsSettings;
