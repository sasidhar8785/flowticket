import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  addDays,
  addMonths,
  addWeeks,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  isToday,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import { AlertTriangle, CalendarClock, CalendarDays, ChevronLeft, ChevronRight, Clock, RefreshCw, Workflow } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { apiClient } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import { TICKET_STATUS_OPTIONS, ticketPriorityLabel } from '@/lib/ticket-meta';
import { getErrorMessage } from '@/lib/form-errors';

type EventKind = 'due' | 'sla_resolution' | 'sla_response' | 'sla_breach' | 'workflow';
type View = 'month' | 'week';

interface CalendarEvent {
  id: string;
  kind: EventKind;
  at: Date;
  title: string;
  detail: string;
  /** ticket id, or the workflow id for scheduled automations */
  ref: string;
  overdue: boolean;
}

interface TicketRow {
  id: string;
  title: string;
  status: string;
  priority?: string | null;
  due_date?: string | null;
  sla_due_at?: string | null;
  sla_due_date?: string | null;
  sla_first_response_due_at?: string | null;
  first_response_at?: string | null;
  assignee_name?: string | null;
}

interface BreachRow {
  id: string;
  ticket_id: string;
  breach_type: string;
  breach_time: string;
  resolved_at?: string | null;
  ticket_title?: string;
  ticket_priority?: string;
  policy_name?: string;
}

interface ScheduleRow {
  workflowId: string;
  workflowName: string;
  status: string;
  nextRunAt?: string | null;
  occurrences?: string[];
}

const KIND_META: Record<EventKind, { label: string; chip: string; dot: string }> = {
  due: { label: 'Ticket due', chip: 'border-primary/30 bg-primary/10 text-foreground', dot: 'bg-primary' },
  sla_resolution: { label: 'SLA resolution deadline', chip: 'border-amber-500/40 bg-amber-500/10 text-foreground', dot: 'bg-amber-500' },
  sla_response: { label: 'SLA first response deadline', chip: 'border-orange-500/40 bg-orange-500/10 text-foreground', dot: 'bg-orange-500' },
  sla_breach: { label: 'SLA breach', chip: 'border-destructive/40 bg-destructive/10 text-foreground', dot: 'bg-destructive' },
  workflow: { label: 'Scheduled automation', chip: 'border-border bg-muted text-foreground', dot: 'bg-muted-foreground' },
};
const KIND_ORDER: EventKind[] = ['due', 'sla_resolution', 'sla_response', 'sla_breach', 'workflow'];

const CLOSED = new Set(['resolved', 'closed', 'cancelled']);
const ACTIVE_STATUSES = TICKET_STATUS_OPTIONS.map((o) => o.value).filter((s) => !CLOSED.has(s));
const WEEK_OPTIONS = { weekStartsOn: 1 as const };
const MAX_TICKET_PAGES = 4;

const BREACH_LABEL: Record<string, string> = { first_response: 'First response', resolution: 'Resolution', escalation: 'Escalation' };

const toDate = (value?: string | null): Date | null => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

