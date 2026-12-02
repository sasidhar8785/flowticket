import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Download, RefreshCw, Eye, User } from 'lucide-react';
import { tenantService, TenantAuditLog } from '@/services/TenantService';
import { toast } from '@/components/common/appToast';
import { ListToolbar, FilterSelect, ListPagination, ListEmptyState, SortableHead, DateRangeFilter, rangeText, type FilterChip } from '@/components/list';
import { useUrlListState } from '@/hooks/useUrlListState';
import { rangeBounds, isDateKey, type RangePreset } from '@/lib/date-range';
import { toOffset, type ListStateOptions } from '@/lib/list-state';

interface EnterpriseAuditLogsProps {
  tenantId?: string;
  /** Set to false when the host page already shows its own heading. */
  showHeading?: boolean;
  /** Prefix for the address parameters when the log shares a page with other lists */
  urlPrefix?: string;
}

// Theme-safe badge colors: tinted background + readable text in both light and dark.
const ACTION_COLORS: Record<string, string> = {
  create: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  login: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  update: 'border-primary/30 bg-primary/10 text-primary',
  access: 'border-primary/30 bg-primary/10 text-primary',
  delete: 'border-destructive/30 bg-destructive/10 text-destructive',
  logout: 'bg-muted text-muted-foreground',
  export: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  api_call: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
};

const LIST_OPTIONS: ListStateOptions = {
  filters: {
    action: {},
    entity: {},
    actor: {},
    range: { allowed: ['1d', '7d', '30d', 'custom'] },
    from: {},
    to: {},
  },
  sorts: ['created_at'],
  defaultSort: 'created_at',
  defaultDir: 'desc',
  defaultSize: 25,
};

// Real action names look like "ticket.updated" or "user.login_failed": the colour follows the verb
const actionTone = (action: string) => {
  const verb = action.toLowerCase();
  if (/delet|remov|fail/.test(verb)) return ACTION_COLORS.delete;
  if (/creat|login|publish|activat/.test(verb)) return ACTION_COLORS.create;
  if (/export|api_call/.test(verb)) return ACTION_COLORS.export;
  if (/updat|assign|chang|test|access/.test(verb)) return ACTION_COLORS.update;
  return ACTION_COLORS[action] || 'bg-muted text-muted-foreground';
};

const csvCell = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;

// The tenant service joins users.name onto each row; older payloads carry first_name/last_name instead.
const formatUserName = (log: TenantAuditLog) => {
  if (log.name) return log.name;
  if (log.first_name && log.last_name) return `${log.first_name} ${log.last_name}`;
  return log.email || 'Unknown user';
};

