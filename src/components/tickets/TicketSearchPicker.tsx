import React, { useEffect, useState } from 'react';
import { Loader2, Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useDebounce } from '@/hooks/use-debounce';
import { searchService, type SearchResult } from '@/services/SearchService';
import { HighlightedText } from '@/components/search/HighlightedText';
import { cn } from '@/lib/utils';

export interface PickedTicket {
  id: string;
  title: string;
  status?: string;
}

interface TicketSearchPickerProps {
  /** Tickets that cannot be chosen (the current ticket, tickets that are already linked). */
  excludeIds?: string[];
  selected: PickedTicket | null;
  onSelect: (ticket: PickedTicket | null) => void;
  autoFocus?: boolean;
  label?: string;
}

const statusLabel = (status?: string) => (status ? status.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '');

/**
 * Search-as-you-type ticket picker (full-text search: title, description, comments, or an exact ticket number).
 * Shows loading, empty and error states; every result is a 44px target.
 */
export const TicketSearchPicker: React.FC<TicketSearchPickerProps> = ({ excludeIds = [], selected, onSelect, autoFocus, label = 'Find a ticket' }) => {
  const [query, setQuery] = useState('');
  const debounced = useDebounce(query, 300);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const term = debounced.trim();
    if (!term) {
      setResults([]);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    searchService
      .search({ query: term, entityType: 'tickets', limit: 8, includeFacets: false })
      .then((response) => { if (!cancelled) setResults(response.results); })
      .catch(() => { if (!cancelled) setError("Search isn't available right now."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [debounced, attempt]);

  const visible = results.filter((r) => !excludeIds.includes(r.id));

  if (selected) {
    return (
      <div className="flex min-h-[44px] items-center justify-between gap-3 rounded-md border border-border bg-muted/40 px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{selected.id}</p>
          <p className="truncate text-sm text-muted-foreground">{selected.title}</p>
        </div>
        <Button type="button" variant="ghost" className="min-h-[44px] shrink-0" onClick={() => onSelect(null)}>
          Change
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden={true} />
        <Input
          type="search"
          aria-label={label}
          placeholder="Search by number, title or text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus={autoFocus}
          className="h-11 pl-9"
        />
      </div>

      <div className="max-h-64 overflow-y-auto rounded-md border border-border" aria-live="polite">
        {!debounced.trim() && !loading && (
          <p className="p-4 text-sm text-muted-foreground">Type a ticket number or a few words from the ticket.</p>
        )}
        {loading && (
          <p role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden={true} /> Searching…
          </p>
        )}
        {error && !loading && (
          <div className="flex items-center justify-between gap-3 p-4">
            <p className="text-sm text-destructive">{error}</p>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
          </div>
        )}
        {!loading && !error && debounced.trim() && visible.length === 0 && (
          <p className="p-4 text-sm text-muted-foreground">No matching tickets.</p>
        )}
        {!loading && !error && visible.map((result) => (
          <button
            key={result.id}
            type="button"
            onClick={() => onSelect({ id: result.id, title: result.title, status: result.metadata?.status })}
            className={cn(
              'flex min-h-[44px] w-full items-start justify-between gap-3 border-b border-border px-3 py-2 text-left last:border-b-0',
              'hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
            )}
          >
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">
                <span className="text-muted-foreground">{result.id}</span>{' '}
                <HighlightedText text={result.highlights?.title?.[0] ?? result.title} />
              </span>
              {result.highlights?.description?.[0] && (
                <span className="block truncate text-xs text-muted-foreground">
                  <HighlightedText text={result.highlights.description[0]} />
                </span>
              )}
            </span>
            {result.metadata?.status && <Badge variant="outline" className="shrink-0 text-xs">{statusLabel(result.metadata.status)}</Badge>}
          </button>
        ))}
      </div>
    </div>
  );
};

export default TicketSearchPicker;