export default function CalendarPage() {
  const navigate = useNavigate();
  const [view, setView] = useState<View>('month');
  const [cursor, setCursor] = useState(() => new Date());
  const [selected, setSelected] = useState(() => new Date());
  const [enabled, setEnabled] = useState<Record<EventKind, boolean>>({ due: true, sla_resolution: true, sla_response: true, sla_breach: true, workflow: true });

  const [tickets, setTickets] = useState<TicketRow[]>([]);
  const [breaches, setBreaches] = useState<BreachRow[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Parts that could not be loaded (SLA data needs the SLA service, schedules the workflow service): the rest still shows.
  const [partial, setPartial] = useState<string[]>([]);

  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  // the next seven days are always loaded, so the summary card does not depend on which month is on screen
  const [upcomingSchedules, setUpcomingSchedules] = useState<ScheduleRow[]>([]);

  const gridStart = useMemo(
    () => (view === 'month' ? startOfWeek(startOfMonth(cursor), WEEK_OPTIONS) : startOfWeek(cursor, WEEK_OPTIONS)),
    [view, cursor]
  );
  const gridEnd = useMemo(
    () => (view === 'month' ? endOfWeek(endOfMonth(cursor), WEEK_OPTIONS) : endOfWeek(cursor, WEEK_OPTIONS)),
    [view, cursor]
  );
  const days = useMemo(() => eachDayOfInterval({ start: gridStart, end: gridEnd }), [gridStart, gridEnd]);

  const loadTickets = useCallback(async () => {
    setLoading(true);
    setError(null);
    const missing: string[] = [];
    try {
      const collected: TicketRow[] = [];
      let hasNext = true;
      for (let page = 1; hasNext && page <= MAX_TICKET_PAGES; page += 1) {
        const res = await apiClient.get<{ tickets: TicketRow[]; pagination?: { hasNext?: boolean } }>('/api/tickets', {
          params: { status: ACTIVE_STATUSES.join(','), limit: 500, page },
        });
        collected.push(...(res?.tickets ?? []));
        hasNext = Boolean(res?.pagination?.hasNext);
        if (hasNext && page === MAX_TICKET_PAGES) setTruncated(true);
      }
      setTickets(collected);
      if (!hasNext) setTruncated(false);
    } catch (e) {
      setError(getErrorMessage(e, "The calendar couldn't be loaded."));
      setLoading(false);
      return;
    }
    try {
      const res = await apiClient.get<BreachRow[] | { breaches: BreachRow[] }>('/api/sla/breaches', { params: { limit: 100 } });
      setBreaches(Array.isArray(res) ? res : res?.breaches ?? []);
    } catch {
      setBreaches([]);
      missing.push('SLA breaches');
    }
    setPartial((prev) => [...prev.filter((p) => p !== 'SLA breaches'), ...missing]);
    setLoading(false);
  }, []);

  useEffect(() => { void loadTickets(); }, [loadTickets]);

  // Scheduled automations follow the visible dates (the workflow service projects each schedule into the window).
  useEffect(() => {
    let cancelled = false;
    apiClient
      .get<ScheduleRow[]>('/api/workflows/schedules', {
        params: { from: startOfDay(gridStart).toISOString(), to: addDays(startOfDay(gridEnd), 1).toISOString() },
      })
      .then((rows) => {
        if (cancelled) return;
        setSchedules(Array.isArray(rows) ? rows : []);
        setPartial((prev) => prev.filter((p) => p !== 'Scheduled automations'));
      })
      .catch(() => {
        if (cancelled) return;
        setSchedules([]);
        setPartial((prev) => (prev.includes('Scheduled automations') ? prev : [...prev, 'Scheduled automations']));
      });
    return () => { cancelled = true; };
  }, [gridStart, gridEnd]);

  useEffect(() => {
    let cancelled = false;
    const from = new Date();
    apiClient
      .get<ScheduleRow[]>('/api/workflows/schedules', { params: { from: from.toISOString(), to: addDays(from, 7).toISOString() } })
      .then((rows) => { if (!cancelled) setUpcomingSchedules(Array.isArray(rows) ? rows : []); })
      .catch(() => { if (!cancelled) setUpcomingSchedules([]); });
    return () => { cancelled = true; };
  }, []);

  const events = useMemo<CalendarEvent[]>(() => {
    const now = Date.now();
    const out: CalendarEvent[] = [];
    for (const t of tickets) {
      const priority = t.priority ? ` · ${ticketPriorityLabel(t.priority)} priority` : '';
      const due = toDate(t.due_date);
      if (due) out.push({ id: `due-${t.id}`, kind: 'due', at: due, title: t.title, detail: `${t.id}${priority}`, ref: t.id, overdue: due.getTime() < now });
      const sla = toDate(t.sla_due_at ?? t.sla_due_date);
      if (sla) out.push({ id: `sla-${t.id}`, kind: 'sla_resolution', at: sla, title: t.title, detail: `${t.id}${priority}`, ref: t.id, overdue: sla.getTime() < now });
      const first = toDate(t.sla_first_response_due_at);
      if (first && !t.first_response_at) {
        out.push({ id: `first-${t.id}`, kind: 'sla_response', at: first, title: t.title, detail: `${t.id}${priority}`, ref: t.id, overdue: first.getTime() < now });
      }
    }
    for (const b of breaches) {
      const at = toDate(b.breach_time);
      if (!at) continue;
      out.push({
        id: `breach-${b.id}`,
        kind: 'sla_breach',
        at,
        title: b.ticket_title || b.ticket_id,
        detail: `${b.ticket_id} · ${BREACH_LABEL[b.breach_type] ?? b.breach_type} breach${b.policy_name ? ` · ${b.policy_name}` : ''}`,
        ref: b.ticket_id,
        overdue: !b.resolved_at,
      });
    }
    const seen = new Set<string>();
    for (const s of [...schedules, ...upcomingSchedules]) {
      for (const iso of s.occurrences ?? []) {
        const id = `wf-${s.workflowId}-${iso}`;
        const at = toDate(iso);
        if (!at || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, kind: 'workflow', at, title: s.workflowName, detail: 'Runs automatically', ref: s.workflowId, overdue: false });
      }
    }
    return out.sort((a, b) => a.at.getTime() - b.at.getTime());
  }, [tickets, breaches, schedules, upcomingSchedules]);

  const visible = useMemo(() => events.filter((e) => enabled[e.kind]), [events, enabled]);
  const byDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    visible.forEach((e) => {
      const key = format(e.at, 'yyyy-MM-dd');
      map.set(key, [...(map.get(key) ?? []), e]);
    });
    return map;
  }, [visible]);
  const eventsOn = (d: Date) => byDay.get(format(d, 'yyyy-MM-dd')) ?? [];

  const counts = useMemo(() => {
    const now = Date.now();
    const weekAhead = now + 7 * 86400000;
    const openDue = events.filter((e) => e.kind === 'due');
    return {
      today: events.filter((e) => e.kind !== 'sla_breach' && e.kind !== 'workflow' && isToday(e.at)).length,
      overdue: openDue.filter((e) => e.overdue).length,
      sla: events.filter((e) => (e.kind === 'sla_resolution' || e.kind === 'sla_response') && e.at.getTime() >= now && e.at.getTime() <= weekAhead).length,
      automations: events.filter((e) => e.kind === 'workflow' && e.at.getTime() >= now && e.at.getTime() <= weekAhead).length,
    };
  }, [events]);

  const open = (e: CalendarEvent) => navigate(e.kind === 'workflow' ? '/workflows' : `/tickets/${encodeURIComponent(e.ref)}`);

  const step = (direction: 1 | -1) => {
    const next = view === 'month' ? addMonths(cursor, direction) : addWeeks(cursor, direction);
    setCursor(next);
    setSelected(view === 'month' ? startOfMonth(next) : startOfWeek(next, WEEK_OPTIONS));
  };
  const goToday = () => { setCursor(new Date()); setSelected(new Date()); };

  const title = view === 'month'
    ? format(cursor, 'MMMM yyyy')
    : `${format(gridStart, 'MMM d')} – ${format(gridEnd, 'MMM d, yyyy')}`;

  const selectedEvents = eventsOn(selected);
  const weekdayHeads = days.slice(0, 7);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Calendar</h1>
          <p className="text-muted-foreground">Ticket due dates, SLA deadlines and scheduled automations in one place.</p>
        </div>
        <Button variant="outline" className="min-h-[44px]" onClick={() => void loadTickets()} disabled={loading}>
          <RefreshCw className={cn('mr-2 h-4 w-4', loading && 'animate-spin')} aria-hidden="true" />
          Refresh
        </Button>
      </div>

      {error ? (
        <Card>
          <CardContent className="space-y-3 py-8 text-center">
            <p role="alert" className="text-sm text-destructive">{error}</p>
            <Button variant="outline" className="min-h-[44px]" onClick={() => void loadTickets()}>Try again</Button>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              { label: 'Deadlines today', value: counts.today, icon: CalendarDays, hint: 'Due dates and SLA deadlines' },
              { label: 'Overdue tickets', value: counts.overdue, icon: AlertTriangle, hint: 'Open and past their due date' },
              { label: 'SLA deadlines, next 7 days', value: counts.sla, icon: Clock, hint: 'Response and resolution' },
              { label: 'Automations, next 7 days', value: counts.automations, icon: Workflow, hint: 'Scheduled workflow runs' },
            ].map(({ label, value, icon: Icon, hint }) => (
              <Card key={label}>
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                  <CardTitle className="text-sm font-medium">{label}</CardTitle>
                  <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                </CardHeader>
                <CardContent>
                  {loading ? <Skeleton className="h-8 w-12" /> : <div className="text-3xl font-semibold">{value}</div>}
                  <p className="text-xs text-muted-foreground">{hint}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          {(partial.length > 0 || truncated) && (
            <p className="text-sm text-muted-foreground" role="status">
              {partial.length > 0 && `${partial.join(' and ')} couldn't be loaded, so they are missing from the calendar. `}
              {truncated && `Only the most recent ${MAX_TICKET_PAGES * 500} open tickets are shown.`}
            </p>
          )}

          <Card>
            <CardHeader className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Button variant="outline" size="icon" className="h-11 w-11" onClick={() => step(-1)} aria-label={view === 'month' ? 'Previous month' : 'Previous week'}>
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  </Button>
                  <Button variant="outline" size="icon" className="h-11 w-11" onClick={() => step(1)} aria-label={view === 'month' ? 'Next month' : 'Next week'}>
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                  <Button variant="outline" className="min-h-[44px]" onClick={goToday}>Today</Button>
                  <h2 className="ml-2 text-xl font-semibold" aria-live="polite">{title}</h2>
                </div>
                <Tabs value={view} onValueChange={(v) => setView(v as View)}>
                  <TabsList>
                    <TabsTrigger value="month" className="min-h-[36px] px-4">Month</TabsTrigger>
                    <TabsTrigger value="week" className="min-h-[36px] px-4">Week</TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>
              <fieldset className="flex flex-wrap gap-x-5 gap-y-1">
                <legend className="sr-only">Show on the calendar</legend>
                {KIND_ORDER.map((kind) => (
                  <div key={kind} className="flex min-h-[44px] items-center gap-2">
                    <Checkbox id={`kind-${kind}`} checked={enabled[kind]} onCheckedChange={(c) => setEnabled((prev) => ({ ...prev, [kind]: c === true }))} />
                    <span className={cn('h-2.5 w-2.5 rounded-full', KIND_META[kind].dot)} aria-hidden="true" />
                    <Label htmlFor={`kind-${kind}`} className="font-normal">{KIND_META[kind].label}</Label>
                  </div>
                ))}
              </fieldset>
            </CardHeader>
            <CardContent>
              {loading ? (
                <Skeleton className="h-[420px] w-full" role="status" aria-label="Loading the calendar" />
              ) : (
                <div className="overflow-x-auto">
                  <div className="min-w-[640px]" role="grid" aria-label={title}>
                    <div className="grid grid-cols-7 border-b text-xs font-medium text-muted-foreground" role="row">
                      {weekdayHeads.map((d) => (
                        <div key={d.toISOString()} className="px-2 py-2 text-center" role="columnheader">{format(d, 'EEE')}</div>
                      ))}
                    </div>
                    <div className="grid grid-cols-7" role="rowgroup">
                      {days.map((day) => {
                        const list = eventsOn(day);
                        const inMonth = view === 'week' || isSameMonth(day, cursor);
                        const isSelected = isSameDay(day, selected);
                        const shown = view === 'month' ? list.slice(0, 3) : list.slice(0, 12);
                        return (
                          <div
                            key={day.toISOString()}
                            role="gridcell"
                            aria-selected={isSelected}
                            className={cn(
                              'border-b border-r p-1.5',
                              view === 'month' ? 'min-h-[104px]' : 'min-h-[280px]',
                              !inMonth && 'bg-muted/40 text-muted-foreground',
                              isSelected && 'ring-2 ring-inset ring-primary'
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => setSelected(day)}
                              aria-label={`${format(day, 'EEEE, MMMM d')}, ${list.length} ${list.length === 1 ? 'item' : 'items'}`}
                              className={cn(
                                'mb-1 flex h-8 w-8 items-center justify-center rounded-full text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                isToday(day) && 'bg-primary text-primary-foreground'
                              )}
                            >
                              {format(day, 'd')}
                            </button>
                            <ul className="space-y-1">
                              {shown.map((e) => (
                                <li key={e.id}>
                                  <button
                                    type="button"
                                    onClick={() => open(e)}
                                    title={`${format(e.at, 'p')} · ${KIND_META[e.kind].label}: ${e.title}`}
                                    className={cn('flex w-full items-center gap-1 truncate rounded border px-1.5 py-0.5 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', KIND_META[e.kind].chip)}
                                  >
                                    <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', KIND_META[e.kind].dot)} aria-hidden="true" />
                                    <span className="truncate">{format(e.at, 'HH:mm')} {e.title}</span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                            {list.length > shown.length && (
                              <button type="button" onClick={() => setSelected(day)} className="mt-1 px-1 text-xs text-muted-foreground underline underline-offset-2">
                                +{list.length - shown.length} more
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4" aria-hidden="true" />
                {format(selected, 'EEEE, MMMM d')}
              </CardTitle>
              <CardDescription>
                {selectedEvents.length === 0 ? 'Nothing is scheduled for this day.' : `${selectedEvents.length} ${selectedEvents.length === 1 ? 'item' : 'items'}. Select one to open it.`}
              </CardDescription>
            </CardHeader>
            {selectedEvents.length > 0 && (
              <CardContent>
                <ul className="divide-y">
                  {selectedEvents.map((e) => (
                    <li key={e.id}>
                      <button type="button" onClick={() => open(e)} className="flex min-h-[44px] w-full items-center gap-3 py-3 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <span className="w-12 shrink-0 text-sm tabular-nums text-muted-foreground">{format(e.at, 'HH:mm')}</span>
                        <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', KIND_META[e.kind].dot)} aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{e.title}</span>
                          <span className="block truncate text-xs text-muted-foreground">{KIND_META[e.kind].label} · {e.detail}</span>
                        </span>
                        {e.overdue && e.kind !== 'workflow' && <Badge variant="outline" className="border-destructive/40 text-destructive">Overdue</Badge>}
                      </button>
                    </li>
                  ))}
                </ul>
              </CardContent>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
