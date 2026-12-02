import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import type { OAuthInfo } from './mcpOAuthApi';

interface Props {
  /** What the server says about itself (its configured public address). null until it answered. */
  info: OAuthInfo | null;
}

const Steps = ({ title, steps }: { title: string; steps: string[] }) => (
  <div className="space-y-2">
    <h3 className="font-semibold">{title}</h3>
    <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
      {steps.map((s) => <li key={s}>{s}</li>)}
    </ol>
  </div>
);

/** "Connect from claude.ai or ChatGPT": what to click, with the Server URL shown at the top of the page. No key involved. */
export const McpConnectorSetup = ({ info }: Props) => (
  <div className="space-y-5">
    {info && (info.local || !info.https) && (
      <Alert>
        <AlertTriangle className="h-4 w-4" aria-hidden="true" />
        <AlertTitle>{info.local ? 'This address only works on this computer' : 'This address is not secure (https)'}</AlertTitle>
        <AlertDescription>
          claude.ai and ChatGPT connect to your FlowTicket over the internet, so they need a public https address.
          Ask your administrator to set <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">FLOWTICKET_URL</code> to it (for example https://help.yourcompany.com) and restart FlowTicket. Desktop tools such as Claude Code work with the address above on this computer.
        </AlertDescription>
      </Alert>
    )}

    <div className="grid gap-6 md:grid-cols-2">
      <Steps
        title="claude.ai"
        steps={[
          'Open Settings, then Connectors, and choose Add custom connector.',
          'Name it FlowTicket and paste the Server URL above. Leave the advanced fields empty.',
          'Choose Connect. A FlowTicket page opens: sign in if asked, check what it may do, and choose Allow access.',
          'Back in claude.ai, start a chat and turn FlowTicket on in the connectors menu.',
        ]}
      />
      <Steps
        title="ChatGPT"
        steps={[
          'Open Settings, then Connectors (Apps), turn on Developer mode under Advanced settings, and choose Create.',
          'Name it FlowTicket, paste the Server URL above and choose OAuth as the authentication.',
          'Choose Create, then Connect. Sign in to FlowTicket if asked and choose Allow access.',
          'In a chat, add FlowTicket from the tools menu. Menu names differ a little between ChatGPT plans and releases.',
        ]}
      />
    </div>
    <p className="text-sm text-muted-foreground">
      The assistant acts as the person who signed in and can never do more than they can. Customers can only connect read-only access to their own tickets and the knowledge base.
      Access renews while the assistant is in use and ends when it is disconnected: below for everyone in your organization, or by each person in their profile.
    </p>
  </div>
);