const formatLabel = (value: string) => {
  const text = value.replace(/[_.]/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const EnterpriseAuditLogs: React.FC<EnterpriseAuditLogsProps> = ({ tenantId, showHeading = true, urlPrefix }) => {
  const [auditLogs, setAuditLogs] = useState<TenantAuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(0);
  const [selectedLog, setSelectedLog] = useState<TenantAuditLog | null>(null);
  const [facets, setFacets] = useState<Awaited<ReturnType<typeof tenantService.getAuditLogFacets>> | null>(null);
  const list = useUrlListState(useMemo(() => (urlPrefix ? { ...LIST_OPTIONS, prefix: urlPrefix } : LIST_OPTIONS), [urlPrefix]));
  const { state } = list;

  // A hand-edited link may carry broken dates: they are ignored rather than sent to the server
  const range = (state.filters.range as RangePreset) || '';
  const from = range === 'custom' && isDateKey(state.filters.from) ? state.filters.from : '';
  const to = range === 'custom' && isDateKey(state.filters.to) ? state.filters.to : '';
  const rangeValue = { range: (range === 'custom' && !from && !to ? '' : range) as RangePreset, from, to };

  useEffect(() => {
    let cancelled = false;
    tenantService.getAuditLogFacets(tenantId).then((f) => { if (!cancelled) setFacets(f); }).catch(() => { /* menus fall back to "any" only */ });
    return () => { cancelled = true; };
  }, [tenantId]);

  const loadAuditLogs = useCallback(async () => {
    setLoading(true);
    try {
      const bounds = rangeBounds(rangeValue.range, rangeValue.from, rangeValue.to);
      const result = await tenantService.queryAuditLogs({
        q: state.q,
        action: state.filters.action,
        entity_type: state.filters.entity,
        user_id: state.filters.actor,
        start_date: bounds.start,
        end_date: bounds.end,
        dir: state.dir,
        limit: state.size,
        offset: toOffset(state),
      }, tenantId);
      setTotal(result.total);
      setAuditLogs(result.logs);
    } catch (error) {
      console.error('Error loading audit logs:', error);
      toast.error("Couldn't load audit logs", 'Try again in a moment.');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, state.q, state.filters.action, state.filters.entity, state.filters.actor, rangeValue.range, rangeValue.from, rangeValue.to, state.dir, state.size, state.page]);

  useEffect(() => {
    loadAuditLogs();
  }, [loadAuditLogs]);

  const filteredLogs = auditLogs;

  const chips = useMemo<FilterChip[]>(() => {
    const out: FilterChip[] = [];
    if (state.q) out.push({ key: 'q', label: `Search: “${state.q}”`, onRemove: () => list.setQuery('') });
    if (state.filters.action) out.push({ key: 'action', label: `Action: ${formatLabel(state.filters.action)}`, onRemove: () => list.setFilter('action', '') });
    if (state.filters.entity) out.push({ key: 'entity', label: `Entity: ${formatLabel(state.filters.entity)}`, onRemove: () => list.setFilter('entity', '') });
    if (state.filters.actor) out.push({ key: 'actor', label: `Person: ${facets?.actors.find((a) => a.id === state.filters.actor)?.name ?? 'Selected person'}`, onRemove: () => list.setFilter('actor', '') });
    const text = rangeText(rangeValue);
    if (text) out.push({ key: 'range', label: `Time: ${text}`, onRemove: () => list.update({ filters: { range: '', from: '', to: '' } }) });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, facets, list.update, list.setFilter, list.setQuery]);

  const exportLogs = () => {
    if (filteredLogs.length === 0) {
      toast.info('Nothing to export', 'There are no audit entries on this page.');
      return;
    }
    const header = ['timestamp', 'user', 'action', 'entity_type', 'entity_id', 'ip_address', 'details'];
    const rows = filteredLogs.map((log) => [
      new Date(log.created_at).toISOString(),
      formatUserName(log),
      log.action,
      log.entity_type,
      log.entity_id || '',
      log.ip_address || '',
      JSON.stringify(log.details ?? {}),
    ].map(csvCell).join(','));
    const blob = new Blob([[header.join(','), ...rows].join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `audit-logs-${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Export ready', `${filteredLogs.length} entries saved as CSV.`);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
        {showHeading ? (
          <div>
            <h2 className="text-xl font-semibold">Audit logs</h2>
            <p className="text-muted-foreground">Who changed what in this tenant, and when.</p>
          </div>
        ) : <div />}

        <div className="flex items-center gap-2">
          <Button variant="outline" className="min-h-[44px]" onClick={loadAuditLogs} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </Button>
          <Button variant="outline" className="min-h-[44px]" onClick={exportLogs} disabled={loading}>
            <Download className="mr-2 h-4 w-4" aria-hidden="true" />
            Export page
          </Button>
        </div>
      </div>

      <Card>
        <CardContent className="pt-6">
          <ListToolbar
            query={state.q}
            onQueryChange={list.setQuery}
            searchLabel="Search audit logs"
            searchPlaceholder="Search by person, action or what changed"
            chips={chips}
            onClearAll={list.clearFilters}
          >
            <FilterSelect
              label="Action"
              anyLabel="All actions"
              value={state.filters.action}
              onChange={(v) => list.setFilter('action', v)}
              options={(facets?.actions ?? []).map((a) => ({ value: a.value, label: formatLabel(a.value) }))}
            />
            <FilterSelect
              label="Entity"
              anyLabel="All entities"
              value={state.filters.entity}
              onChange={(v) => list.setFilter('entity', v)}
              options={(facets?.entityTypes ?? []).map((e) => ({ value: e.value, label: formatLabel(e.value) }))}
            />
            <FilterSelect
              label="Person"
              anyLabel="Everyone"
              value={state.filters.actor}
              onChange={(v) => list.setFilter('actor', v)}
              options={(facets?.actors ?? []).map((a) => ({ value: a.id, label: a.name }))}
            />
            <DateRangeFilter
              label="Time"
              value={rangeValue}
              onChange={(v) => list.update({ filters: { range: v.range, from: v.from, to: v.to } })}
            />
          </ListToolbar>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Activity</CardTitle>
          <CardDescription>
            {loading ? 'Loading…' : chips.length > 0 ? `${total.toLocaleString('en-US')} matching entries` : `${total.toLocaleString('en-US')} entries`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading && auditLogs.length === 0 ? (
            <div role="status" className="py-8 text-center text-sm text-muted-foreground">Loading audit logs…</div>
          ) : filteredLogs.length === 0 ? (
            <ListEmptyState
              filtered={chips.length > 0}
              onClear={list.clearFilters}
              title="No audit entries yet"
              hint="Changes to tickets, users and settings will show up here."
              noun="entries"
            />
          ) : (
            <div className="relative overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <SortableHead label="Time" field="created_at" sort={state.sort} dir={state.dir} onSort={() => list.setSort('created_at', state.dir === 'desc' ? 'asc' : 'desc')} />
                    <TableHead>User</TableHead>
                    <TableHead>Action</TableHead>
                    <TableHead>Entity</TableHead>
                    <TableHead>IP address</TableHead>
                    <TableHead className="w-12"><span className="sr-only">Details</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredLogs.map((log, index) => (
                    <TableRow key={log.id || `${log.created_at}-${index}`}>
                      <TableCell>
                        <div className="text-sm">{new Date(log.created_at).toLocaleDateString()}</div>
                        <div className="text-xs text-muted-foreground">{new Date(log.created_at).toLocaleTimeString()}</div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <User className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                          <div>
                            <div className="text-sm font-medium">{formatUserName(log)}</div>
                            {log.email && <div className="text-xs text-muted-foreground">{log.email}</div>}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={actionTone(log.action)}>
                          {formatLabel(log.action)}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="text-sm">{formatLabel(log.entity_type)}</div>
                        {log.entity_id && (
                          <div className="font-mono text-xs text-muted-foreground">
                            {log.entity_id.length > 20 ? `${log.entity_id.substring(0, 20)}…` : log.entity_id}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="font-mono text-sm">{log.ip_address || '—'}</div>
                      </TableCell>
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-11 w-11"
                          aria-label={`View details for ${log.action} on ${log.entity_type}`}
                          onClick={() => setSelectedLog(log)}
                        >
                          <Eye className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          <ListPagination page={state.page} size={state.size} total={total} onPageChange={list.setPage} onSizeChange={list.setSize} noun="entries" className="mt-4" />
        </CardContent>
      </Card>

      <Dialog open={!!selectedLog} onOpenChange={(open) => { if (!open) setSelectedLog(null); }}>
        <DialogContent className="max-h-[80vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Audit entry</DialogTitle>
            <DialogDescription>
              {selectedLog && new Date(selectedLog.created_at).toLocaleString()}
            </DialogDescription>
          </DialogHeader>
          {selectedLog && (
            <div className="space-y-4">
              <dl className="grid grid-cols-2 gap-4 text-sm">
                <div><dt className="text-muted-foreground">User</dt><dd>{formatUserName(selectedLog)}</dd></div>
                <div><dt className="text-muted-foreground">Action</dt><dd>{formatLabel(selectedLog.action)}</dd></div>
                <div><dt className="text-muted-foreground">Entity</dt><dd>{formatLabel(selectedLog.entity_type)}</dd></div>
                <div><dt className="text-muted-foreground">Entity ID</dt><dd className="break-all font-mono">{selectedLog.entity_id || '—'}</dd></div>
                <div><dt className="text-muted-foreground">IP address</dt><dd className="font-mono">{selectedLog.ip_address || '—'}</dd></div>
              </dl>
              <div>
                <div className="mb-2 text-sm text-muted-foreground">Details</div>
                <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">
                  {JSON.stringify(selectedLog.details ?? {}, null, 2)}
                </pre>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default EnterpriseAuditLogs;
