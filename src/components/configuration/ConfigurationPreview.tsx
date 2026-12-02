import React, { useEffect, useState } from 'react';
import { Building2, FolderOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiClient } from '@/lib/api-client';
import { StatusWorkflowSelector } from './StatusWorkflowSelector';
import { PriorityLevelSelector } from './PriorityLevelSelector';

interface ConfigurationPreviewProps {
  userRole?: string;
}

/**
 * Try the configuration as a ticket form would see it: pick a category (categories can override the tenant
 * configuration), then move a sample ticket through the status workflow and pick a priority.
 */
export const ConfigurationPreview: React.FC<ConfigurationPreviewProps> = ({ userRole = 'tenant_admin' }) => {
  const [categories, setCategories] = useState<string[] | null>(null);
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('open');
  const [priority, setPriority] = useState('medium');

  useEffect(() => {
    let cancelled = false;
    apiClient
      .get<string[] | { data?: string[] }>('/api/tenant/categories')
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res) ? res : res?.data;
        setCategories(Array.isArray(list) ? list.filter((c) => typeof c === 'string') : []);
      })
      .catch(() => !cancelled && setCategories([]));
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Preview</CardTitle>
        <CardDescription>
          See how your configuration behaves on a ticket. Changes made here are only a preview; nothing is saved.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Ticket category</legend>
          <p className="text-xs text-muted-foreground">
            A category can override the organization-wide configuration. Choose none to see the organization level.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant={category === '' ? 'default' : 'outline'}
              className="min-h-[44px]"
              aria-pressed={category === ''}
              onClick={() => setCategory('')}
            >
              <Building2 className="mr-2 h-4 w-4" aria-hidden={true} />
              Organization level
            </Button>
            {categories === null && <span className="self-center text-sm text-muted-foreground">Loading categories</span>}
            {categories?.map((c) => (
              <Button
                key={c}
                type="button"
                variant={category === c ? 'default' : 'outline'}
                className="min-h-[44px]"
                aria-pressed={category === c}
                onClick={() => setCategory(c)}
              >
                <FolderOpen className="mr-2 h-4 w-4" aria-hidden={true} />
                {c}
              </Button>
            ))}
          </div>
          {categories?.length === 0 && (
            <p className="text-xs text-muted-foreground">No ticket categories are defined yet. Add them under Settings, Ticket categories.</p>
          )}
        </fieldset>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Status workflow</CardTitle>
              <CardDescription>
                Current status of the sample ticket: <span className="rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">{status.replace(/_/g, ' ')}</span>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <StatusWorkflowSelector
                currentStatus={status}
                ticketCategory={category || undefined}
                userRole={userRole}
                onStatusChange={(next) => setStatus(next)}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Priority levels</CardTitle>
              <CardDescription>
                Selected priority: <span className="rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">{priority}</span>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <PriorityLevelSelector
                currentPriority={priority}
                ticketCategory={category || undefined}
                onPriorityChange={(next) => setPriority(next)}
                showSLA={true}
              />
            </CardContent>
          </Card>
        </div>
      </CardContent>
    </Card>
  );
};

export default ConfigurationPreview;
