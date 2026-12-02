import React, { useEffect, useState } from 'react';
import { CalendarDays, ChevronDown, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { FilterChips, ListToolbar, type FilterChip } from '@/components/list';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SavedFiltersDropdown } from '@/components/tickets/SavedFiltersDropdown';
import { formatDate } from '@/lib/datetime';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { TICKET_PRIORITIES, TICKET_PRIORITY_LABELS, TICKET_STATUS_HINTS, TICKET_STATUS_LABELS, TICKET_STATUSES } from '@/lib/ticket-meta';
import {
  applyQuickView,
  countActiveFilters,
  DEFAULT_VIEW,
  matchQuickView,
  type QuickView,
  type TicketViewState,
} from '@/lib/ticket-views';

interface TicketFilterBarProps {
  view: TicketViewState;
  onChange: (changes: Partial<TicketViewState>) => void;
  /** Replaces the whole view (quick views, reset) */
  onReplace: (view: TicketViewState) => void;
  quickViews: QuickView[];
  categories: string[];
  /** Staff can filter by assignee; customers only ever see their own tickets */
  assignees?: Array<{ id: string; name: string }>;
  showAssignee: boolean;
  /** Tickets matching the filters (the server's total, not the size of the page) */
  resultCount: number;
}

const ANY = '__any__';

// ticket-service has no on_hold status: "waiting" is its equivalent, so the filter says so.
const STATUS_FILTER_LABELS: Record<string, string> = { ...TICKET_STATUS_LABELS, waiting: 'Waiting (on hold)' };
const CREATED_LABELS: Record<string, string> = { today: 'Created today', '7d': 'Created in 7 days', '30d': 'Created in 30 days' };
const UPDATED_LABELS: Record<string, string> = { '1d': 'Updated today', '7d': 'Updated in 7 days', '30d': 'Updated in 30 days' };

const keyToDate = (key: string) => (key ? new Date(`${key}T12:00:00Z`) : null);

