import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAuth } from '@/contexts/AuthContext';
import { isStaff } from '@/lib/permissions';
import { apiClient } from '@/lib/api-client';
import { useEffectiveTenant } from '@/hooks/useTenant';
import {
  User,
  Bell,
  Users,
  SlidersHorizontal,
  Settings,
  Clock,
  Workflow,
  ScrollText,
  Building2,
  Search,
  Plug,
  MessageSquareText,
  Key,
  Webhook,
  FolderOpen,
  Mail,
  HardDrive,
  Cog,
  BellRing,
  Sparkles,
  type LucideIcon,
  ShieldCheck,
  Gauge,
  BookOpen,
  TrendingUp,
  Database,
  Star,
  CheckCircle2,
  Circle,
  ChevronRight,
  HelpCircle,
  Wrench,
  AlertTriangle,
  RefreshCw,
  BarChart3,
  LayoutDashboard,
  FileText,
} from 'lucide-react';

type AccessLevel = 'user' | 'staff' | 'admin' | 'global_admin';

type Category = 'system' | 'business' | 'security' | 'advanced';

interface SettingsModule {
  id: string;
  title: string;
  description: string;
  icon: LucideIcon;
  group: 'Account' | 'Organization' | 'Administration';
  category: Category;
  accessLevel: AccessLevel;
  route: string;
  /** Extra destinations shown as links inside the card (the card then is not one big link). */
  links?: { label: string; route: string; icon: LucideIcon }[];
  /** Cards with their own body (live status) instead of the plain description. */
  kind?: 'maintenance';
}

const CATEGORIES: { id: Category; label: string; icon: LucideIcon }[] = [
  { id: 'system', label: 'System', icon: Settings },
  { id: 'business', label: 'Business', icon: Building2 },
  { id: 'security', label: 'Security', icon: ShieldCheck },
  { id: 'advanced', label: 'Advanced', icon: SlidersHorizontal },
];

/** Row of GET /api/tenant/setup-status. */
interface SetupItem {
  key: string;
  label: string;
  configured: boolean;
  count?: number;
  detail: string;
  path: string;
}
interface MigrationStatus {
  applied: number;
  pending: number;
  latest: string | null;
  pendingItems?: string[];
}
interface PlatformStatus {
  maintenance: { enabled: boolean; message?: string };
  planEnforcement?: boolean;
}

const FAVORITES_KEY = 'settings-favorites';

const ADMIN_ROLES = ['admin', 'tenant_admin', 'global_admin'];

