import React from 'react';
import { NavLink, useLocation } from 'react-router';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sidebar as ShadcnSidebar,
  SidebarContent,
  SidebarHeader,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarMenuBadge,
  useSidebar,
} from '@/components/ui/sidebar';
import { useAuth } from '@/contexts/AuthContext';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { hasLevel, isCustomer, isStaff, roleLabel, type AccessLevel } from '@/lib/permissions';
import { OPEN_ASSISTANT_EVENT } from '@/lib/assistant-events';
import { InviteUserFlow } from '@/components/users/InviteUserFlow';
import { NewNotificationDialog } from '@/components/notifications/NewNotificationDialog';
import { 
  LayoutDashboard, 
  Ticket, 
  Users, 
  Settings, 
  BarChart3, 
  Workflow,
  Building2,
  Database,
  UserCog,
  Kanban,
  GitBranch,
  ChevronDown,
  ChevronRight,
  Plus,
  Search,
  Bell,
  HelpCircle,
  LogOut,
  User,
  Shield,
  Zap,
  TrendingUp,
  FileText,
  Calendar,
  FolderPlus,
  UserPlus,
  Globe,
  Clock,
  BookOpen,
  ScrollText,
  MapPin,
  Activity,
  ShieldCheck,
  Bot,
  Gauge,
  Network,
  ShieldAlert,
  Plug,
  FileUp,
} from 'lucide-react';

interface NavItem {
  title: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string | number;
  /** Minimum access level (see lib/permissions.ts); items without one are staff-only */
  level?: AccessLevel;
  description?: string;
  isNew?: boolean;
  isPro?: boolean;
}

interface NavGroup {
  title: string;
  items: NavItem[];
  icon?: React.ComponentType<{ className?: string }>;
  defaultOpen?: boolean;
  level?: AccessLevel;
}


// Four short groups. Each can be collapsed (the choice is remembered); the group holding the current page is always open.
interface CreateOption {
  title: string;
  /** Page that opens the create flow. Options with an `action` open a dialog instead. */
  href: string;
  action?: 'invite-user' | 'new-notification';
  icon: React.ComponentType<{ className?: string }>;
  description: string;
  level?: AccessLevel;
}

const createOptions: CreateOption[] = [
  { title: 'New ticket', href: '/tickets/new', icon: Ticket, description: 'Open a support ticket', level: 'any' },
  { title: 'New article', href: '/knowledge-base/editor', icon: BookOpen, description: 'Write a knowledge base article', level: 'staff' },
  { title: 'New workflow', href: '/workflows?tab=basic', icon: Workflow, description: 'Build an automation with the basic builder', level: 'admin' },
  { title: 'New user', href: '/users', action: 'invite-user', icon: UserPlus, description: 'Invite a team member', level: 'admin' },
  { title: 'New notification', href: '/admin/notifications', action: 'new-notification', icon: Bell, description: 'Send an announcement to your organization', level: 'admin' },
  { title: 'New tenant', href: '/tenant-management?new=1', icon: Globe, description: 'Create an organization', level: 'global' },
];