function describeCreated(view: TicketViewState): string {
  if (view.created !== 'custom') return CREATED_LABELS[view.created] ?? '';
  const from = keyToDate(view.createdFrom);
  const to = keyToDate(view.createdTo);
  const fmt = (d: Date) => formatDate(d, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
  if (from && to) return `Created ${fmt(from)} – ${fmt(to)}`;
  if (from) return `Created since ${fmt(from)}`;
  return to ? `Created until ${fmt(to)}` : '';
}

/** Created-date filter: today / 7 / 30 days / custom range. */
function CreatedFilter({ view, onChange }: { view: TicketViewState; onChange: (changes: Partial<TicketViewState>) => void }) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(view.createdFrom);
  const [to, setTo] = useState(view.createdTo);
  useEffect(() => { setFrom(view.createdFrom); setTo(view.createdTo); }, [view.createdFrom, view.createdTo]);
  const invalid = !!from && !!to && from > to;
  const label = view.created ? describeCreated(view) || 'Created: custom' : 'Created: any time';
  const preset = (created: TicketViewState['created']) => { onChange({ created, createdFrom: '', createdTo: '' }); setOpen(false); };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" className="h-11 justify-between gap-2" aria-label={label}>
          <CalendarDays className="h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />
          <span className="truncate">{label}</span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-60" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-3 p-3">
        <div className="grid gap-1" role="group" aria-label="Created date">
          {([['', 'Any time'], ['today', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days']] as const).map(([value, text]) => (
            <Button key={value || 'any'} variant={view.created === value ? 'secondary' : 'ghost'} className="h-11 justify-start" aria-pressed={view.created === value} onClick={() => preset(value)}>
              {text}
            </Button>
          ))}
        </div>
        <div className="space-y-2 border-t pt-3">
          <p className="text-sm font-medium">Custom range</p>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="created-from" className="text-xs">From</Label>
              <Input id="created-from" type="date" className="h-11" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="created-to" className="text-xs">To</Label>
              <Input id="created-to" type="date" className="h-11" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
            </div>
          </div>
          {invalid && <p role="alert" className="text-xs text-destructive">The start date must be before the end date.</p>}
          <Button className="h-11 w-full" disabled={invalid || (!from && !to)} onClick={() => { onChange({ created: 'custom', createdFrom: from, createdTo: to }); setOpen(false); }}>
            Apply range
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

interface Chip { key: string; label: string; clear: Partial<TicketViewState> }

/** One removable chip per active filter. */
function chipsFor(view: TicketViewState, assignees: Array<{ id: string; name: string }>): Chip[] {
  const chips: Chip[] = [];
  if (view.q.trim()) chips.push({ key: 'q', label: `Search: “${view.q.trim()}”`, clear: { q: '' } });
  view.status.forEach((s) => chips.push({ key: `status-${s}`, label: `Status: ${STATUS_FILTER_LABELS[s] ?? s}`, clear: { status: view.status.filter((v) => v !== s) } }));
  view.priority.forEach((p) => chips.push({ key: `priority-${p}`, label: `Priority: ${TICKET_PRIORITY_LABELS[p as keyof typeof TICKET_PRIORITY_LABELS] ?? p}`, clear: { priority: view.priority.filter((v) => v !== p) } }));
  if (view.category) chips.push({ key: 'category', label: `Category: ${view.category}`, clear: { category: '' } });
  if (view.assignee) {
    const name = view.assignee === 'me' ? 'Me' : view.assignee === 'unassigned' ? 'Unassigned' : assignees.find((a) => a.id === view.assignee)?.name ?? 'Selected person';
    chips.push({ key: 'assignee', label: `Assignee: ${name}`, clear: { assignee: '' } });
  }
  if (view.updated) chips.push({ key: 'updated', label: UPDATED_LABELS[view.updated], clear: { updated: '' } });
  if (view.overdue) chips.push({ key: 'overdue', label: 'Overdue', clear: { overdue: false } });
  if (view.slaBreached) chips.push({ key: 'sla', label: 'SLA breached', clear: { slaBreached: false } });
  if (view.created) chips.push({ key: 'created', label: describeCreated(view), clear: { created: '', createdFrom: '', createdTo: '' } });
  return chips;
}

function MultiSelectMenu({
  label, options, selected, onChange,
}: {
  label: string;
  options: Array<{ value: string; label: string; hint?: string }>;
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const summary = selected.length === 0 ? `All ${label.toLowerCase()}` : selected.length === 1
    ? options.find((o) => o.value === selected[0])?.label ?? selected[0]
    : `${selected.length} selected`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="h-11 justify-between gap-2" aria-label={`${label}: ${summary}`}>
          <span className="text-muted-foreground">{label}:</span>
          <span className="truncate">{summary}</span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-60" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            key={option.value}
            checked={selected.includes(option.value)}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(checked) =>
              onChange(checked ? [...selected, option.value] : selected.filter((v) => v !== option.value))}
            className="min-h-[44px]"
          >
            <span className="flex flex-col">
              <span>{option.label}</span>
              {option.hint && <span className="text-xs text-muted-foreground">{option.hint}</span>}
            </span>
          </DropdownMenuCheckboxItem>
        ))}
        {selected.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <Button variant="ghost" className="h-11 w-full justify-start" onClick={() => onChange([])}>Clear selection</Button>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TicketFilterBar({
  view, onChange, onReplace, quickViews, categories, assignees = [], showAssignee, resultCount,
}: TicketFilterBarProps) {
  // "/" jumps to the search box (like GitHub or Gmail), unless the user is already typing somewhere
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const el = event.target as HTMLElement | null;
      if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.closest('[role="dialog"]'))) return;
      const search = document.querySelector<HTMLInputElement>('input[aria-label="Search tickets"]');
      if (!search) return;
      event.preventDefault();
      search.focus();
      search.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const activeQuick = matchQuickView(view, quickViews);
  const active = countActiveFilters(view);
  const chips = chipsFor(view, assignees);
  // The six detail filters are tucked behind one button so the tickets stay in view; they open by themselves when a filter is on
  const [showFilters, setShowFilters] = useState(active > 0);
  useEffect(() => { if (active > 0) setShowFilters(true); }, [active]);

  return (
    <div className="space-y-3">
      {/* Search (debounced, Enter searches now, Escape clears) with the Filters toggle and saved filters beside it */}
      <ListToolbar
        query={view.q}
        onQueryChange={(q) => onChange({ q })}
        searchLabel="Search tickets"
        searchPlaceholder="Search number, title or requester  (press /)"
        actions={(
          <>
            <Button
              variant={showFilters ? 'secondary' : 'outline'}
              className="h-11 gap-2"
              aria-expanded={showFilters}
              aria-controls="ticket-detail-filters"
              onClick={() => setShowFilters((open) => !open)}
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
              Filters{active > 0 ? ` (${active})` : ''}
            </Button>
            <SavedFiltersDropdown view={view} onApply={onReplace} canShare={showAssignee} />
          </>
        )}
      />

      <div className="flex flex-wrap gap-2" role="group" aria-label="Quick views">
        {quickViews.map((quick) => {
          const selected = activeQuick?.id === quick.id;
          return (
            <Button
              key={quick.id}
              variant={selected ? 'default' : 'outline'}
              className="h-11"
              aria-pressed={selected}
              title={quick.description}
              onClick={() => onReplace(selected ? { ...DEFAULT_VIEW, sort: view.sort, dir: view.dir, size: view.size } : applyQuickView(view, quick))}
            >
              {quick.label}
            </Button>
          );
        })}
      </div>

      <div id="ticket-detail-filters" className={cn(showFilters ? 'flex' : 'hidden', 'flex-wrap items-center gap-2')}>
        <MultiSelectMenu
          label="Status"
          options={TICKET_STATUSES.map((value) => ({ value, label: STATUS_FILTER_LABELS[value], hint: TICKET_STATUS_HINTS[value] }))}
          selected={view.status}
          onChange={(status) => onChange({ status })}
        />
        <MultiSelectMenu
          label="Priority"
          options={TICKET_PRIORITIES.map((value) => ({ value, label: TICKET_PRIORITY_LABELS[value] }))}
          selected={view.priority}
          onChange={(priority) => onChange({ priority })}
        />
        {categories.length > 0 && (
          <Select value={view.category || ANY} onValueChange={(value) => onChange({ category: value === ANY ? '' : value })}>
            <SelectTrigger className="h-11 w-auto min-w-[10rem]" aria-label="Category">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>All categories</SelectItem>
              {categories.map((category) => <SelectItem key={category} value={category}>{category}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        {showAssignee && (
          <Select value={view.assignee || ANY} onValueChange={(value) => onChange({ assignee: value === ANY ? '' : value })}>
            <SelectTrigger className="h-11 w-auto min-w-[10rem]" aria-label="Assignee">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>Anyone</SelectItem>
              <SelectItem value="me">Assigned to me</SelectItem>
              <SelectItem value="unassigned">Unassigned</SelectItem>
              {assignees.map((person) => <SelectItem key={person.id} value={person.id}>{person.name}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Select value={view.updated || ANY} onValueChange={(value) => onChange({ updated: (value === ANY ? '' : value) as TicketViewState['updated'] })}>
          <SelectTrigger className="h-11 w-auto min-w-[10rem]" aria-label="Last updated">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>Any time</SelectItem>
            <SelectItem value="1d">Updated today</SelectItem>
            <SelectItem value="7d">Updated in 7 days</SelectItem>
            <SelectItem value="30d">Updated in 30 days</SelectItem>
          </SelectContent>
        </Select>
        <CreatedFilter view={view} onChange={onChange} />
        <Button variant={view.overdue ? 'secondary' : 'outline'} className="h-11" aria-pressed={view.overdue} onClick={() => onChange({ overdue: !view.overdue })}>
          Overdue
        </Button>
        {showAssignee && (
          <Button variant={view.slaBreached ? 'secondary' : 'outline'} className="h-11" aria-pressed={view.slaBreached} onClick={() => onChange({ slaBreached: !view.slaBreached })}>
            SLA breached
          </Button>
        )}
        {active > 0 && (
          <Button variant="ghost" className="h-11" onClick={() => onReplace({ ...DEFAULT_VIEW, sort: view.sort, dir: view.dir, size: view.size })}>
            <RotateCcw className="mr-2 h-4 w-4" aria-hidden="true" />
            Reset filters
          </Button>
        )}
      </div>

      <FilterChips
        chips={chips.map<FilterChip>((chip) => ({ key: chip.key, label: chip.label, onRemove: () => onChange(chip.clear) }))}
        onClearAll={() => onReplace({ ...DEFAULT_VIEW, sort: view.sort, dir: view.dir, size: view.size })}
      />

      <p className={cn('text-sm text-muted-foreground')} aria-live="polite">
        {active > 0
          ? `${resultCount.toLocaleString('en-US')} ${resultCount === 1 ? 'ticket matches' : 'tickets match'} these filters`
          : `${resultCount.toLocaleString('en-US')} ${resultCount === 1 ? 'ticket' : 'tickets'}`}
      </p>
    </div>
  );
}

export default TicketFilterBar;
