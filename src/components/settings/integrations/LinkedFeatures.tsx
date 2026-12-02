import React from 'react';
import { Link } from 'react-router';
import { Bot, Brain, Cloud, FileText, FolderCog, Inbox, KeyRound, PlugZap, ShieldCheck, Webhook, type LucideIcon } from 'lucide-react';

interface Linked {
  id: string;
  title: string;
  description: string;
  icon: LucideIcon;
  to?: string;
  action?: 'inbound' | 'assistants' | 'connect';
  note?: string;
}

const LINKED: Linked[] = [
  { id: 'connect', title: 'Connect your systems', description: 'Every way other systems can raise tickets: API, webhooks, forms, e-mail, Slack, AI assistants, workflows.', icon: PlugZap, action: 'connect' },
  { id: 'webhooks', title: 'Outbound webhooks', description: 'Send signed ticket events to your own systems.', icon: Webhook, to: '/settings/webhooks' },
  { id: 'api-keys', title: 'API keys', description: 'Let scripts and other systems read or create tickets.', icon: KeyRound, to: '/settings/api-keys' },
  { id: 'sso', title: 'Single sign-on', description: 'OpenID Connect for Microsoft Entra ID, Okta, Keycloak, Auth0 and Google Workspace.', icon: ShieldCheck, to: '/settings/security', note: 'SAML 2.0 is not supported. If your provider only speaks SAML, put an OIDC broker such as Keycloak in front of it.' },
  { id: 'assistants', title: 'AI assistants (MCP)', description: 'Let Claude, Cursor, VS Code and other assistants search, read and update tickets with a key you control.', icon: Bot, action: 'assistants' },
  { id: 'inbound', title: 'Inbound channels', description: 'Email, webhooks and the Slack /ticket command create tickets.', icon: Inbox, action: 'inbound' },
  { id: 'cloud', title: 'Cloud discovery', description: 'Azure, AWS and GCP resources are discovered into the CMDB.', icon: Cloud, to: '/cmdb' },
  { id: 'email-templates', title: 'Email templates', description: 'Wording of the emails your helpdesk sends.', icon: FileText, to: '/settings/email-templates' },
  { id: 'file-storage', title: 'File storage', description: 'Where ticket attachments are kept (local, S3, Azure Blob).', icon: FolderCog, to: '/settings/file-storage' },
  { id: 'ai', title: 'AI assistant', description: 'AI providers are configured on the server by your administrator, not per connection.', icon: Brain },
];

const body = (item: Linked) => (
  <>
    <item.icon className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
    <span className="min-w-0">
      <span className="block text-sm font-medium">{item.title}</span>
      <span className="block text-sm text-muted-foreground">{item.description}</span>
      {item.note && <span className="mt-1 block text-xs text-muted-foreground">{item.note}</span>}
    </span>
  </>
);

const CARD = 'flex min-h-11 w-full items-start gap-3 rounded-xl border bg-card p-4 text-left';
const INTERACTIVE = `${CARD} transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`;

export const LinkedFeatures = ({ onOpenInbound, onOpenAssistants, onOpenConnect }: { onOpenInbound: () => void; onOpenAssistants?: () => void; onOpenConnect?: () => void }) => (
  <section aria-labelledby="linked-features" className="space-y-3">
    <div>
      <h2 id="linked-features" className="text-lg font-semibold tracking-tight">Also connects your helpdesk</h2>
      <p className="text-sm text-muted-foreground">These live in their own settings pages.</p>
    </div>
    <ul className="grid gap-3 sm:grid-cols-2">
      {LINKED.map((item) => (
        <li key={item.id}>
          {item.to ? (
            <Link to={item.to} className={INTERACTIVE}>{body(item)}</Link>
          ) : item.action === 'inbound' ? (
            <button type="button" onClick={onOpenInbound} className={INTERACTIVE}>{body(item)}</button>
          ) : item.action === 'connect' && onOpenConnect ? (
            <button type="button" onClick={onOpenConnect} className={INTERACTIVE}>{body(item)}</button>
          ) : item.action === 'assistants' && onOpenAssistants ? (
            <button type="button" onClick={onOpenAssistants} className={INTERACTIVE}>{body(item)}</button>
          ) : (
            <div className={CARD}>{body(item)}</div>
          )}
        </li>
      ))}
    </ul>
  </section>
);
