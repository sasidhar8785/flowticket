import React, { useEffect, useRef, useState } from 'react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

const ANY = '__any__';

export interface FilterChip {
  key: string;
  label: string;
  onRemove: () => void;
}

/** One removable chip per active filter, with "Clear all". */
export function FilterChips({ chips, onClearAll, className }: { chips: FilterChip[]; onClearAll?: () => void; className?: string }) {
  if (chips.length === 0) return null;
  return (
    <ul className={cn('flex flex-wrap items-center gap-2', className)} aria-label="Active filters">
      {chips.map((chip) => (
        <li key={chip.key}>
          <Badge variant="secondary" className="h-8 gap-1 pl-3 pr-1 text-sm font-normal">
            <span className="max-w-[16rem] truncate">{chip.label}</span>
            {/* 44px hit area (HIG); the visible circle stays 24px and the negative margins keep the chip compact */}
            <button
              type="button"
              className="group -mx-2.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:outline-none"
              aria-label={`Remove filter ${chip.label}`}
              onClick={chip.onRemove}
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-full group-hover:bg-background/60 group-focus-visible:ring-2 group-focus-visible:ring-ring">
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            </button>
          </Badge>
        </li>
      ))}
      {onClearAll && chips.length > 0 && (
        <li>
          <Button type="button" variant="ghost" className="h-11 px-3 text-sm" onClick={onClearAll}>Clear all</Button>
        </li>
      )}
    </ul>
  );
}

interface FilterSelectProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  /** Text of the "no filter" entry, e.g. "All statuses" */
  anyLabel: string;
  className?: string;
}

/** A labelled single-choice filter with an "any" entry; the value '' means no filter. */
export function FilterSelect({ label, value, onChange, options: given, anyLabel, className }: FilterSelectProps) {
  // a value from a shared link that is not (or not yet) in the menu still shows as selected
  const options = value && !given.some((o) => o.value === value) ? [...given, { value, label: value }] : given;
  return (
    <Select value={value || ANY} onValueChange={(v) => onChange(v === ANY ? '' : v)}>
      <SelectTrigger className={cn('h-11 w-full sm:w-auto sm:min-w-[11rem]', className)} aria-label={label}>
        <SelectValue placeholder={anyLabel} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ANY}>{anyLabel}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

interface ListToolbarProps {
  /** Committed search text (from the URL). */
  query: string;
  onQueryChange: (q: string) => void;
  searchLabel: string;
  searchPlaceholder?: string;
  /** Filter controls; on phones they sit behind one "Filters" button. */
  children?: React.ReactNode;
  chips?: FilterChip[];
  onClearAll?: () => void;
  /** Right side of the first row (sort menu, view switch, export...). */
  actions?: React.ReactNode;
  /** Live summary, e.g. "1–25 of 312 articles". */
  summary?: React.ReactNode;
  debounceMs?: number;
  /** Filters only (no search box), for lists without free text search */
  hideSearch?: boolean;
  className?: string;
}

/**
 * Search box (debounced), filters, active-filter chips and a result summary for a list screen.
 * Phones: search stays visible, filters collapse behind one button that shows how many are active.
 */
export function ListToolbar({
  query, onQueryChange, searchLabel, searchPlaceholder, children, chips = [], onClearAll, actions, summary, debounceMs = 300, hideSearch = false, className,
}: ListToolbarProps) {
  const [text, setText] = useState(query);
  const [open, setOpen] = useState(false);
  const committed = useRef(query);

  // external change (Clear all, back button) replaces the text
  useEffect(() => {
    if (query !== committed.current) { committed.current = query; setText(query); }
  }, [query]);

  useEffect(() => {
    if (text === committed.current) return undefined;
    const timer = setTimeout(() => { committed.current = text; onQueryChange(text); }, debounceMs);
    return () => clearTimeout(timer);
  }, [text, debounceMs, onQueryChange]);

  const commit = (value: string) => { committed.current = value; setText(value); onQueryChange(value); };
  const filterCount = chips.filter((c) => c.key !== 'q').length;

  return (
    <div className={cn('space-y-3', className)}>
      <div className="flex flex-wrap items-center gap-2">
        {!hideSearch && <div className="relative min-w-0 flex-1 basis-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            type="search"
            className="h-11 pl-9 pr-10 [&::-webkit-search-cancel-button]:hidden"
            aria-label={searchLabel}
            placeholder={searchPlaceholder ?? searchLabel}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); commit(text); }
              if (e.key === 'Escape' && text) { e.preventDefault(); commit(''); }
            }}
          />
          {text && (
            <button
              type="button"
              className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
              aria-label="Clear search"
              onClick={() => commit('')}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>}
        {children && (
          <Button
            type="button"
            variant="outline"
            className="h-11 gap-2 md:hidden"
            aria-expanded={open}
            aria-controls="list-toolbar-filters"
            onClick={() => setOpen((v) => !v)}
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            Filters
            {filterCount > 0 && <Badge className="ml-1 h-5 min-w-5 justify-center px-1.5">{filterCount}</Badge>}
          </Button>
        )}
        {actions}
      </div>
      {children && (
        <div id="list-toolbar-filters" className={cn('flex-wrap items-center gap-2', open ? 'flex flex-col items-stretch sm:flex-row' : 'hidden', 'md:flex md:flex-row')}>
          {children}
        </div>
      )}
      <FilterChips chips={chips} onClearAll={onClearAll} />
      {summary && <p className="text-sm text-muted-foreground" aria-live="polite">{summary}</p>}
    </div>
  );
}