const settingsModules: SettingsModule[] = [
  {
    id: 'profile',
    title: 'Profile',
    description: 'Your name, password and personal details.',
    icon: User,
    group: 'Account',
    category: 'system',
    accessLevel: 'user',
    route: '/profile',
  },
  {
    id: 'notification-preferences',
    title: 'Notification preferences',
    description: 'Choose which updates you get and how.',
    icon: Bell,
    group: 'Account',
    category: 'business',
    accessLevel: 'user',
    route: '/settings/notifications',
  },
  {
    id: 'general',
    title: 'General',
    description: 'Organization name, logo, time zone and business hours.',
    icon: Building2,
    group: 'Organization',
    category: 'system',
    accessLevel: 'admin',
    route: '/settings/general',
  },
  {
    id: 'ticket-categories',
    title: 'Ticket categories',
    description: 'The categories people choose when they open a ticket.',
    icon: FolderOpen,
    group: 'Organization',
    category: 'business',
    accessLevel: 'admin',
    route: '/settings/categories',
  },
  {
    id: 'email-templates',
    title: 'Email templates',
    description: 'Write, preview and test notification messages.',
    icon: Mail,
    group: 'Organization',
    category: 'business',
    accessLevel: 'admin',
    route: '/settings/email-templates',
  },
  {
    id: 'organization-notifications',
    title: 'Organization notifications',
    description: 'Connect email and decide which ticket events notify people.',
    icon: BellRing,
    group: 'Organization',
    category: 'business',
    accessLevel: 'admin',
    route: '/settings/organization-notifications',
  },
  {
    id: 'users',
    title: 'Users and roles',
    description: 'Invite people and manage what they can do.',
    icon: Users,
    group: 'Organization',
    category: 'security',
    accessLevel: 'admin',
    route: '/users',
  },
  {
    id: 'ticket-configuration',
    title: 'Configuration',
    description: 'Status workflows, priority levels and the configuration API reference.',
    icon: Settings,
    group: 'Organization',
    category: 'system',
    accessLevel: 'admin',
    route: '/admin/configuration',
  },
  {
    id: 'custom-fields',
    title: 'Custom fields',
    description: 'Add your own fields to tickets.',
    icon: SlidersHorizontal,
    group: 'Organization',
    category: 'business',
    accessLevel: 'admin',
    route: '/settings/custom-fields',
  },
  {
    id: 'canned-responses',
    title: 'Canned responses',
    description: 'Reusable replies with placeholders.',
    icon: MessageSquareText,
    group: 'Organization',
    category: 'business',
    accessLevel: 'staff',
    route: '/settings/canned-responses',
  },
  {
    id: 'security',
    title: 'Security',
    description: 'Two-factor sign-in, password rules, allowed networks and single sign-on.',
    icon: ShieldCheck,
    group: 'Organization',
    category: 'security',
    accessLevel: 'admin',
    route: '/settings/security',
  },
  {
    id: 'sla',
    title: 'SLA policies',
    description: 'Response and resolution targets.',
    icon: Clock,
    group: 'Organization',
    category: 'business',
    accessLevel: 'admin',
    route: '/sla',
  },
  {
    id: 'integrations',
    title: 'Integrations',
    description: 'Connect chat, source control and messaging tools.',
    icon: Plug,
    group: 'Organization',
    category: 'advanced',
    accessLevel: 'admin',
    route: '/settings/integrations',
  },
  {
    id: 'data-import',
    title: 'Data import and export',
    description: 'Bring in tickets, users, assets, articles and assignments from CSV, Excel or JSON, and export them.',
    icon: Database,
    group: 'Organization',
    category: 'advanced',
    accessLevel: 'admin',
    route: '/settings/data-import',
  },
  {
    id: 'api-keys',
    title: 'API access',
    description: 'API keys for scripts and OAuth applications for integrations.',
    icon: Key,
    group: 'Organization',
    category: 'advanced',
    accessLevel: 'admin',
    route: '/settings/api-keys',
  },
  {
    id: 'webhooks',
    title: 'Webhooks',
    description: 'Send ticket events to your own systems.',
    icon: Webhook,
    group: 'Organization',
    category: 'advanced',
    accessLevel: 'admin',
    route: '/settings/webhooks',
  },
  {
    id: 'workflows',
    title: 'Automation and rules',
    description: 'Workflows, business rules and triggers that automate routine ticket handling.',
    icon: Workflow,
    group: 'Organization',
    category: 'advanced',
    accessLevel: 'admin',
    route: '/workflows',
  },
  {
    id: 'email-delivery',
    title: 'Email',
    description: 'The mail server or SendGrid account your organization sends email through, and the sender address.',
    icon: Mail,
    group: 'Organization',
    category: 'advanced',
    accessLevel: 'admin',
    route: '/settings/email',
  },
  {
    id: 'ai-assistant',
    title: 'AI assistant',
    description: 'Your AI provider, model and key for reply drafts and summaries, with limits and usage.',
    icon: Sparkles,
    group: 'Organization',
    category: 'advanced',
    accessLevel: 'admin',
    route: '/settings/ai',
  },
  {
    id: 'file-storage',
    title: 'File storage',
    description: 'Where attachments are kept, size limits and allowed file types.',
    icon: HardDrive,
    group: 'Administration',
    category: 'system',
    accessLevel: 'admin',
    route: '/settings/file-storage',
  },
  {
    id: 'system-configuration',
    title: 'System configuration',
    description: 'See which ticket settings are customized or use the default.',
    icon: Cog,
    group: 'Administration',
    category: 'system',
    accessLevel: 'admin',
    route: '/settings/system-configuration',
  },
  {
    id: 'notification-center',
    title: 'Notification center',
    description: 'Templates and delivery for system notifications.',
    icon: Bell,
    group: 'Administration',
    category: 'business',
    accessLevel: 'admin',
    route: '/admin/notifications',
  },
  {
    id: 'plan-usage',
    title: 'Plan and usage',
    description: 'Your plan, usage against its limits and invoices.',
    icon: Gauge,
    group: 'Administration',
    category: 'system',
    accessLevel: 'admin',
    route: '/settings/plan',
  },
  {
    id: 'help-docs',
    title: 'Help and docs',
    description: 'Guides for using and configuring FlowTicket.',
    icon: BookOpen,
    group: 'Account',
    category: 'system',
    accessLevel: 'user',
    route: '/help',
  },
  {
    id: 'audit-logs',
    title: 'Audit logs',
    description: 'Review who changed what and when.',
    icon: ScrollText,
    group: 'Administration',
    category: 'security',
    accessLevel: 'admin',
    route: '/audit-logs',
  },
  {
    id: 'reporting-analytics',
    title: 'Reporting and analytics',
    description: 'Dashboards, custom reports and analytics for your tickets.',
    icon: TrendingUp,
    group: 'Organization',
    category: 'business',
    accessLevel: 'staff',
    route: '/analytics-pro',
    links: [
      { label: 'Analytics', route: '/analytics-pro', icon: BarChart3 },
      { label: 'Reports', route: '/reports', icon: FileText },
      { label: 'Dashboards', route: '/dashboards', icon: LayoutDashboard },
      { label: 'Dashboard builder', route: '/dashboard-builder', icon: SlidersHorizontal },
    ],
  },
  {
    id: 'system-maintenance',
    title: 'System maintenance',
    description: 'Backups, database migrations and maintenance mode.',
    icon: Wrench,
    group: 'Administration',
    category: 'advanced',
    accessLevel: 'admin',
    route: '/admin?tab=settings',
    kind: 'maintenance',
  },
  {
    id: 'tenant-configuration',
    title: 'Tenant configuration',
    description: 'User approvals, subscriptions and platform settings for every organization.',
    icon: Database,
    group: 'Administration',
    category: 'system',
    accessLevel: 'global_admin',
    route: '/admin',
  },
  {
    id: 'tenants',
    title: 'Tenants',
    description: 'Create and manage organizations.',
    icon: Building2,
    group: 'Administration',
    category: 'system',
    accessLevel: 'global_admin',
    route: '/tenant-management',
  },
];

