import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, Info, Loader2, MessagesSquare, Plus } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { toast } from '@/hooks/use-toast';
import { inboundChannelsService, inboundPublicUrl, type InboundChannel } from '@/services/inboundChannelsService';
import CopyField from './CopyField';
import { ActiveBadge, ActivityList, ChannelSettingsForm, Mono, Steps, TestOutcome, errorMessage, useChannelActions, type ChannelCommon } from './inboundShared';

/**
 * Microsoft Teams entry through a Teams "Outgoing webhook": a team member writes "@FlowTicket <text>" in a channel and FlowTicket
 * answers in that channel with the ticket reference. No Azure bot registration is involved. The admin creates the webhook in Teams
 * with the callback URL shown here, then pastes the security token Teams shows into this page (stored sealed, never shown again).
 */

const SecurityTokenForm = ({ channel, disabled, saving, onSave }: { channel: InboundChannel; disabled: boolean; saving: boolean; onSave: (token: string) => Promise<boolean> }) => {
  const [token, setToken] = useState('');
  const id = `${channel.id}-security-token`;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await onSave(token.trim())) setToken('');
  };
  return (
    <form onSubmit={submit} className="space-y-2">
      <Label htmlFor={id}>Security token from Teams</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          disabled={disabled}
          placeholder={channel.securityTokenSet ? 'Stored. Paste a new token to replace it.' : 'Paste the token here'}
          aria-describedby={`${id}-hint`}
          className="h-11 min-w-[14rem] flex-1 font-mono text-sm"
        />
        <Button type="submit" className="min-h-11" disabled={disabled || saving || !token.trim()}>
          {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {saving ? 'Saving…' : channel.securityTokenSet ? 'Replace token' : 'Save token'}
        </Button>
      </div>
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        {channel.securityTokenSet
          ? 'A token is stored, sealed on the server. It is never shown again; FlowTicket only uses it to check that requests really come from your Teams webhook.'
          : 'Teams shows this token once, right after you create the outgoing webhook. It proves to FlowTicket that a message really came from Teams.'}
      </p>
    </form>
  );
};