const navGroups: NavGroup[] = [
  {
    title: 'Work',
    items: [
      { title: 'Dashboard', href: '/dashboard', icon: LayoutDashboard, description: 'Main overview and quick stats' },
      { title: 'Tickets', href: '/tickets', icon: Ticket, description: 'View and manage tickets', level: 'any' },
      { title: 'Kanban board', href: '/kanban', icon: Kanban, description: 'Visual project management' },
      { title: 'Calendar', href: '/calendar', icon: Calendar, description: 'Due dates, SLA deadlines and scheduled automations' },
      { title: 'Knowledge base', href: '/knowledge-base', icon: BookOpen, description: 'Articles and how-to guides', level: 'any' },
      { title: 'Notifications', href: '/settings/notifications', icon: Bell, description: 'Notification preferences', level: 'any' },
    ],
  },
  {
    title: 'Insights',
    items: [
      { title: 'Reports', href: '/reports', icon: FileText, description: 'Ticket and performance reports' },
      { title: 'Analytics', href: '/analytics-pro', icon: TrendingUp, description: 'Trends, live metrics and forecasts' },
      { title: 'Dashboards', href: '/dashboards', icon: BarChart3, description: 'Custom dashboards and insights' },
      { title: 'Operations center', href: '/ops-center', icon: Activity, description: 'Ticket health and workload forecast', level: 'admin' },
    ],
  },
  {
    title: 'Manage',
    items: [
      { title: 'Users', href: '/users', icon: Users, description: 'Manage users and permissions', level: 'admin' },
      { title: 'SLA management', href: '/sla', icon: Clock, description: 'Service level agreements', level: 'admin' },
      { title: 'Workflows', href: '/workflows', icon: Workflow, description: 'Automation with basic and visual builders', level: 'admin' },
      { title: 'Integrations', href: '/settings/integrations', icon: Plug, description: 'Connect Slack, Teams, Jira, ServiceNow, GitHub and more', level: 'admin' },
      { title: 'Data import', href: '/settings/data-import', icon: FileUp, description: 'Import and export tickets, users, assets and articles', level: 'admin' },
      { title: 'CMDB', href: '/cmdb', icon: Database, description: 'Configuration management', level: 'admin' },
      { title: 'Agent assignments', href: '/agent-assignments', icon: MapPin, description: 'Zone and region agent management', level: 'admin' },
    ],
  },
  {
    title: 'Administration',
    items: [
      { title: 'Audit logs', href: '/audit-logs', icon: ScrollText, description: 'Review system activity', level: 'admin' },
      { title: 'Notification center', href: '/admin/notifications', icon: Bell, description: 'Templates and delivery for system notifications', level: 'admin' },
      { title: 'Security center', href: '/security-center', icon: ShieldCheck, description: 'Sign-in and access events', level: 'admin' },
      { title: 'Security hardening', href: '/admin/security-hardening', icon: ShieldAlert, description: 'Scans, threats and compliance reports', level: 'admin' },
      { title: 'Performance', href: '/admin/performance', icon: Gauge, description: 'Cache, database suggestions and load tests', level: 'admin' },
      { title: 'Impact analysis', href: '/impact-analysis', icon: Network, description: 'What depends on a service and what a change touches', level: 'staff' },
      { title: 'Admin', href: '/admin', icon: Shield, description: 'Operations across organizations', level: 'global' },
      { title: 'Tenants', href: '/tenant-management', icon: Building2, description: 'Organizations on this server', level: 'global' },
      { title: 'Settings', href: '/settings', icon: Settings, description: 'Organization and account settings', level: 'admin' },
    ],
  },
];

// Customers (role viewer) get a trimmed experience: their tickets, a new ticket, the knowledge base and their profile.
const customerNavGroups: NavGroup[] = [
  {
    title: 'Support',
    defaultOpen: true,
    items: [
      { title: 'My tickets', href: '/tickets', icon: Ticket, description: 'Tickets you have opened', level: 'any' },
      { title: 'New ticket', href: '/tickets/new', icon: Plus, description: 'Ask the support team for help', level: 'any' },
      { title: 'Knowledge base', href: '/knowledge-base', icon: BookOpen, description: 'Articles and how-to guides', level: 'any' },
      { title: 'Profile', href: '/profile', icon: User, description: 'Your account and password', level: 'any' },
    ],
  },
];


