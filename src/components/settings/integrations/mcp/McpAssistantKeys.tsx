import React from 'react';
import { Bot } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { keyStatus, roleLabel, scopeLabel, timeAgo, visibleScopes, type AssistantKey, type KeyStatus } from './mcpServerApi';

const STATUS: Record<KeyStatus, { label: string; dot: string }> = {
  active: { label: 'Connected', dot: 'bg-emerald-500' },
  idle: { label: 'Connected earlier', dot: 'bg-sky-500' },
  unused: { label: 'Not used yet', dot: 'bg-muted-foreground' },
  expired: { label: 'Expired', dot: 'bg-amber-500' },
  revoked: { label: 'Revoked', dot: 'bg-destructive' },
};

const absolute = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');

interface Props {
  keys: AssistantKey[];
  canManage: boolean;
  onRevoke: (key: AssistantKey) => void;
}

/** Assistant keys with live status: when each was last used and who it acts as. */
export const McpAssistantKeys = ({ keys, canManage, onRevoke }: Props) => {
  if (keys.length === 0) {
    return (
      <div className="rounded-xl border border-dashed py-10 text-center">
        <Bot className="mx-auto mb-3 h-9 w-9 text-muted-foreground" aria-hidden="true" />
        <p className="font-medium">No assistants connected yet</p>
        <p className="text-sm text-muted-foreground">{canManage ? 'Create a key, then paste the setup into your assistant.' : 'Ask an administrator to create a key for you.'}</p>
      </div>
    );
  }
  return (
    <ul className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3" aria-label="Assistant keys">
      {keys.map((k) => {
        const status = keyStatus(k);
        const inactive = status === 'revoked' || status === 'expired';
        const meta = STATUS[status];
        return (
          <li key={k.id} className={cn('flex flex-col gap-3 rounded-xl border bg-card p-4', inactive && 'opacity-70')}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-semibold">{k.name}</p>
                <p className="font-mono text-xs text-muted-foreground">{k.key_prefix ? `${k.key_prefix}…` : 'Key hidden'}</p>
              </div>
              <span className="inline-flex shrink-0 items-center gap-2 text-sm font-medium">
                <span className={cn('h-2.5 w-2.5 rounded-full', meta.dot)} aria-hidden="true" />
                {meta.label}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {visibleScopes(k.scopes || []).map((s) => (
                <Badge key={s} variant="outline" className="font-normal">{scopeLabel(s)}</Badge>
              ))}
            </div>
            <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Acts as</dt>
              <dd className="truncate">{k.acts_as_name ? `${k.acts_as_name} (${roleLabel(k.acts_as_role)})` : 'The person who created it'}</dd>
              <dt className="text-muted-foreground">Last used</dt>
              <dd title={absolute(k.last_used_at)}>{timeAgo(k.last_used_at)}{k.usage_count ? `, ${k.usage_count} request${k.usage_count === 1 ? '' : 's'}` : ''}</dd>
              <dt className="text-muted-foreground">Expires</dt>
              <dd>{k.expires_at ? absolute(k.expires_at) : 'Never'}</dd>
            </dl>
            {canManage && !inactive && (
              <Button variant="outline" className="mt-auto min-h-11 self-start text-destructive hover:text-destructive" onClick={() => onRevoke(k)} aria-label={`Revoke ${k.name}`}>
                Revoke
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
};
