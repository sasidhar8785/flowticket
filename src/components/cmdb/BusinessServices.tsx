import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { AlertCircle, Layers, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { isTenantAdmin } from '@/lib/permissions';
import { apiClient } from '@/lib/api-client';
import { cmdbService, type BusinessServiceDetail, type BusinessServiceSummary } from '@/services/CMDBService';

const TYPES = [
  { value: 'customer_facing', label: 'Customer facing' },
  { value: 'internal', label: 'Internal' },
  { value: 'infrastructure', label: 'Infrastructure' },
  { value: 'platform', label: 'Platform' },
];
const CRITICALITY = [
  { value: 'critical', label: 'Critical' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
];
const STATUSES = [
  { value: 'active', label: 'Active' },
  { value: 'planned', label: 'Planned' },
  { value: 'inactive', label: 'Inactive' },
  { value: 'retired', label: 'Retired' },
];

const label = (list: Array<{ value: string; label: string }>, value?: string | null) =>
  list.find((o) => o.value === value)?.label || (value ? value.replace(/_/g, ' ') : '—');

const criticalityVariant = (value: string): 'destructive' | 'default' | 'secondary' | 'outline' =>
  value === 'critical' ? 'destructive' : value === 'high' ? 'default' : value === 'medium' ? 'secondary' : 'outline';

const errorMessage = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

interface AssetOption {
  id: string;
  name: string;
  category?: string | null;
}

interface FormState {
  name: string;
  description: string;
  service_type: string;
  criticality: string;
  status: string;
  sla_target: string;
}

const emptyForm: FormState = { name: '', description: '', service_type: 'internal', criticality: 'medium', status: 'active', sla_target: '' };

/** Business services: the customer-facing and internal services that configuration items support. */
export const BusinessServices: React.FC = () => {
  const { toast } = useToast();
  const { user } = useAuth();
  const canEdit = isTenantAdmin(user?.role);

  const [services, setServices] = useState<BusinessServiceSummary[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<BusinessServiceDetail | null>(null);
  const [detailState, setDetailState] = useState<'idle' | 'loading' | 'error'>('idle');

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [toDelete, setToDelete] = useState<BusinessServiceSummary | null>(null);

  const [assetOptions, setAssetOptions] = useState<AssetOption[] | null>(null);
  const [assetToLink, setAssetToLink] = useState('');
  const [linking, setLinking] = useState(false);

  const loadServices = useCallback(async () => {
    try {
      setServices(await cmdbService.getBusinessServices());
      setState('ready');
    } catch (error) {
      setLoadError(errorMessage(error, 'Could not load business services'));
      setState('error');
    }
  }, []);

  useEffect(() => {
    void loadServices();
  }, [loadServices]);

  const loadDetail = useCallback(async (id: string) => {
    setDetailState('loading');
    try {
      setDetail(await cmdbService.getBusinessService(id));
      setDetailState('idle');
    } catch {
      setDetailState('error');
    }
  }, []);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
    else setDetail(null);
  }, [selectedId, loadDetail]);

  const ensureAssetOptions = async () => {
    if (assetOptions) return;
    try {
      const res: any = await apiClient.get('/api/cmdb/v2/assets', { params: { limit: 200 } });
      const list = Array.isArray(res) ? res : res?.assets || [];
      setAssetOptions(list.map((a: any) => ({ id: a.id, name: a.name, category: a.category })));
    } catch {
      setAssetOptions([]);
    }
  };

  const linkableAssets = useMemo(() => {
    const linked = new Set((detail?.assets || []).map((a) => a.id));
    return (assetOptions || []).filter((a) => !linked.has(a.id));
  }, [assetOptions, detail]);

  const openCreate = () => {
    setEditingId(null);
    setForm(emptyForm);
    setFormError('');
    setFormOpen(true);
  };

  const openEdit = (service: BusinessServiceSummary) => {
    setEditingId(service.id);
    setForm({
      name: service.name,
      description: service.description || '',
      service_type: service.service_type,
      criticality: service.criticality,
      status: service.status,
      sla_target: service.sla_target ? String(service.sla_target) : '',
    });
    setFormError('');
    setFormOpen(true);
  };

  const save = async () => {
    if (!form.name.trim()) {
      setFormError('Give the service a name.');
      return;
    }
    setSaving(true);
    setFormError('');
    try {
      await cmdbService.saveBusinessService(
        { name: form.name.trim(), description: form.description.trim(), service_type: form.service_type, criticality: form.criticality, status: form.status, sla_target: form.sla_target.trim() || null },
        editingId || undefined
      );
      toast({ title: editingId ? 'Service updated' : 'Service created' });
      setFormOpen(false);
      await loadServices();
      if (editingId && editingId === selectedId) await loadDetail(editingId);
    } catch (error) {
      setFormError(errorMessage(error, 'Could not save the service'));
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await cmdbService.deleteBusinessService(toDelete.id);
      toast({ title: 'Service deleted', description: 'The assets themselves are not affected.' });
      if (selectedId === toDelete.id) setSelectedId(null);
      setToDelete(null);
      await loadServices();
    } catch (error) {
      toast({ title: 'Could not delete the service', description: errorMessage(error, 'Try again in a moment.'), variant: 'destructive' });
    }
  };

  const linkAsset = async () => {
    if (!selectedId || !assetToLink) return;
    setLinking(true);
    try {
      await cmdbService.linkBusinessServiceAsset(selectedId, { asset_id: assetToLink });
      setAssetToLink('');
      await Promise.all([loadDetail(selectedId), loadServices()]);
    } catch (error) {
      toast({ title: 'Could not add the asset', description: errorMessage(error, 'Try again in a moment.'), variant: 'destructive' });
    } finally {
      setLinking(false);
    }
  };

  const unlinkAsset = async (assetId: string) => {
    if (!selectedId) return;
    try {
      await cmdbService.unlinkBusinessServiceAsset(selectedId, assetId);
      await Promise.all([loadDetail(selectedId), loadServices()]);
    } catch (error) {
      toast({ title: 'Could not remove the asset', description: errorMessage(error, 'Try again in a moment.'), variant: 'destructive' });
    }
  };

  if (state === 'loading') {
    return (
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading business services">
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-40" />)}
      </div>
    );
  }

  if (state === 'error') {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          <span>{loadError}</span>
          <Button variant="outline" className="min-h-[44px]" onClick={() => { setState('loading'); void loadServices(); }}>Try again</Button>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">Business services</h2>
          <p className="text-sm text-muted-foreground">The services your organization delivers, the assets they depend on and the tickets raised against them.</p>
        </div>
        {canEdit && (
          <Button className="min-h-[44px] gap-2" onClick={openCreate}><Plus className="h-4 w-4" aria-hidden="true" /> New service</Button>
        )}
      </div>

      {services.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <div className="rounded-full bg-muted p-4"><Layers className="h-8 w-8 text-muted-foreground" aria-hidden="true" /></div>
            <h3 className="text-lg font-semibold">No business services yet</h3>
            <p className="max-w-md text-sm text-muted-foreground">Group the assets that deliver a service, such as email or your customer portal, to see which tickets affect it.</p>
            {canEdit && <Button className="min-h-[44px]" onClick={openCreate}>Create a service</Button>}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {services.map((service) => (
            <Card key={service.id} className="transition-colors hover:border-primary/40">
              <button type="button" className="block w-full rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => { setSelectedId(service.id); void ensureAssetOptions(); }}>
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <CardTitle className="text-base leading-snug">{service.name}</CardTitle>
                    <Badge variant={criticalityVariant(service.criticality)}>{label(CRITICALITY, service.criticality)}</Badge>
                  </div>
                  <CardDescription className="line-clamp-2 min-h-[2.5rem]">{service.description || 'No description'}</CardDescription>
                </CardHeader>
                <CardContent>
                  <dl className="grid grid-cols-3 gap-2 text-sm">
                    <div><dt className="text-muted-foreground">Assets</dt><dd className="font-semibold">{service.asset_count ?? 0}</dd></div>
                    <div><dt className="text-muted-foreground">Tickets</dt><dd className="font-semibold">{service.ticket_count ?? 0}</dd></div>
                    <div><dt className="text-muted-foreground">Uptime</dt><dd className="font-semibold">{service.current_availability ? `${service.current_availability}%` : '—'}</dd></div>
                  </dl>
                  <p className="mt-3 text-xs text-muted-foreground">{label(TYPES, service.service_type)} · {label(STATUSES, service.status)}</p>
                </CardContent>
              </button>
            </Card>
          ))}
        </div>
      )}

      <Sheet open={!!selectedId} onOpenChange={(open) => !open && setSelectedId(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {!detail && <SheetTitle className="sr-only">Business service details</SheetTitle>}
          {!detail && <SheetDescription className="sr-only">Assets and tickets for this service</SheetDescription>}
          {detailState === 'loading' && !detail && (
            <div className="space-y-3 pt-8" aria-busy="true"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-24" /><Skeleton className="h-40" /></div>
          )}
          {detailState === 'error' && (
            <Alert variant="destructive" className="mt-8">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription className="flex items-center justify-between gap-3">Could not load this service. <Button variant="outline" className="min-h-[44px]" onClick={() => selectedId && loadDetail(selectedId)}>Try again</Button></AlertDescription>
            </Alert>
          )}
          {detail && (
            <>
              <SheetHeader className="space-y-1 text-left">
                <SheetTitle>{detail.service.name}</SheetTitle>
                <SheetDescription>{detail.service.description || 'No description'}</SheetDescription>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Badge variant={criticalityVariant(detail.service.criticality)}>{label(CRITICALITY, detail.service.criticality)} criticality</Badge>
                  <Badge variant="outline">{label(TYPES, detail.service.service_type)}</Badge>
                  <Badge variant="outline">{label(STATUSES, detail.service.status)}</Badge>
                  {detail.service.sla_target && <Badge variant="outline">SLA {detail.service.sla_target}%</Badge>}
                </div>
                {canEdit && (
                  <div className="flex gap-2 pt-2">
                    <Button variant="outline" className="min-h-[44px] gap-2" onClick={() => openEdit(detail.service)}><Pencil className="h-4 w-4" aria-hidden="true" /> Edit</Button>
                    <Button variant="outline" className="min-h-[44px] gap-2 text-destructive" onClick={() => setToDelete(detail.service)}><Trash2 className="h-4 w-4" aria-hidden="true" /> Delete</Button>
                  </div>
                )}
              </SheetHeader>

              <section className="mt-6 space-y-3" aria-labelledby="bs-assets">
                <h3 id="bs-assets" className="text-sm font-semibold">Dependent assets ({detail.assets.length})</h3>
                {detail.assets.length === 0 ? (
                  <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">No assets are linked to this service yet.</p>
                ) : (
                  <ul className="divide-y rounded-lg border">
                    {detail.assets.map((asset) => (
                      <li key={asset.id} className="flex items-center justify-between gap-3 p-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{asset.name}</p>
                          <p className="truncate text-xs text-muted-foreground">{[asset.role, asset.category, asset.environment].filter(Boolean).join(' · ')}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {asset.criticality && <Badge variant={criticalityVariant(asset.criticality)}>{label(CRITICALITY, asset.criticality)}</Badge>}
                          {canEdit && (
                            <Button variant="ghost" size="icon" className="h-11 w-11" onClick={() => unlinkAsset(asset.id)} aria-label={`Remove ${asset.name} from this service`}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {canEdit && (
                  <div className="flex gap-2">
                    <Select value={assetToLink} onValueChange={setAssetToLink}>
                      <SelectTrigger className="min-h-[44px]" aria-label="Asset to add"><SelectValue placeholder={assetOptions === null ? 'Loading assets…' : linkableAssets.length ? 'Add an asset' : 'No other assets to add'} /></SelectTrigger>
                      <SelectContent>
                        {linkableAssets.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}{a.category ? ` · ${a.category}` : ''}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Button className="min-h-[44px]" onClick={linkAsset} disabled={!assetToLink || linking}>{linking ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : 'Add'}</Button>
                  </div>
                )}
              </section>

              <section className="mt-6 space-y-3" aria-labelledby="bs-tickets">
                <h3 id="bs-tickets" className="text-sm font-semibold">Linked tickets ({detail.tickets.length})</h3>
                {detail.tickets.length === 0 ? (
                  <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">No tickets reference this service's assets.</p>
                ) : (
                  <ul className="divide-y rounded-lg border">
                    {detail.tickets.map((ticket) => (
                      <li key={ticket.id}>
                        <Link to={`/tickets/${ticket.id}`} className="flex min-h-[44px] items-center justify-between gap-3 p-3 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium">{ticket.title}</p>
                            <p className="truncate text-xs text-muted-foreground">{ticket.asset_name ? `Affects ${ticket.asset_name} · ` : ''}{new Date(ticket.created_at).toLocaleDateString()}</p>
                          </div>
                          <div className="flex shrink-0 gap-1">
                            <Badge variant="outline" className="capitalize">{ticket.priority}</Badge>
                            <Badge variant="secondary" className="capitalize">{String(ticket.status).replace(/_/g, ' ')}</Badge>
                          </div>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </SheetContent>
      </Sheet>

      <Dialog open={formOpen} onOpenChange={(open) => !saving && setFormOpen(open)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingId ? 'Edit service' : 'New business service'}</DialogTitle>
            <DialogDescription>Describe the service. You can add its assets afterwards.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="bs-name">Name</Label>
              <Input id="bs-name" className="min-h-[44px]" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="bs-desc">Description</Label>
              <Textarea id="bs-desc" rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Type</Label>
                <Select value={form.service_type} onValueChange={(v) => setForm({ ...form, service_type: v })}>
                  <SelectTrigger className="min-h-[44px]"><SelectValue /></SelectTrigger>
                  <SelectContent>{TYPES.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Criticality</Label>
                <Select value={form.criticality} onValueChange={(v) => setForm({ ...form, criticality: v })}>
                  <SelectTrigger className="min-h-[44px]"><SelectValue /></SelectTrigger>
                  <SelectContent>{CRITICALITY.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Status</Label>
                <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v })}>
                  <SelectTrigger className="min-h-[44px]"><SelectValue /></SelectTrigger>
                  <SelectContent>{STATUSES.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="bs-sla">Availability target (%)</Label>
                <Input id="bs-sla" className="min-h-[44px]" inputMode="decimal" placeholder="99.9" value={form.sla_target} onChange={(e) => setForm({ ...form, sla_target: e.target.value })} />
              </div>
            </div>
            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" className="min-h-[44px]" onClick={() => setFormOpen(false)} disabled={saving}>Cancel</Button>
            <Button className="min-h-[44px]" onClick={save} disabled={saving}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}{editingId ? 'Save changes' : 'Create service'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!toDelete} onOpenChange={(open) => !open && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {toDelete?.name}?</AlertDialogTitle>
            <AlertDialogDescription>The service and its asset links are removed. The assets and tickets stay as they are.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-[44px]">Cancel</AlertDialogCancel>
            <AlertDialogAction className="min-h-[44px]" onClick={confirmDelete}>Delete service</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default BusinessServices;