export function EnterpriseSidebar() {
  const location = useLocation();
  
  // Safely get auth context
  let user = null;
  let userRole = null;
  let logout = null;
  
  try {
    const authContext = useAuth();
    user = authContext.user;
    userRole = authContext.user?.role || null;
    logout = authContext.logout;
  } catch (error) {
    // Sidebar renders without a user when the auth context is missing
    user = null;
  }

  const [helpOpen, setHelpOpen] = React.useState(false);
  const [createDialog, setCreateDialog] = React.useState<'invite-user' | 'new-notification' | null>(null);

  const handleLogout = async () => {
    try {
      if (logout) {
        await logout();
      }
    } catch (error) {
      console.error('Logout error:', error);
    }
  };

  const customer = isCustomer(userRole);
  // Items without an explicit level are staff-only; a missing role never widens access (it counts as customer).
  const hasRole = (level?: AccessLevel) => hasLevel(userRole, level ?? 'staff');

  const isActive = (href: string) => {
    // Exact match for the href
    if (location.pathname === href) return true;
    
    // Only specific parent routes should match their children
    // This prevents /admin from matching /admin/notifications
    const parentRoutes = ['/tickets', '/users', '/cmdb', '/settings'];
    // '/tickets/new' has its own entry in the customer menu
    if (href === '/tickets' && location.pathname === '/tickets/new' && customer) return false;
    
    if (parentRoutes.includes(href) && location.pathname.startsWith(href + '/')) {
      return true;
    }
    
    return false;
  };

  const getUserDisplayName = () => {
    if (!user) return 'User';
    return user.first_name ? `${user.first_name} ${user.last_name || ''}`.trim() : user.email;
  };

  const getRoleDisplayName = () => {
    if (!userRole) return 'User';
    return roleLabel(userRole);
  };

  const NavItem = ({ item }: { item: NavItem }) => {
    const active = isActive(item.href);
    
    return (
      <SidebarMenuItem>
        <SidebarMenuButton asChild isActive={active} tooltip={item.title}>
          <NavLink to={item.href}>
            <item.icon className="h-4 w-4" />
            <span>{item.title}</span>
            {item.badge && (
              <SidebarMenuBadge>{item.badge}</SidebarMenuBadge>
            )}
          </NavLink>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  // Every section starts open; a section a person collapses stays collapsed for them (remembered per user in this browser).
  const collapseKey = `flowticket-nav-collapsed:${user?.id ?? 'anonymous'}`;
  const [collapsed, setCollapsed] = React.useState<Record<string, boolean>>({});
  React.useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(collapseKey) || 'null');
      setCollapsed(saved && typeof saved === 'object' ? saved : {});
    } catch {
      setCollapsed({});
    }
  }, [collapseKey]);
  const toggleGroup = (title: string) => {
    setCollapsed((prev) => {
      const next = { ...prev, [title]: !prev[title] };
      try { localStorage.setItem(collapseKey, JSON.stringify(next)); } catch { /* remembering is optional */ }
      return next;
    });
  };

  const NavGroup = ({ group }: { group: NavGroup }) => {
    const visibleItems = group.items.filter(item => hasRole(item.level));

    if (visibleItems.length === 0) return null;

    const holdsCurrentPage = visibleItems.some((item) => isActive(item.href));
    const open = holdsCurrentPage || !collapsed[group.title];

    return (
      <SidebarGroup className="py-1">
        <SidebarGroupLabel asChild className="h-7">
          <button
            type="button"
            onClick={() => toggleGroup(group.title)}
            aria-expanded={open}
            disabled={holdsCurrentPage}
            className="w-full justify-between hover:text-foreground disabled:cursor-default"
          >
            <span>{group.title}</span>
            <ChevronRight className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
          </button>
        </SidebarGroupLabel>
        {open && (
          <SidebarGroupContent>
            <SidebarMenu>
              {visibleItems.map((item) => (
                <NavItem key={item.href} item={item} />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        )}
      </SidebarGroup>
    );
  };

  return (
    <ShadcnSidebar 
      collapsible="icon"
      className="border-r bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60"
    >
      {/* Header */}
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" className="md:h-8 md:p-0">
              <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                <span className="font-semibold text-sm">FT</span>
              </div>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-semibold">FlowTicket</span>
                <span className="truncate text-xs text-muted-foreground">Service desk</span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
          {!customer && (
            <SidebarMenuItem className="group-data-[collapsible=icon]:hidden">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <SidebarMenuButton aria-label="Create new item" className="justify-start">
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>Create</span>
                    <ChevronDown className="ml-auto h-4 w-4" aria-hidden="true" />
                  </SidebarMenuButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="bottom" align="start" className="w-64">
                  <DropdownMenuLabel>Create</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {createOptions
                    .filter((option) => hasRole(option.level))
                    .map((option) =>
                      option.action ? (
                        <DropdownMenuItem
                          key={option.title}
                          className="min-h-[44px] cursor-pointer gap-2"
                          onSelect={() => setCreateDialog(option.action ?? null)}
                        >
                          <option.icon className="h-4 w-4" aria-hidden="true" />
                          <div className="flex flex-col">
                            <span className="font-medium">{option.title}</span>
                            <span className="text-xs text-muted-foreground">{option.description}</span>
                          </div>
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem key={option.title} asChild className="min-h-[44px]">
                          <NavLink to={option.href} className="flex cursor-pointer items-center gap-2">
                            <option.icon className="h-4 w-4" aria-hidden="true" />
                            <div className="flex flex-col">
                              <span className="font-medium">{option.title}</span>
                              <span className="text-xs text-muted-foreground">{option.description}</span>
                            </div>
                          </NavLink>
                        </DropdownMenuItem>
                      )
                    )}
                </DropdownMenuContent>
              </DropdownMenu>
            </SidebarMenuItem>
          )}
        </SidebarMenu>
      </SidebarHeader>

      {/* Navigation */}
      <SidebarContent className="gap-0 px-2 py-1 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border">
        <div>
          {/* Navigation Groups */}
          {(customer ? customerNavGroups : navGroups)
            .filter(group => customer || hasRole(group.level ?? 'any'))
            .map((group) => (
              <NavGroup key={group.title} group={group} />
            ))}
        </div>
      </SidebarContent>

      {/* Footer */}
      <SidebarFooter className="border-t px-2 py-1">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild isActive={location.pathname === '/help' || location.pathname.startsWith('/help/')} tooltip="Help & docs">
              <NavLink to="/help">
                <BookOpen className="h-4 w-4" />
                <span>Help & docs</span>
              </NavLink>
            </SidebarMenuButton>
          </SidebarMenuItem>
          {isStaff(userRole) && (
            <SidebarMenuItem>
              <SidebarMenuButton onClick={() => window.dispatchEvent(new Event(OPEN_ASSISTANT_EVENT))} tooltip="AI assistant">
                <Bot className="h-4 w-4" />
                <span>AI assistant</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
          <SidebarMenuItem>
            <SidebarMenuButton onClick={() => setHelpOpen(true)} tooltip="Quick tips">
              <HelpCircle className="h-4 w-4" />
              <span>Quick tips</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton onClick={handleLogout} tooltip="Log out">
              <LogOut className="h-4 w-4" />
              <span>Log out</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Quick tips</DialogTitle>
            <DialogDescription>Quick pointers for getting around. FlowTicket version {import.meta.env.VITE_APP_VERSION || '1.0.0'}.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            <section>
              <h3 className="font-medium">Tickets</h3>
              <p className="text-muted-foreground">
                {customer
                  ? 'Choose New ticket to ask for help. Open one of your tickets to read the replies and answer.'
                  : 'Use Create in the sidebar to open a ticket. Open any ticket to reply, add an internal note, change its status or assign it.'}
              </p>
            </section>
            {!customer && (
              <section>
                <h3 className="font-medium">Kanban board</h3>
                <p className="text-muted-foreground">
                  Drag cards between columns to update their status.
                </p>
              </section>
            )}
            <section>
              <h3 className="font-medium">Search</h3>
              <p className="text-muted-foreground">
                {customer
                  ? 'Use the search box at the top of every page to find help articles.'
                  : 'Use the search box at the top of every page to find tickets, articles and users.'}
              </p>
            </section>
            <section>
              <h3 className="font-medium">Knowledge base</h3>
              <p className="text-muted-foreground">
                {customer
                  ? 'Look for an answer here before you open a ticket.'
                  : 'Write reusable answers so your team can resolve common issues faster.'}
              </p>
            </section>
          </div>
          <div className="flex justify-end">
            <Button asChild variant="default" className="mr-2 min-h-[44px]" onClick={() => setHelpOpen(false)}>
              <NavLink to="/help">Open Help & docs</NavLink>
            </Button>
            <Button variant="outline" className="min-h-[44px]" onClick={() => setHelpOpen(false)}>Close</Button>
          </div>
        </DialogContent>
      </Dialog>
      <InviteUserFlow open={createDialog === 'invite-user'} onOpenChange={(open) => !open && setCreateDialog(null)} />
      <NewNotificationDialog open={createDialog === 'new-notification'} onOpenChange={(open) => !open && setCreateDialog(null)} />
    </ShadcnSidebar>
  );
}