const TeamsCard = ({ channel, ...common }: { channel: InboundChannel } & ChannelCommon) => {
  const { overview, isAdmin } = common;
  const a = useChannelActions(channel, common);
  const [savingToken, setSavingToken] = useState(false);
  const url = inboundPublicUrl(channel.paths.teams, overview.publicBaseUrl);

  const saveToken = async (securityToken: string) => {
    setSavingToken(true);
    try {
      await inboundChannelsService.update(channel.id, { securityToken });
      toast({ title: 'Security token saved', description: 'Try it: write @FlowTicket and a short message in the Teams channel.' });
      await common.reload();
      return true;
    } catch (error) {
      toast({ title: "Couldn't save the token", description: errorMessage(error, 'Please try again.'), variant: 'destructive' });
      return false;
    } finally {
      setSavingToken(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <MessagesSquare className="h-5 w-5" aria-hidden="true" />
            {channel.name}
          </CardTitle>
          <div className="flex items-center gap-3">
            <ActiveBadge channel={channel} />
            {isAdmin && <Switch checked={channel.isActive} onCheckedChange={a.setActive} disabled={a.busy === 'active'} aria-label={`Accept messages on ${channel.name}`} />}
          </div>
        </div>
        <CardDescription>
          {channel.receivedCount} message{channel.receivedCount === 1 ? '' : 's'} received
          {channel.lastReceivedAt ? `, last ${new Date(channel.lastReceivedAt).toLocaleString()}` : ''}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {!channel.securityTokenSet && (
          <Alert>
            <AlertCircle className="h-4 w-4" aria-hidden="true" />
            <AlertTitle>One step left: paste the security token</AlertTitle>
            <AlertDescription>Until the token from Teams is saved below, every message is refused.</AlertDescription>
          </Alert>
        )}
        {channel.lastError && channel.securityTokenSet && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" aria-hidden="true" />
            <AlertTitle>The last message was not accepted</AlertTitle>
            <AlertDescription>{channel.lastError}</AlertDescription>
          </Alert>
        )}

        <section className="space-y-3" aria-labelledby={`${channel.id}-setup`}>
          <h3 id={`${channel.id}-setup`} className="text-base font-semibold">Set it up in Teams (about 5 minutes)</h3>
          <Steps>
            <li>Open Microsoft Teams and go to the <strong>team</strong> whose channels should be able to open tickets.</li>
            <li>Choose <strong>More options (…)</strong> next to the team name, then <strong>Manage team</strong>, then the <strong>Apps</strong> tab, then <strong>Create an outgoing webhook</strong> (bottom right). If you do not see it, your Teams administrator has to allow custom apps for your organization first.</li>
            <li>
              Name it <Mono>FlowTicket</Mono> (people will write this name after the @). Paste this address into <strong>Callback URL</strong>, add any description, and choose <strong>Create</strong>.
            </li>
          </Steps>
          <CopyField id={`${channel.id}-teams-url`} label="Callback URL" value={url} hint="Contains a secret token: treat it like a password. If you ever use New URL below, create the webhook in Teams again with the new address." />
          <Steps>
            <li value={4}>Teams now shows a <strong>security token</strong>. Copy it straight away; Teams does not show it again.</li>
            <li value={5}>Paste it here and save.</li>
          </Steps>
          <SecurityTokenForm channel={channel} disabled={!isAdmin} saving={savingToken} onSave={saveToken} />
          <Steps>
            <li value={6}>In any channel of that team write <Mono>@FlowTicket Printer is jammed</Mono> and press Enter. FlowTicket answers in the channel with the ticket reference.</li>
          </Steps>
        </section>

        <section className="space-y-2" aria-labelledby={`${channel.id}-use`}>
          <h3 id={`${channel.id}-use`} className="text-base font-semibold">How people use it</h3>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            <li>The first line of the message becomes the ticket title, everything after it the description.</li>
            <li>Start with <Mono>!high</Mono>, <Mono>!critical</Mono> or <Mono>!low</Mono> to set the urgency.</li>
            <li>The ticket shows the sender&apos;s name and the team and channel. Teams normally does not tell FlowTicket the sender&apos;s e-mail address, so the ticket is not linked to a person&apos;s account unless Teams sends one.</li>
            <li>If Teams sends the same message twice (it retries when an answer is slow), only one ticket is created.</li>
          </ul>
        </section>

        <div className="flex gap-3 rounded-lg border bg-muted/30 p-4 text-sm" role="note">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-medium">What this does not do</p>
            <p className="text-muted-foreground">
              FlowTicket can only answer the person who wrote the message. It cannot start a conversation on its own (for example &quot;your ticket was resolved&quot; messages), show cards with buttons, or work in private chats: all of that needs a Teams bot registered in Azure, which this setup deliberately avoids. An outgoing webhook only reacts when someone writes @FlowTicket in a channel of the team it was created in.
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap gap-3">
            <Button type="button" variant="outline" className="min-h-11" onClick={() => a.test(false)} disabled={!isAdmin || a.busy === 'test'}>
              {a.busy === 'test' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Check setup
            </Button>
            <Button type="button" className="min-h-11" onClick={() => a.test(true)} disabled={!isAdmin || a.busy === 'test' || !channel.isActive || !channel.securityTokenSet}>
              Send test ticket
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">The test ticket goes through the real path as a message signed with your stored token (nothing is sent to or from Microsoft) and is marked [Test].</p>
          <TestOutcome result={a.testResult} />
          <ActivityList channelId={channel.id} refreshKey={a.activityKey + channel.receivedCount} />
        </div>

        <ChannelSettingsForm channel={channel} disabled={!isAdmin} saving={a.busy === 'save'} onSave={a.save} showEmailRules={false} />

        {isAdmin && (
          <div className="flex flex-wrap gap-3 border-t pt-5">
            <Button type="button" variant="outline" className="min-h-11" onClick={a.rotateUrl}>New URL</Button>
            <Button type="button" variant="ghost" className="min-h-11 text-destructive hover:text-destructive" onClick={() => a.remove(`the Teams webhook "${channel.name}"`)}>
              Remove
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

const NewTeamsWebhook = ({ disabled, onCreated }: { disabled: boolean; onCreated: () => Promise<void> }) => {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await inboundChannelsService.enableTeams(name.trim());
      setName('');
      toast({ title: 'Teams webhook created', description: 'Copy its callback URL into Teams, then paste the security token Teams gives you.' });
      await onCreated();
    } catch (error) {
      toast({ title: "Couldn't create it", description: errorMessage(error, 'Please try again.'), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <div className="min-w-[14rem] flex-1 space-y-2">
        <Label htmlFor="new-teams-name">Name of the Teams team</Label>
        <Input id="new-teams-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="IT support team" maxLength={100} disabled={disabled} className="h-11" />
        <p className="text-sm text-muted-foreground">Only for you to recognise it. Each Teams team gets its own webhook and its own token.</p>
      </div>
      <Button type="submit" className="min-h-11" disabled={disabled || saving || !name.trim()}>
        {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
        Add a Teams webhook
      </Button>
    </form>
  );
};

export const TeamsSection = ({ teams, encryptionOff, ...common }: { teams: InboundChannel[]; encryptionOff: boolean } & ChannelCommon) => (
  <div className="space-y-4">
    {teams.map((t) => <TeamsCard key={t.id} channel={t} {...common} />)}
    {teams.length === 0 && (
      <p className="flex max-w-3xl items-start gap-2 text-sm text-muted-foreground">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        Not turned on. People will be able to write @FlowTicket in a Teams channel to open a ticket. It needs no Azure bot or Microsoft developer account, only permission to create an outgoing webhook in your team.
      </p>
    )}
    {common.isAdmin && !encryptionOff && (
      <Card>
        <CardContent className="pt-6">
          <NewTeamsWebhook disabled={!common.isAdmin} onCreated={common.reload} />
        </CardContent>
      </Card>
    )}
  </div>
);

export default TeamsSection;
