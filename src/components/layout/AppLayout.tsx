
import React, { Suspense } from "react";
import { Link, Outlet, useLocation } from "react-router";
import { Header } from "@/components/layout/Header";
import { EnterpriseSidebar } from "@/components/layout/EnterpriseSidebar";
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { Bot } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { isStaff } from "@/lib/permissions";
import { OPEN_ASSISTANT_EVENT } from "@/lib/assistant-events";
import { registerThisDevice } from "@/lib/device-registration";
import { MaintenanceGate } from "@/components/layout/MaintenanceGate";

// The assistant panel is only downloaded when someone opens it.
const AIAssistant = React.lazy(() => import("@/components/ai/AIAssistant"));


// Shown inside the app shell while a lazily loaded page downloads, so the sidebar stays mounted.
const PageFallback: React.FC = () => (
  <div
    role="status"
    aria-live="polite"
    className="flex min-h-[40vh] items-center justify-center text-sm text-muted-foreground"
  >
    Loading…
  </div>
);

const SEGMENT_LABELS: Record<string, string> = {
  dashboard: 'Dashboard',
  tickets: 'Tickets',
  new: 'New',
  edit: 'Edit',
  kanban: 'Kanban board',
  'knowledge-base': 'Knowledge base',
  editor: 'Editor',
  cmdb: 'Assets',
  users: 'Users',
  settings: 'Settings',
  'custom-fields': 'Custom fields',
  notifications: 'Notifications',
  integrations: 'Integrations',
  ai: 'AI assistant',
  email: 'Email',
  sla: 'SLA management',
  reports: 'Reports',
  dashboards: 'Dashboards',
  'dashboard-builder': 'Dashboard builder',
  'analytics-pro': 'Analytics',
  calendar: 'Calendar',
  workflows: 'Workflows',
  admin: 'Admin',
  configuration: 'Configuration',
  'audit-logs': 'Audit logs',
  'tenant-management': 'Tenants',
  'ops-center': 'Operations center',
  'security-center': 'Security center',
  'agent-assignments': 'Agent assignments',
  profile: 'Profile',
  help: 'Help & docs',
  plan: 'Plan & usage',
  search: 'Search',
  onboarding: 'Onboarding',
  'canned-responses': 'Canned responses',
  'api-keys': 'API keys',
  webhooks: 'Webhooks',
  security: 'Security',
  'system-configuration': 'System configuration',
  general: 'General',
  categories: 'Ticket categories',
  'email-templates': 'Email templates',
  'organization-notifications': 'Organization notifications',
  'file-storage': 'File storage',
  'data-import': 'Data import',
  performance: 'Performance',
  'security-hardening': 'Security hardening',
  basic: 'Basic workflows',
  advanced: 'Advanced workflows',
  enterprise: 'Enterprise workflows',
  'impact-analysis': 'Impact analysis',
  'workflow-canvas': 'Workflow canvas',
  'professional-workflow': 'Professional workflow',
  debug: 'Debug',
  article: 'Article',
  'enterprise-settings': 'Settings',
};

// Segments that are not pages of their own (no route at that path): shown as text, never as a link.
const NON_LINK_PATHS = new Set(['/knowledge-base/article', '/debug']);

