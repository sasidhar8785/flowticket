import React from 'react';
import {
  BellRing, BookOpen, Cloud, DatabaseZap, FolderOpen, Gamepad2, Github, Headphones, Mail, MessageSquare, Phone,
  Plug, Server, ShieldAlert, Slack, Ticket, Zap, type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { IntegrationCategoryId } from '@/services/integrationsService';

const ICONS: Record<string, LucideIcon> = {
  slack: Slack,
  teams: MessageSquare,
  discord: Gamepad2,
  twilio: Phone,
  sendgrid: Mail,
  github: Github,
  jira: Ticket,
  servicenow: Server,
  salesforce: Cloud,
  zendesk: Headphones,
  pagerduty: BellRing,
  confluence: BookOpen,
  sharepoint: FolderOpen,
  splunk: ShieldAlert,
  elasticsearch: DatabaseZap,
  zapier: Zap,
};

const TONES: Record<string, string> = {
  messaging: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
  ticketing: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
  source_control: 'bg-slate-500/10 text-slate-700 dark:text-slate-300',
  alerting: 'bg-orange-500/10 text-orange-700 dark:text-orange-300',
  observability: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  automation: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
  documents: 'bg-blue-500/10 text-blue-700 dark:text-blue-300',
};

export const IntegrationIcon = ({
  icon,
  category,
  size = 'md',
  className,
}: {
  icon: string;
  category?: IntegrationCategoryId | string;
  size?: 'md' | 'lg';
  className?: string;
}) => {
  const Icon = ICONS[icon] || Plug;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-xl',
        size === 'lg' ? 'h-14 w-14' : 'h-11 w-11',
        TONES[category || ''] || 'bg-muted text-foreground',
        className
      )}
    >
      <Icon className={size === 'lg' ? 'h-7 w-7' : 'h-5 w-5'} />
    </span>
  );
};
