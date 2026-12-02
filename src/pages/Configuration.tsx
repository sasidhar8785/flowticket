import React from 'react';
import { useSearchParams } from 'react-router';
import { Building2, Code2, Eye, FolderOpen, Globe, Settings } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfigurationAdminPanel } from '@/components/configuration/ConfigurationAdminPanel';
import { ConfigurationPreview } from '@/components/configuration/ConfigurationPreview';
import { ConfigurationApiReference } from '@/components/configuration/ConfigurationApiReference';
import { useEffectiveTenant } from '@/hooks/useTenant';
import { useAuth } from '@/contexts/AuthContext';
import { HelpLink } from '@/components/help/HelpLink';

const TABS = ['admin', 'preview', 'api'] as const;
type TabId = (typeof TABS)[number];

const LEVELS = [
  { icon: Globe, title: 'Platform default', text: 'Applies when nothing more specific is set.' },
  { icon: Building2, title: 'Your organization', text: 'Overrides the platform default for every ticket.' },
  { icon: FolderOpen, title: 'Ticket category', text: 'Overrides the organization for tickets in that category.' },
];

/**
 * Ticket configuration (status workflows, priority levels) for the current tenant: edit it, preview it
 * the way a ticket form sees it, and look up the API behind it.
 */
const Configuration: React.FC = () => {
  const { tenantId } = useEffectiveTenant();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab: TabId = TABS.includes(requested as TabId) ? (requested as TabId) : 'admin';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Configuration</h1>
        <p className="text-muted-foreground">
          Define status workflows and priority levels, preview them on a ticket and find the API behind them.
        </p>
        <HelpLink doc="guides/CONFIGURATION_USER_GUIDE" className="-ml-1">Read the guide</HelpLink>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">How configuration is resolved</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="grid gap-3 md:grid-cols-3">
            {LEVELS.map((l, i) => (
              <li key={l.title} className="flex items-start gap-3 rounded-lg border p-3">
                <l.icon className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden={true} />
                <div>
                  <div className="text-sm font-medium">{i + 1}. {l.title}</div>
                  <div className="text-xs text-muted-foreground">{l.text}</div>
                </div>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      <Tabs value={tab} onValueChange={(v) => setParams(v === 'admin' ? {} : { tab: v }, { replace: true })} className="space-y-6">
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="admin" className="min-h-[44px] gap-2">
            <Settings className="h-4 w-4" aria-hidden={true} />
            Admin configuration
          </TabsTrigger>
          <TabsTrigger value="preview" className="min-h-[44px] gap-2">
            <Eye className="h-4 w-4" aria-hidden={true} />
            Preview
          </TabsTrigger>
          <TabsTrigger value="api" className="min-h-[44px] gap-2">
            <Code2 className="h-4 w-4" aria-hidden={true} />
            API reference
          </TabsTrigger>
        </TabsList>

        <TabsContent value="admin">
          <ConfigurationAdminPanel tenantId={tenantId || undefined} userRole={user?.role} />
        </TabsContent>
        <TabsContent value="preview">
          <ConfigurationPreview userRole={user?.role} />
        </TabsContent>
        <TabsContent value="api">
          <ConfigurationApiReference />
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default Configuration;
