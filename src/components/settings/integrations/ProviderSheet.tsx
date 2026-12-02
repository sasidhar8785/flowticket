import React from 'react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { Integration } from '@/services/integrationsService';
import { ActivityPanel } from './ActivityPanel';
import { ConnectionForm } from './ConnectionForm';
import { EventsPanel } from './EventsPanel';
import { IntegrationIcon } from './IntegrationIcon';
import { QuickActionsPanel } from './QuickActionsPanel';
import { StatusLabel } from './StatusLabel';

interface Props {
  integration: Integration | null;
  isAdmin: boolean;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
}

/** Inspector for one integration: connection, actions, notification settings and activity. */
export const ProviderSheet = ({ integration, isAdmin, onClose, onChanged }: Props) => (
  <Sheet open={Boolean(integration)} onOpenChange={(open) => !open && onClose()}>
    <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl">
      {integration && (
        <>
          <SheetHeader className="space-y-3 pr-6 text-left">
            <div className="flex items-center gap-4">
              <IntegrationIcon icon={integration.icon} category={integration.category} size="lg" />
              <div className="min-w-0">
                <SheetTitle className="text-xl">{integration.name}</SheetTitle>
                <StatusLabel status={integration.status} />
              </div>
            </div>
            <SheetDescription>{integration.description}</SheetDescription>
          </SheetHeader>

          <Tabs defaultValue="connection" className="mt-6">
            <TabsList className="grid h-auto w-full grid-cols-4">
              <TabsTrigger value="connection" className="min-h-11">Connection</TabsTrigger>
              <TabsTrigger value="actions" className="min-h-11">Actions</TabsTrigger>
              <TabsTrigger value="events" className="min-h-11">Notify</TabsTrigger>
              <TabsTrigger value="activity" className="min-h-11">Activity</TabsTrigger>
            </TabsList>
            <TabsContent value="connection" className="mt-5">
              {!isAdmin && <p className="mb-4 text-sm text-muted-foreground">Only administrators can connect or change integrations.</p>}
              {integration.status === 'unavailable' && (
                <p className="mb-4 text-sm text-muted-foreground">
                  {integration.reason || 'The server has no encryption key for storing credentials.'} Ask your administrator to set INTEGRATION_ENCRYPTION_KEY.
                </p>
              )}
              <ConnectionForm key={integration.id} integration={integration} canEdit={isAdmin} onChanged={onChanged} />
            </TabsContent>
            <TabsContent value="actions" className="mt-5">
              <QuickActionsPanel integration={integration} canRun={isAdmin} />
            </TabsContent>
            <TabsContent value="events" className="mt-5">
              <EventsPanel key={`${integration.id}-${integration.status}`} integration={integration} canEdit={isAdmin} onSaved={onChanged} />
            </TabsContent>
            <TabsContent value="activity" className="mt-5">
              <ActivityPanel integrationId={integration.id} connected={integration.status === 'connected'} />
            </TabsContent>
          </Tabs>
        </>
      )}
    </SheetContent>
  </Sheet>
);
