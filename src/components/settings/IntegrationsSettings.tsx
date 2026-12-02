import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { AlertCircle, Lock, Search } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';
import { CATEGORIES, integrationsService, type Integration, type IntegrationCategoryId } from '@/services/integrationsService';
import { IntegrationIcon } from './integrations/IntegrationIcon';
import { LinkedFeatures } from './integrations/LinkedFeatures';
import { ProviderSheet } from './integrations/ProviderSheet';
import { StatusLabel } from './integrations/StatusLabel';

/**
 * The Integrations hub: every third-party connector (chat, ticketing and ITSM, source control, alerting, SIEM, automation,
 * documents) in one place, with search, categories and connection status. Status always comes from the server:
 * "Connected" only after credentials were saved. Secrets are never returned, so secret fields stay empty and are only
 * sent when the admin types a new value. SSO, API keys, webhooks and inbound channels are linked, not duplicated.
 */

const ADMIN_ROLES = ['admin', 'tenant_admin', 'global_admin'];

type StatusFilter = 'all' | 'connected' | 'available';

const chip = (active: boolean) =>
  cn(
    'inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    active ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-accent/50'
  );

const IntegrationsSettings = ({ onOpenInbound, onOpenAssistants, onOpenConnect }: { onOpenInbound?: () => void; onOpenAssistants?: () => void; onOpenConnect?: () => void }) => {
  const { user } = useAuth();
  const isAdmin = ADMIN_ROLES.includes(user?.role || '');
  const [params, setParams] = useSearchParams();

  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<IntegrationCategoryId | 'all'>('all');
  const [status, setStatus] = useState<StatusFilter>('all');

  const selectedId = params.get('provider');

  const load = useCallback(async () => {
    try {
      setLoadError(null);
      setIntegrations(await integrationsService.list());
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Integrations could not be loaded');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const select = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set('provider', id);
    else next.delete('provider');
    setParams(next, { replace: true });
  };

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return integrations.filter((i) => {
      if (category !== 'all' && i.category !== category) return false;
      if (status === 'connected' && i.status !== 'connected' && i.status !== 'error') return false;
      if (status === 'available' && (i.status === 'connected' || i.status === 'error')) return false;
      return !term || i.name.toLowerCase().includes(term) || i.description.toLowerCase().includes(term) || i.id.includes(term);
    });
  }, [integrations, query, category, status]);

  const connectedCount = integrations.filter((i) => i.status === 'connected').length;
  const selected = integrations.find((i) => i.id === selectedId) || null;
  const categoriesInUse = CATEGORIES.filter((c) => integrations.some((i) => i.category === c.id));

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading integrations">
        <Skeleton className="h-11 w-full max-w-md" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-36 w-full rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" aria-hidden="true" />
        <AlertTitle>Integrations could not be loaded</AlertTitle>
        <AlertDescription className="space-y-3">
          <p>{loadError}</p>
          <Button variant="outline" className="min-h-11" onClick={() => { setLoading(true); load(); }}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-8">
      {integrations.length > 0 && integrations.every((i) => i.status === 'unavailable') && (
        <Alert>
          <Lock className="h-4 w-4" aria-hidden="true" />
          <AlertTitle>Integrations are turned off on this server</AlertTitle>
          <AlertDescription>
            {integrations[0].reason || 'The server has no encryption key for storing credentials.'} Ask your administrator to set INTEGRATION_ENCRYPTION_KEY.
          </AlertDescription>
        </Alert>
      )}

      {!isAdmin && <p className="text-sm text-muted-foreground">Only administrators can connect or change integrations.</p>}

      <section aria-label="Integrations" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input type="search" aria-label="Search integrations" placeholder="Search integrations" value={query} onChange={(e) => setQuery(e.target.value)} className="h-11 rounded-xl pl-9" />
          </div>
          <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-2">
            {([['all', 'All'], ['connected', `Connected (${connectedCount})`], ['available', 'Not connected']] as [StatusFilter, string][]).map(([value, label]) => (
              <button key={value} type="button" aria-pressed={status === value} onClick={() => setStatus(value)} className={chip(status === value)}>
                {label}
              </button>
            ))}
          </div>
        </div>

        <div role="group" aria-label="Filter by category" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
          <button type="button" aria-pressed={category === 'all'} onClick={() => setCategory('all')} className={chip(category === 'all')}>All categories</button>
          {categoriesInUse.map((c) => (
            <button key={c.id} type="button" aria-pressed={category === c.id} onClick={() => setCategory(c.id)} className={chip(category === c.id)}>
              {c.label}
            </button>
          ))}
        </div>

        {visible.length === 0 ? (
          <div className="rounded-xl border border-dashed py-12 text-center">
            <h3 className="font-medium">No integrations found</h3>
            <p className="text-sm text-muted-foreground">Try a different search or filter.</p>
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {visible.map((integration) => (
              <li key={integration.id}>
                <button
                  type="button"
                  onClick={() => select(integration.id)}
                  aria-label={`${integration.name}, ${integration.status === 'connected' ? 'connected' : integration.status === 'error' ? 'needs attention' : integration.status === 'unavailable' ? 'unavailable' : 'not connected'}`}
                  className="flex h-full min-h-11 w-full flex-col gap-3 rounded-xl border bg-card p-4 text-left shadow-sm transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="flex items-center gap-3">
                    <IntegrationIcon icon={integration.icon} category={integration.category} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{integration.name}</p>
                      <p className="truncate text-xs text-muted-foreground">{CATEGORIES.find((c) => c.id === integration.category)?.label}</p>
                    </div>
                  </div>
                  <p className="line-clamp-2 flex-1 text-sm text-muted-foreground">{integration.description}</p>
                  <StatusLabel status={integration.status} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <LinkedFeatures onOpenInbound={onOpenInbound || (() => undefined)} onOpenAssistants={onOpenAssistants} onOpenConnect={onOpenConnect} />

      <ProviderSheet integration={selected} isAdmin={isAdmin} onClose={() => select(null)} onChanged={load} />
    </div>
  );
};

export default IntegrationsSettings;
