import React, { useCallback, useEffect, useState } from 'react';
import { Link2, Plus, Search, Server, Unlink } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import { apiClient } from '@/lib/api-client';
import { cmdbService } from '@/services/CMDBService';

interface LinkedItem {
  id: string;
  name: string;
  type: string;
  environment?: string | null;
  status?: string | null;
  link_type?: string | null;
}

const asList = (res: any): LinkedItem[] =>
  Array.isArray(res) ? res : res?.items || res?.configuration_items || res?.data || [];

/** Assets (configuration items) affected by a ticket: list, link and unlink (ticket-service, via the gateway). */
export const CmdbTicketIntegration: React.FC<{ ticketId: string; canEdit?: boolean }> = ({ ticketId, canEdit = true }) => {
  const { toast } = useToast();
  const [linked, setLinked] = useState<LinkedItem[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState<LinkedItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLinked(asList(await apiClient.get(`/api/tickets/${encodeURIComponent(ticketId)}/configuration-items`)));
      setState('ready');
    } catch {
      setState('error');
    }
  }, [ticketId]);

  useEffect(() => { setState('loading'); void load(); }, [load]);

  useEffect(() => {
    if (!open) return undefined;
    setSearching(true);
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await cmdbService.getConfigurationItems({ search: query.trim() || undefined, limit: 20, page: 1 });
        if (!cancelled) setCandidates(asList(res));
      } catch {
        if (!cancelled) setCandidates([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [open, query]);

  const link = async (item: LinkedItem) => {
    setBusyId(item.id);
    try {
      await apiClient.post(`/api/tickets/${encodeURIComponent(ticketId)}/configuration-items`, { configuration_item_id: item.id, link_type: 'affected' });
      toast({ title: 'Asset linked', description: item.name });
      await load();
    } catch (e) {
      toast({ title: 'Could not link the asset', description: e instanceof Error ? e.message : undefined, variant: 'destructive' });
    } finally {
      setBusyId(null);
    }
  };

  const unlink = async (item: LinkedItem) => {
    setBusyId(item.id);
    try {
      await apiClient.delete(`/api/tickets/${encodeURIComponent(ticketId)}/configuration-items/${encodeURIComponent(item.id)}`);
      toast({ title: 'Asset unlinked', description: item.name });
      await load();
    } catch (e) {
      toast({ title: 'Could not unlink the asset', description: e instanceof Error ? e.message : undefined, variant: 'destructive' });
    } finally {
      setBusyId(null);
    }
  };

  const linkedIds = new Set(linked.map((l) => l.id));

  return (
    <Card className="border-border">
      <CardHeader className="border-b border-border bg-muted/50">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-lg text-foreground"><Server className="h-4 w-4" aria-hidden="true" />Affected assets</CardTitle>
          {canEdit && (
            <Button variant="outline" size="sm" className="min-h-[44px]" onClick={() => setOpen(true)}>
              <Plus className="mr-1 h-4 w-4" aria-hidden="true" /> Link asset
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-2 p-4">
        {state === 'loading' && <Skeleton className="h-12 w-full" />}
        {state === 'error' && (
          <p role="alert" className="text-sm text-muted-foreground">
            Linked assets could not be loaded. <button type="button" className="text-primary underline-offset-4 hover:underline" onClick={() => void load()}>Try again</button>
          </p>
        )}
        {state === 'ready' && linked.length === 0 && (
          <p className="text-sm text-muted-foreground">No assets are linked to this ticket.{canEdit ? ' Link the servers, applications or devices it affects.' : ''}</p>
        )}
        {state === 'ready' && linked.map((item) => (
          <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg border p-3">
            <div className="min-w-0">
              <Link to={`/cmdb?tab=configuration-items&q=${encodeURIComponent(item.name)}`} className="block truncate text-sm font-medium hover:underline">{item.name}</Link>
              <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="capitalize">{item.type}</span>
                {item.environment && <Badge variant="secondary" className="font-normal capitalize">{item.environment}</Badge>}
              </p>
            </div>
            {canEdit && (
              <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={`Unlink ${item.name}`} disabled={busyId === item.id} onClick={() => void unlink(item)}>
                <Unlink className="h-4 w-4" aria-hidden="true" />
              </Button>
            )}
          </div>
        ))}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Link an asset</DialogTitle>
            <DialogDescription>Choose the configuration item this ticket affects.</DialogDescription>
          </DialogHeader>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search assets by name" aria-label="Search assets" className="h-11 pl-9" />
          </div>
          <div className="max-h-72 space-y-2 overflow-y-auto" aria-live="polite">
            {searching && candidates.length === 0 && <Skeleton className="h-12 w-full" />}
            {!searching && candidates.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No assets found.</p>}
            {candidates.map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-2 rounded-lg border p-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{c.name}</p>
                  <p className="text-xs capitalize text-muted-foreground">{c.type}{c.environment ? ` · ${c.environment}` : ''}</p>
                </div>
                <Button size="sm" variant={linkedIds.has(c.id) ? 'secondary' : 'default'} className="min-h-[44px]" disabled={linkedIds.has(c.id) || busyId === c.id} onClick={() => void link(c)}>
                  <Link2 className="mr-1 h-4 w-4" aria-hidden="true" />{linkedIds.has(c.id) ? 'Linked' : 'Link'}
                </Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
};

export default CmdbTicketIntegration;
