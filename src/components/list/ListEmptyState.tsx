import React from 'react';
import { SearchX } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface ListEmptyStateProps {
  /** True when a search or filter is active: "no results" instead of "nothing exists yet". */
  filtered: boolean;
  onClear?: () => void;
  /** Shown when nothing exists yet */
  icon?: React.ReactNode;
  title: string;
  hint?: string;
  /** Call to action when nothing exists yet (e.g. "Create article") */
  action?: React.ReactNode;
  noun?: string;
}

/** Tells "nothing exists yet" apart from "no results match your filters" and offers a way out of the latter. */
export function ListEmptyState({ filtered, onClear, icon, title, hint, action, noun = 'results' }: ListEmptyStateProps) {
  if (filtered) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-12 text-center" role="status">
        <SearchX className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
        <h3 className="text-lg font-semibold">No {noun} match your filters</h3>
        <p className="max-w-md text-sm text-muted-foreground">Try a different search or remove a filter.</p>
        {onClear && <Button type="button" variant="outline" className="mt-2 h-11" onClick={onClear}>Clear filters</Button>}
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-12 text-center" role="status">
      <span className="text-muted-foreground">{icon}</span>
      <h3 className="text-lg font-semibold">{title}</h3>
      {hint && <p className="max-w-md text-sm text-muted-foreground">{hint}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