const GROUPS: SettingsModule['group'][] = ['Account', 'Organization', 'Administration'];

const readFavorites = (): string[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
};

/** Real "what is configured" overview of the organization (GET /api/tenant/setup-status). */
const ConfigurationStatus: React.FC = () => {
  const [items, setItems] = useState<SetupItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    setItems(null);
    try {
      const res = await apiClient.get<{ items?: SetupItem[] }>('/api/tenant/setup-status');
      setItems(Array.isArray(res?.items) ? res.items : []);
    } catch {
      setError("The configuration status couldn't be loaded.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const done = items?.filter((i) => i.configured).length ?? 0;
  const total = items?.length ?? 0;
  const percent = total ? Math.round((done / total) * 100) : 0;

  return (
    <Card aria-labelledby="configuration-status-title">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle id="configuration-status-title" className="text-base">Configuration status</CardTitle>
          {items && total > 0 && (
            <span className="text-sm text-muted-foreground" aria-live="polite">
              {done} of {total} configured
            </span>
          )}
        </div>
        <CardDescription>What is set up in your organization, based on your actual data.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-destructive" aria-hidden={true} />
              {error}
            </span>
            <Button variant="outline" size="sm" className="min-h-[44px]" onClick={() => void load()}>
              <RefreshCw className="mr-2 h-4 w-4" aria-hidden={true} />
              Try again
            </Button>
          </div>
        )}
        {!error && !items && (
          <div className="space-y-3" aria-busy="true" aria-label="Loading configuration status">
            <Skeleton className="h-2 w-full" />
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-8">
              {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-14" />)}
            </div>
          </div>
        )}
        {items && total === 0 && <p className="text-sm text-muted-foreground">Nothing to report yet.</p>}
        {items && total > 0 && (
          <>
            <Progress value={percent} className="h-2" aria-label="Configuration progress" />
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-4">
              {items.map((item) => (
                <li key={item.key}>
                  <Link
                    to={item.path}
                    className="flex min-h-[44px] items-center gap-3 rounded-lg border bg-card p-3 transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {item.configured ? (
                      <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="Configured" />
                    ) : (
                      <Circle className="h-5 w-5 shrink-0 text-muted-foreground" aria-label="Not configured" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{item.label}</span>
                      <span className="block truncate text-xs text-muted-foreground">{item.detail}</span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden={true} />
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
};

/** Body of the System maintenance card: backup mechanism (docs), migrations and maintenance mode (platform admins). */
const MaintenanceBody: React.FC<{ isPlatformAdmin: boolean }> = ({ isPlatformAdmin }) => {
  const [migrations, setMigrations] = useState<MigrationStatus | null>(null);
  const [platform, setPlatform] = useState<PlatformStatus | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!isPlatformAdmin) return;
    let cancelled = false;
    Promise.all([
      apiClient.get<MigrationStatus>('/api/tenant/system/migrations'),
      apiClient.get<PlatformStatus>('/api/platform/status'),
    ])
      .then(([m, p]) => {
        if (cancelled) return;
        setMigrations(m);
        setPlatform(p);
      })
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
    };
  }, [isPlatformAdmin]);

  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">
        Self-hosted installs back up with <code className="rounded bg-muted px-1 py-0.5 text-xs">./install.sh backup</code> and
        restore with <code className="rounded bg-muted px-1 py-0.5 text-xs">./install.sh restore</code>. A backup holds the
        database and the attachments.{' '}
        <Link to="/help" className="font-medium text-primary underline-offset-4 hover:underline">Read the deployment guide</Link>
      </p>
      {!isPlatformAdmin && (
        <p className="rounded-lg bg-muted/60 p-3 text-muted-foreground">
          Database migrations and maintenance mode are managed by platform administrators.
        </p>
      )}
      {isPlatformAdmin && error && (
        <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3">
          Migration and maintenance status could not be loaded.
        </p>
      )}
      {isPlatformAdmin && !error && !migrations && <Skeleton className="h-16 w-full" aria-label="Loading status" />}
      {isPlatformAdmin && migrations && (
        <dl className="grid grid-cols-2 gap-3 rounded-lg bg-muted/60 p-3">
          <div>
            <dt className="text-xs text-muted-foreground">Migrations</dt>
            <dd className="font-medium">
              {migrations.applied} applied
              {migrations.pending > 0 ? <span className="text-amber-700 dark:text-amber-400">, {migrations.pending} pending</span> : ', up to date'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Maintenance mode</dt>
            <dd className="font-medium">{platform?.maintenance?.enabled ? 'On' : 'Off'}</dd>
          </div>
          {migrations.latest && (
            <div className="col-span-2 truncate text-xs text-muted-foreground">Latest: {migrations.latest}</div>
          )}
        </dl>
      )}
      {isPlatformAdmin && (
        <Button asChild variant="outline" className="min-h-[44px]">
          <Link to="/admin?tab=settings">
            Open maintenance mode
            <ChevronRight className="ml-1 h-4 w-4" aria-hidden={true} />
          </Link>
        </Button>
      )}
    </div>
  );
};

const HelpDialog: React.FC<{ open: boolean; onOpenChange: (open: boolean) => void }> = ({ open, onOpenChange }) => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-w-xl">
      <DialogHeader>
        <DialogTitle>Using settings</DialogTitle>
        <DialogDescription>How to find and organize the settings you need.</DialogDescription>
      </DialogHeader>
      <ul className="space-y-3 text-sm">
        <li><span className="font-medium">Search.</span> Type a name or a keyword such as "email" or "security". Press Command K (Ctrl K) to jump to the search box and Escape to clear it.</li>
        <li><span className="font-medium">Categories.</span> System covers the basics, Business covers tickets and communication, Security covers access and auditing, Advanced covers automation and integrations.</li>
        <li><span className="font-medium">Favorites.</span> Star a setting to pin it to your own Favorites tab. Favorites are stored in this browser.</li>
        <li><span className="font-medium">Access.</span> You only see settings your role can change. Platform-wide settings are for global administrators.</li>
        <li><span className="font-medium">More help.</span> <Link to="/help" className="text-primary underline-offset-4 hover:underline" onClick={() => onOpenChange(false)}>Open the documentation</Link>.</li>
      </ul>
    </DialogContent>
  </Dialog>
);

export const EnterpriseSettingsHub: React.FC = () => {
  const { user } = useAuth();
  const { tenantName } = useEffectiveTenant();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'all' | 'favorites' | Category>('all');
  const [favorites, setFavorites] = useState<string[]>(readFavorites);
  const [helpOpen, setHelpOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const role = user?.role || '';
  const isAdmin = ADMIN_ROLES.includes(role);
  const isPlatformAdmin = role === 'global_admin';
  const canAccess = useCallback(
    (level: AccessLevel) => {
      if (level === 'user') return true;
      if (level === 'staff') return isStaff(role);
      if (level === 'admin') return ADMIN_ROLES.includes(role);
      return role === 'global_admin';
    },
    [role]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const toggleFavorite = (id: string) => {
    setFavorites((current) => {
      const next = current.includes(id) ? current.filter((f) => f !== id) : [...current, id];
      try {
        localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable: favorites last for this visit only */
      }
      return next;
    });
  };

  const accessible = useMemo(() => settingsModules.filter((m) => canAccess(m.accessLevel)), [canAccess]);
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return accessible.filter((m) => {
      if (tab === 'favorites' && !favorites.includes(m.id)) return false;
      if (tab !== 'all' && tab !== 'favorites' && m.category !== tab) return false;
      return !term || m.title.toLowerCase().includes(term) || m.description.toLowerCase().includes(term)
        || !!m.links?.some((l) => l.label.toLowerCase().includes(term));
    });
  }, [accessible, query, tab, favorites]);

  const countFor = (c: Category) => accessible.filter((m) => m.category === c).length;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        {tenantName ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Building2 className="h-4 w-4" aria-hidden={true} />
            {tenantName}
          </p>
        ) : (
          <span />
        )}
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden={true} />
            <Input
              ref={searchRef}
              type="search"
              aria-label="Search settings"
              placeholder="Search settings"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
              className="h-11 pl-9"
            />
          </div>
          <Button variant="outline" className="min-h-[44px] shrink-0" onClick={() => setHelpOpen(true)}>
            <HelpCircle className="mr-2 h-4 w-4" aria-hidden={true} />
            Help
          </Button>
        </div>
      </div>

      {isAdmin && <ConfigurationStatus />}

      <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="all" className="min-h-[44px]">All</TabsTrigger>
          {CATEGORIES.map((c) => (
            <TabsTrigger key={c.id} value={c.id} className="min-h-[44px] gap-2">
              <c.icon className="h-4 w-4" aria-hidden={true} />
              {c.label}
              <span className="text-xs text-muted-foreground">{countFor(c.id)}</span>
            </TabsTrigger>
          ))}
          {favorites.length > 0 && (
            <TabsTrigger value="favorites" className="min-h-[44px] gap-2">
              <Star className="h-4 w-4" aria-hidden={true} />
              Favorites
              <span className="text-xs text-muted-foreground">{favorites.filter((f) => accessible.some((m) => m.id === f)).length}</span>
            </TabsTrigger>
          )}
        </TabsList>
      </Tabs>

      {GROUPS.map((group) => {
        const items = visible.filter((m) => m.group === group);
        if (items.length === 0) return null;
        return (
          <section key={group} aria-labelledby={`settings-group-${group}`} className="space-y-3">
            <h2 id={`settings-group-${group}`} className="text-sm font-medium uppercase tracking-wide text-muted-foreground">
              {group}
            </h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
              {items.map((module) => {
                const starred = favorites.includes(module.id);
                const header = (
                  <>
                    <div className="mb-2 flex items-center justify-between pr-10">
                      <module.icon className="h-5 w-5 text-primary" aria-hidden={true} />
                      {module.accessLevel === 'global_admin' && (
                        <Badge variant="outline" className="text-xs">Global admin</Badge>
                      )}
                    </div>
                    <CardTitle className="text-base">{module.title}</CardTitle>
                  </>
                );
                const plain = !module.links && !module.kind;
                return (
                  <div key={module.id} className={module.kind === 'maintenance' ? 'relative h-full sm:col-span-2 lg:col-span-3' : 'relative h-full'}>
                    {plain ? (
                      <Link to={module.route} className="block h-full rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <Card className="h-full transition-colors hover:bg-muted/50">
                          <CardHeader>
                            {header}
                            <CardDescription>{module.description}</CardDescription>
                          </CardHeader>
                        </Card>
                      </Link>
                    ) : (
                      <Card className="h-full">
                        <CardHeader>
                          {header}
                          <CardDescription>{module.description}</CardDescription>
                        </CardHeader>
                        <CardContent>
                          {module.links && (
                            <ul className="grid grid-cols-2 gap-2">
                              {module.links.map((l) => (
                                <li key={l.route}>
                                  <Button asChild variant="outline" className="h-auto min-h-[44px] w-full justify-start whitespace-normal py-2 text-left">
                                    <Link to={l.route}>
                                      <l.icon className="mr-2 h-4 w-4 shrink-0" aria-hidden={true} />
                                      <span>{l.label}</span>
                                    </Link>
                                  </Button>
                                </li>
                              ))}
                            </ul>
                          )}
                          {module.kind === 'maintenance' && <MaintenanceBody isPlatformAdmin={isPlatformAdmin} />}
                        </CardContent>
                      </Card>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="absolute right-2 top-2 h-11 w-11"
                      aria-pressed={starred}
                      aria-label={`${starred ? 'Remove' : 'Add'} ${module.title} ${starred ? 'from' : 'to'} favorites`}
                      onClick={() => toggleFavorite(module.id)}
                    >
                      <Star className={starred ? 'h-4 w-4 fill-amber-400 text-amber-500' : 'h-4 w-4 text-muted-foreground'} aria-hidden={true} />
                    </Button>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      {visible.length === 0 && (
        <div className="py-12 text-center">
          <h3 className="font-medium">{tab === 'favorites' ? 'No favorites yet' : 'No settings found'}</h3>
          <p className="text-sm text-muted-foreground">
            {tab === 'favorites' ? 'Star a setting to find it here.' : 'Try a different search or category.'}
          </p>
        </div>
      )}

      <HelpDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </div>
  );
};

export default EnterpriseSettingsHub;
