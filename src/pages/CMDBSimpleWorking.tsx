import React, { useEffect, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CMDBDashboard } from '@/components/cmdb/CMDBDashboard';
import { ConfigurationItemsList } from '@/components/cmdb/ConfigurationItemsList';
import { RelationshipViewer } from '@/components/cmdb/RelationshipViewer';
import { AuditLogViewer } from '@/components/cmdb/AuditLogViewer';
import { CMDBEnterpriseSettings } from '@/components/cmdb/CMDBEnterpriseSettings';
import { CloudDiscovery } from '@/components/cmdb/CloudDiscovery';
import { BusinessServices } from '@/components/cmdb/BusinessServices';
import ErrorBoundary from '@/components/ErrorBoundary';
import { Database, Network, History, GitBranch, Settings, Cloud, Layers } from 'lucide-react';

const VALID_TABS = ['dashboard', 'configuration-items', 'relationships', 'business-services', 'cloud-sync', 'audit-log', 'settings'];

const CMDBSimpleWorking = () => {
  const tabParam = new URLSearchParams(window.location.search).get('tab');
  const [activeTab, setActiveTab] = useState(tabParam && VALID_TABS.includes(tabParam) ? tabParam : 'dashboard');

  useEffect(() => {
    document.title = 'Assets | FlowTicket';
  }, []);

  const changeTab = (tab: string) => {
    setActiveTab(tab);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', tab);
    window.history.replaceState(null, '', url);
  };

  return (
    <div className="page-wide space-y-6 py-2">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Assets</h1>
        <p className="text-muted-foreground">Track configuration items and how they relate to each other.</p>
      </div>

      <Tabs value={activeTab} onValueChange={changeTab} className="space-y-6">
        <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1">
          <TabsTrigger value="dashboard" className="min-h-[44px] gap-2">
            <Database className="h-4 w-4" aria-hidden="true" />
            Overview
          </TabsTrigger>
          <TabsTrigger value="configuration-items" className="min-h-[44px] gap-2">
            <Network className="h-4 w-4" aria-hidden="true" />
            Configuration items
          </TabsTrigger>
          <TabsTrigger value="relationships" className="min-h-[44px] gap-2">
            <GitBranch className="h-4 w-4" aria-hidden="true" />
            Relationships
          </TabsTrigger>
          <TabsTrigger value="business-services" className="min-h-[44px] gap-2">
            <Layers className="h-4 w-4" aria-hidden="true" />
            Business services
          </TabsTrigger>
          <TabsTrigger value="cloud-sync" className="min-h-[44px] gap-2">
            <Cloud className="h-4 w-4" aria-hidden="true" />
            Cloud sync
          </TabsTrigger>
          <TabsTrigger value="audit-log" className="min-h-[44px] gap-2">
            <History className="h-4 w-4" aria-hidden="true" />
            Audit log
          </TabsTrigger>
          <TabsTrigger value="settings" className="min-h-[44px] gap-2">
            <Settings className="h-4 w-4" aria-hidden="true" />
            Settings
          </TabsTrigger>
        </TabsList>

        <TabsContent value="dashboard" className="space-y-6">
          <ErrorBoundary>
            <CMDBDashboard />
          </ErrorBoundary>
        </TabsContent>

        <TabsContent value="configuration-items" className="space-y-6">
          <ErrorBoundary>
            <ConfigurationItemsList />
          </ErrorBoundary>
        </TabsContent>

        <TabsContent value="relationships" className="space-y-6">
          <ErrorBoundary>
            <RelationshipViewer />
          </ErrorBoundary>
        </TabsContent>

        <TabsContent value="business-services" className="space-y-6">
          <ErrorBoundary>
            <BusinessServices />
          </ErrorBoundary>
        </TabsContent>

        <TabsContent value="cloud-sync" className="space-y-6">
          <ErrorBoundary>
            <CloudDiscovery />
          </ErrorBoundary>
        </TabsContent>

        <TabsContent value="audit-log" className="space-y-6">
          <ErrorBoundary>
            <AuditLogViewer />
          </ErrorBoundary>
        </TabsContent>

        <TabsContent value="settings" className="space-y-6">
          <ErrorBoundary>
            <CMDBEnterpriseSettings />
          </ErrorBoundary>
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default CMDBSimpleWorking;
