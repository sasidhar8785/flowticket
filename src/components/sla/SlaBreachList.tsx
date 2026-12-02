import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { CheckCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { apiClient } from '@/lib/api-client';
import { formatDateTime } from '@/lib/datetime';
import { useUrlListState } from '@/hooks/useUrlListState';
import { toOffset, type ListStateOptions } from '@/lib/list-state';
import { FilterSelect, ListEmptyState, ListPagination, ListToolbar, SortableHead, type FilterChip } from '@/components/list';

interface BreachRow {
  id: string;
  ticket_id: string;
  breach_type: string;
  breach_time: string;
  resolved_at: string | null;
  policy_name: string;
  ticket_title: string | null;
  ticket_priority: string | null;
}

const TYPES = [
  { value: 'first_response', label: 'First response' },
  { value: 'resolution', label: 'Resolution' },
  { value: 'escalation', label: 'Escalation' },
];
const PRIORITIES = ['critical', 'high', 'medium', 'low'].map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) }));
const STATES = [
  { value: 'open', label: 'Still open' },
  { value: 'resolved', label: 'Resolved' },
];
// Lives on the SLA page (tabs), so its parameters are prefixed
const LIST_OPTIONS: ListStateOptions = {
  prefix: 'br',
  filters: {
    type: { allowed: TYPES.map((t) => t.value) },
    priority: { allowed: PRIORITIES.map((p) => p.value) },
    state: { allowed: ['open', 'resolved'] },
  },
  sorts: ['breach_time', 'ticket_id', 'type'],
  defaultSort: 'breach_time',
  defaultDir: 'desc',
  defaultSize: 25,
};

const labelFor = (options: Array<{ value: string; label: string }>, value: string) => options.find((o) => o.value === value)?.label ?? value;
const PRIORITY_STYLES: Record<string, string> = {
  critical: 'border-destructive/30 bg-destructive/10 text-destructive',
  high: 'border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400',
  medium: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  low: 'border-primary/30 bg-primary/10 text-primary',
};

/** The tickets that missed an SLA target: searchable, filterable and paged. */
export function SlaBreachList() {
  const list = useUrlListState(LIST_OPTIONS);
  const { state } = list;
  const [rows, setRows] = useState<BreachRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.get<{ breaches: BreachRow[]; total: number }>('/api/sla/breaches', {
        params: {
          include: 'total', q: state.q || undefined, type: state.filters.type || undefined, priority: state.filters.priority || undefined,
          state: state.filters.state || undefined, sort: state.sort, dir: state.dir, limit: state.size, page: state.page,
        },
      });
      setRows(data?.breaches ?? []);
      setTotal(data?.total ?? 0);
    } catch {
      setError('We could not load the breaches. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }, [state.q, state.filters.type, state.filters.priority, state.filters.state, state.sort, state.dir, state.size, state.page]);

  useEffect(() => { load(); }, [load]);

  const chips = useMemo<FilterChip[]>(() => {
    const out: FilterChip[] = [];
    if (state.q) out.push({ key: 'q', label: `Search: “${state.q}”`, onRemove: () => list.setQuery('') });
    if (state.filters.type) out.push({ key: 'type', label: `Type: ${labelFor(TYPES, state.filters.type)}`, onRemove: () => list.setFilter('type', '') });
    if (state.filters.priority) out.push({ key: 'priority', label: `Priority: ${labelFor(PRIORITIES, state.filters.priority)}`, onRemove: () => list.setFilter('priority', '') });
    if (state.filters.state) out.push({ key: 'state', label: labelFor(STATES, state.filters.state), onRemove: () => list.setFilter('state', '') });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.q, state.filters.type, state.filters.priority, state.filters.state]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Breached tickets</CardTitle>
        <CardDescription>Every ticket that missed a response, resolution or escalation target.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ListToolbar
          query={state.q}
          onQueryChange={list.setQuery}
          searchLabel="Search breached tickets"
          searchPlaceholder="Search by ticket number or title"
          chips={chips}
          onClearAll={list.clearFilters}
        >
          <FilterSelect label="Type" anyLabel="All types" value={state.filters.type} onChange={(v) => list.setFilter('type', v)} options={TYPES} />
          <FilterSelect label="Priority" anyLabel="All priorities" value={state.filters.priority} onChange={(v) => list.setFilter('priority', v)} options={PRIORITIES} />
          <FilterSelect label="State" anyLabel="Open and resolved" value={state.filters.state} onChange={(v) => list.setFilter('state', v)} options={STATES} />
        </ListToolbar>

        {error ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm">
            <span>{error}</span>
            <Button variant="outline" className="h-11" onClick={load}>Try again</Button>
          </div>
        ) : loading && rows.length === 0 ? (
          <div role="status" className="py-8 text-center text-sm text-muted-foreground">Loading breaches…</div>
        ) : rows.length === 0 ? (
          <ListEmptyState
            filtered={chips.length > 0}
            onClear={list.clearFilters}
            icon={<CheckCircle className="h-10 w-10 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />}
            title="No breaches"
            hint="No ticket has missed an SLA target."
            noun="breaches"
          />
        ) : (
          <div className={`overflow-x-auto transition-opacity ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableHead label="Ticket" field="ticket_id" sort={state.sort} dir={state.dir} onSort={(f) => list.setSort(f)} />
                  <TableHead>Priority</TableHead>
                  <SortableHead label="Type" field="type" sort={state.sort} dir={state.dir} onSort={(f) => list.setSort(f)} />
                  <TableHead>Policy</TableHead>
                  <SortableHead label="Breached" field="breach_time" sort={state.sort} dir={state.dir} onSort={(f) => list.setSort(f)} />
                  <TableHead>State</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>
                      <Link to={`/tickets/${row.ticket_id}`} className="font-medium text-primary underline-offset-4 hover:underline">{row.ticket_id}</Link>
                      {row.ticket_title && <div className="max-w-xs truncate text-sm text-muted-foreground">{row.ticket_title}</div>}
                    </TableCell>
                    <TableCell>
                      {row.ticket_priority && (
                        <Badge variant="outline" className={PRIORITY_STYLES[row.ticket_priority] ?? 'bg-muted text-muted-foreground'}>{labelFor(PRIORITIES, row.ticket_priority)}</Badge>
                      )}
                    </TableCell>
                    <TableCell>{labelFor(TYPES, row.breach_type)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{row.policy_name}</TableCell>
                    <TableCell className="whitespace-nowrap text-sm">{formatDateTime(row.breach_time)}</TableCell>
                    <TableCell>{row.resolved_at ? <Badge variant="secondary">Resolved</Badge> : <Badge variant="outline">Still open</Badge>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        {!error && <ListPagination page={state.page} size={state.size} total={total} onPageChange={list.setPage} onSizeChange={list.setSize} noun="breaches" />}
      </CardContent>
    </Card>
  );
}

export default SlaBreachList;
