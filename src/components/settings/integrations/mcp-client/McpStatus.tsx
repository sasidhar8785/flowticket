import React from 'react';
import { AlertCircle, CheckCircle2, CircleDashed, PauseCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { McpServer } from '@/services/mcpClientService';

/** Connection state of a server. "Connected" only after a real connection test succeeded; never assumed. */
export const McpStatus = ({ server, className }: { server: Pick<McpServer, 'enabled' | 'lastStatus'>; className?: string }) => {
  const meta = !server.enabled
    ? { label: 'Turned off', icon: PauseCircle, tone: 'text-muted-foreground' }
    : server.lastStatus === 'connected'
      ? { label: 'Connected', icon: CheckCircle2, tone: 'text-emerald-600 dark:text-emerald-400' }
      : server.lastStatus === 'error'
        ? { label: 'Needs attention', icon: AlertCircle, tone: 'text-destructive' }
        : { label: 'Not tested yet', icon: CircleDashed, tone: 'text-muted-foreground' };
  const Icon = meta.icon;
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-medium', meta.tone, className)}>
      <Icon className="h-4 w-4" aria-hidden="true" />
      {meta.label}
    </span>
  );
};

export const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