const sentenceCase = (value: string) => {
  const text = decodeURIComponent(value).replace(/[-_]+/g, ' ').trim().toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

// Label for the id segment that follows a parent segment (ticket number, article, dashboard ...).
function idLabel(parent: string | undefined, segment: string): string {
  switch (parent) {
    case 'tickets': return decodeURIComponent(segment);
    case 'article':
    case 'knowledge-base': return 'Article';
    case 'editor': return 'Edit article';
    case 'dashboards': return 'Dashboard';
    case 'shared-report': return 'Shared report';
    default: return 'Details';
  }
}

/** Breadcrumb trail derived from the URL, with real labels for every page and for the id segments. */
export function buildCrumbs(pathname: string): Array<{ label: string; to: string }> {
  const segments = pathname.split('/').filter(Boolean);
  const crumbs: Array<{ label: string; to: string }> = [];
  segments.forEach((segment, index) => {
    const to = '/' + segments.slice(0, index + 1).join('/');
    const parent = segments[index - 1];
    // `/knowledge-base/editor` on its own is the "new article" page
    if (segment === 'editor' && index === segments.length - 1) {
      crumbs.push({ label: 'New article', to });
      return;
    }
    // `/tickets/new` reads better as "New ticket"
    if (segment === 'new' && parent === 'tickets') {
      crumbs.push({ label: 'New ticket', to });
      return;
    }
    // `/knowledge-base/editor/:id` is a single crumb ("Edit article"), not "Editor / Details"
    if (parent === 'editor') {
      crumbs[crumbs.length - 1] = { label: 'Edit article', to };
      return;
    }
    // `/knowledge-base/article/:id` is a single crumb ("Article"), the segment "article" is not a page
    if (parent === 'article') {
      crumbs[crumbs.length - 1] = { label: 'Article', to };
      return;
    }
    const known = SEGMENT_LABELS[segment];
    if (known) crumbs.push({ label: known, to });
    else if (index > 0 && !/^[a-z-]+$/.test(segment)) crumbs.push({ label: idLabel(parent, segment), to });
    else if (index > 0 && parent === 'knowledge-base') crumbs.push({ label: 'Article', to });
    else crumbs.push({ label: sentenceCase(segment), to });
  });
  return crumbs;
}

const Breadcrumbs: React.FC = () => {
  const { pathname } = useLocation();
  const segments = pathname.split('/').filter(Boolean);
  // Help & docs has its own in-page navigation (library list and a back link)
  if (segments.length < 2 || segments[0] === 'help') return null;

  const crumbs = buildCrumbs(pathname);

  return (
    <nav aria-label="Breadcrumb" className="mb-4 text-sm text-muted-foreground">
      <ol className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
        {crumbs.map((crumb, index) => (
          <li key={crumb.to} className="flex min-w-0 items-center gap-1">
            {index > 0 && <span aria-hidden="true">/</span>}
            {index === crumbs.length - 1 ? (
              <span aria-current="page" className="truncate text-foreground">{crumb.label}</span>
            ) : NON_LINK_PATHS.has(crumb.to) ? (
              <span className="truncate">{crumb.label}</span>
            ) : (
              <Link to={crumb.to} className="inline-flex min-h-[44px] items-center truncate hover:text-foreground hover:underline">{crumb.label}</Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
};

export const AppLayout: React.FC = () => {
  const { user } = useAuth();
  const staff = isStaff(user?.role);
  const [assistantOpen, setAssistantOpen] = React.useState(false);

  React.useEffect(() => {
    if (user) void registerThisDevice();
  }, [user]);

  React.useEffect(() => {
    const open = () => setAssistantOpen(true);
    window.addEventListener(OPEN_ASSISTANT_EVENT, open);
    return () => window.removeEventListener(OPEN_ASSISTANT_EVENT, open);
  }, []);

  return (
    <SidebarProvider 
      style={{
        "--sidebar-width-icon": "5rem",
      } as React.CSSProperties}
    >
      <div className="min-h-screen bg-background flex w-full">
        <EnterpriseSidebar />
        <SidebarInset>
          <Header />
          <div className="min-w-0 flex-1 overflow-auto">
            <div className="h-full p-3 pb-24 sm:p-4 sm:pb-24 lg:p-6 lg:pb-24">
              <MaintenanceGate>
                <Breadcrumbs />
                <Suspense fallback={<PageFallback />}>
                  <Outlet />
                </Suspense>
              </MaintenanceGate>
            </div>
          </div>
        </SidebarInset>
      </div>
      {staff && (
        <>
          <Button
            type="button"
            size="icon"
            onClick={() => setAssistantOpen(true)}
            aria-label="Open the AI assistant"
            className="fixed right-4 z-40 h-14 w-14 rounded-full shadow-lg"
            style={{ bottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))' }}
          >
            <Bot className="h-6 w-6" aria-hidden="true" />
          </Button>
          {assistantOpen && (
            <Suspense fallback={null}>
              <AIAssistant open={assistantOpen} onOpenChange={setAssistantOpen} />
            </Suspense>
          )}
        </>
      )}
    </SidebarProvider>
  );
};
