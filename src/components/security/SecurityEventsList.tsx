import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { apiClient } from '@/lib/api-client';
import { formatDateTime } from '@/lib/datetime';
import { isDateKey, rangeBounds, type RangePreset } from '@/lib/date-range';
import { toOffset, type ListStateOptions } from '@/lib/list-state';
import { useUrlListState } from '@/hooks/useUrlListState';
import { DateRangeFilter, FilterSelect, ListEmptyState, ListPagination, ListToolbar, SortableHead, rangeText, type FilterChip } from '@/components/list';

export interface SecurityEvent {
  id: string;
  event_type: string;
  user_id?: string | null;
  ip_address?: string | null;
  risk_level?: string | null;
  details?: unknown;
  created_at: string;
}

const RISKS = ['critical', 'high', 'medium', 'low'].map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) }));
const LIST_OPTIONS: ListStateOptions = {
  prefix: 'ev',
  filters: { risk: { allowed: RISKS.map((r) => r.value) }, type: {}, range: { allowed: ['1d', '7d', '30d', 'custom'] }, from: {}, to: {} },
  sorts: ['created_at'],
  defaultSort: 'created_at',
  defaultDir: 'desc',
  defaultSize: 25,
};
const RISK_STYLES: Record<string, string> = {
  critical: 'border-destructive/30 bg-destructive/10 text-destructive',
  high: 'border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400',
  medium: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  low: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
};
const labelize = (value: string) => value.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Security events with server side filters (risk, type, time), newest/oldest first and real paging. */
export function SecurityEventsList({ onSelect, refreshKey = 0 }: { onSelect: (event: SecurityEvent) => void; refreshKey?: number }) {
  const list = useUrlListState(LIST_OPTIONS);
  const { state } = list;
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [types, setTypes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const range = state.filters.range as RangePreset;
  const from = range === 'custom' && isDateKey(state.filters.from) ? state.filters.from : '';
  const to = range === 'custom' && isDateKey(state.filters.to) ? state.filters.to : '';
  const rangeValue = { range: (range === 'custom' && !from && !to ? '' : range) as RangePreset, from, to };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const bounds = rangeBounds(rangeValue.range, rangeValue.from, rangeValue.to);
      const params: Record<string, string | number> = { limit: state.size, offset: toOffset(state), dir: state.dir };
      if (state.filters.risk) params.risk_level = state.filters.risk;
      if (state.filters.type) params.event_type = state.filters.type;
      if (bounds.start) params.start_date = bounds.start;
      if (bounds.end) params.end_date = bounds.end;
      const res = await apiClient.get<{ events?: SecurityEvent[]; total?: number; event_types?: string[] }>('/api/security/events', { params });
      setEvents(Array.isArray(res?.events) ? res.events : []);
      setTotal(typeof res?.total === 'number' ? res.total : (res?.events ?? []).length);
      if (Array.isArray(res?.event_types)) setTypes(res.event_types);
    } catch {
      setError('We could not load the security events. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.size, state.page, state.dir, state.filters.risk, state.filters.type, rangeValue.range, rangeValue.from, rangeValue.to, refreshKey]);

  useEffect(() => { load(); }, [load]);

  const chips = useMemo<FilterChip[]>(() => {
    const out: FilterChip[] = [];
    if (state.filters.risk) out.push({ key: 'risk', label: `Risk: ${labelize(state.filters.risk)}`, onRemove: () => list.setFilter('risk', '') });
    if (state.filters.type) out.push({ key: 'type', label: `Event: ${labelize(state.filters.type)}`, onRemove: () => list.setFilter('type', '') });
    const text = rangeText(rangeValue);
    if (text) out.push({ key: 'range', label: `Time: ${text}`, onRemove: () => list.update({ filters: { range: '', from: '', to: '' } }) });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.filters.risk, state.filters.type, rangeValue.range, rangeValue.from, rangeValue.to]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Events</CardTitle>
        <CardDescription>Sign-ins and other security-relevant activity in your organization.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ListToolbar query="" onQueryChange={() => undefined} searchLabel="" hideSearch chips={chips} onClearAll={list.clearFilters}>
          <FilterSelect label="Risk level" anyLabel="All risk levels" value={state.filters.risk} onChange={(v) => list.setFilter('risk', v)} options={RISKS} />
          <FilterSelect label="Event type" anyLabel="All event types" value={state.filters.type} onChange={(v) => list.setFilter('type', v)} options={types.map((t) => ({ value: t, label: labelize(t) }))} />
          <DateRangeFilter label="Time" value={rangeValue} onChange={(v) => list.update({ filters: { range: v.range, from: v.from, to: v.to } })} />
        </ListToolbar>

        {error ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm">
            <span>{error}</span>
            <Button variant="outline" className="h-11" onClick={load}>Try again</Button>
          </div>
        ) : loading && events.length === 0 ? (
          <div role="status" className="py-8 text-center text-sm text-muted-foreground">Loading events…</div>
        ) : events.length === 0 ? (
          <ListEmptyState
            filtered={chips.length > 0}
            onClear={list.clearFilters}
            icon={<ShieldCheck className="h-10 w-10" aria-hidden="true" />}
            title="No security events yet"
            hint="Events appear here as people sign in and use the app."
            noun="events"
          />
        ) : (
          <div className={`overflow-x-auto transition-opacity ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableHead label="Time" field="created_at" sort={state.sort} dir={state.dir} onSort={() => list.setSort('created_at', state.dir === 'desc' ? 'asc' : 'desc')} />
                  <TableHead>Event</TableHead>
                  <TableHead>Risk</TableHead>
                  <TableHead>IP address</TableHead>
                  <TableHead className="w-12"><span className="sr-only">Details</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {events.map((event) => (
                  <TableRow key={event.id}>
                    <TableCell className="whitespace-nowrap text-sm">{formatDateTime(event.created_at)}</TableCell>
                    <TableCell className="text-sm font-medium">{labelize(event.event_type)}</TableCell>
                    <TableCell>
                      {event.risk_level ? (
                        <Badge variant="outline" className={RISK_STYLES[event.risk_level] || 'bg-muted text-muted-foreground'}>{labelize(String(event.risk_level))}</Badge>
                      ) : (
                        <span className="text-sm text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-sm">{event.ip_address || '—'}</TableCell>
                    <TableCell>
                      <Button variant="ghost" size="icon" className="h-11 w-11" aria-label={`View details for ${labelize(event.event_type)} at ${formatDateTime(event.created_at)}`} onClick={() => onSelect(event)}>
                        <Eye className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        {!error && <ListPagination page={state.page} size={state.size} total={total} onPageChange={list.setPage} onSizeChange={list.setSize} noun="events" />}
      </CardContent>
    </Card>
  );
}

export default SecurityEventsList;
