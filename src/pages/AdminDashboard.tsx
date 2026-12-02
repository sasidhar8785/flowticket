import React from 'react';
import { Link, useSearchParams } from 'react-router';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { UserApprovalsManagement } from '@/components/admin/UserApprovalsManagement';
import { SubscriptionManagement } from '@/components/admin/SubscriptionManagement';
import { QuickSettings } from '@/components/admin/QuickSettings';
import { InterestList } from '@/components/admin/InterestList';
import { AdminOperationsDashboard } from '@/components/enterprise/AdminOperationsDashboard';
import { useAuth } from '@/contexts/AuthContext';
import { isGlobalAdmin } from '@/lib/permissions';
import { Users, UserPlus, CreditCard, BarChart3, Settings, ExternalLink, Shield, Bell, Database, Workflow, Tag, FileText, ChevronRight } from 'lucide-react';

const shortcuts = [
  { icon: Shield, label: 'Security center', path: '/security-center', description: 'Zero-trust security configuration and sign-in activity' },
  { icon: Workflow, label: 'Workflows', path: '/workflows', description: 'Automation and workflow rules' },
  { icon: Tag, label: 'Custom fields', path: '/settings/custom-fields', description: 'Field definitions and data sources' },
  { icon: Bell, label: 'Configuration', path: '/admin/configuration', description: 'Statuses, priorities and notification rules' },
  { icon: Database, label: 'Assets', path: '/cmdb', description: 'Configuration items and relationships' },
  { icon: FileText, label: 'Reports', path: '/reports', description: 'Report templates and schedules' },
];

const AdminDashboard = () => {
  const { user } = useAuth();
  const platformAdmin = isGlobalAdmin(user?.role);
  const [params, setParams] = useSearchParams();

  const available = ['approvals', 'subscriptions', 'settings', ...(platformAdmin ? ['operations', 'interest'] : [])];
  const requested = params.get('tab');
  const tab = requested && available.includes(requested) ? requested : (platformAdmin ? 'operations' : 'approvals');
  const setTab = (value: string) => setParams((prev) => { const next = new URLSearchParams(prev); next.set('tab', value); return next; }, { replace: true });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Admin</h1>
        <p className="text-muted-foreground">Manage users, subscriptions and system operations.</p>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-6">
        <TabsList className="h-auto flex-wrap">
          {platformAdmin && (
            <TabsTrigger value="operations" className="min-h-[44px] gap-2">
              <BarChart3 className="h-4 w-4" aria-hidden="true" />
              Operations
            </TabsTrigger>
          )}
          <TabsTrigger value="approvals" className="min-h-[44px] gap-2">
            <Users className="h-4 w-4" aria-hidden="true" />
            User approvals
          </TabsTrigger>
          <TabsTrigger value="subscriptions" className="min-h-[44px] gap-2">
            <CreditCard className="h-4 w-4" aria-hidden="true" />
            Subscriptions
          </TabsTrigger>
          <TabsTrigger value="settings" className="min-h-[44px] gap-2">
            <Settings className="h-4 w-4" aria-hidden="true" />
            Settings
          </TabsTrigger>
          {platformAdmin && (
            <TabsTrigger value="interest" className="min-h-[44px] gap-2">
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              Interest
            </TabsTrigger>
          )}
        </TabsList>

        {platformAdmin && (
          <TabsContent value="operations" className="space-y-6">
            <AdminOperationsDashboard />
          </TabsContent>
        )}

        {platformAdmin && (
          <TabsContent value="interest" className="space-y-6">
            <InterestList />
          </TabsContent>
        )}

        <TabsContent value="approvals" className="space-y-6">
          <UserApprovalsManagement />
        </TabsContent>

        <TabsContent value="subscriptions" className="space-y-6">
          <SubscriptionManagement />
        </TabsContent>

        <TabsContent value="settings" className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {platformAdmin && <QuickSettings />}

            <Card className={platformAdmin ? undefined : 'lg:col-span-2'}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg"><ExternalLink className="h-5 w-5" aria-hidden="true" />Configuration shortcuts</CardTitle>
                <CardDescription>Open the detailed settings for each area.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <ul className="grid grid-cols-1 gap-2">
                  {shortcuts.map((link) => (
                    <li key={link.path}>
                      <Link
                        to={link.path}
                        className="flex min-h-[44px] items-center gap-3 rounded-lg border bg-card p-3 transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <link.icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium">{link.label}</div>
                          <div className="text-xs text-muted-foreground">{link.description}</div>
                        </div>
                        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      </Link>
                    </li>
                  ))}
                </ul>
                <Button asChild className="min-h-[44px] w-full gap-2">
                  <Link to="/settings"><Settings className="h-4 w-4" aria-hidden="true" />Open the settings hub</Link>
                </Button>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default AdminDashboard;
