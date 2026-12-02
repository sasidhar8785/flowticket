import React from 'react';
import { AlertCircle, CheckCircle2, CircleDashed, Lock } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { IntegrationStatus } from '@/services/integrationsService';

const META: Record<IntegrationStatus, { label: string; icon: React.ElementType; className: string }> = {
  connected: { label: 'Connected', icon: CheckCircle2, className: 'text-emerald-600 dark:text-emerald-400' },
  not_configured: { label: 'Not connected', icon: CircleDashed, className: 'text-muted-foreground' },
  error: { label: 'Needs attention', icon: AlertCircle, className: 'text-destructive' },
  unavailable: { label: 'Unavailable', icon: Lock, className: 'text-muted-foreground' },
};

export const StatusLabel = ({ status, className }: { status: IntegrationStatus; className?: string }) => {
  const meta = META[status];
  const Icon = meta.icon;
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-medium', meta.className, className)}>
      <Icon className="h-4 w-4" aria-hidden="true" />
      {meta.label}
    </span>
  );
};
