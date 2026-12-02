import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { TableHead } from '@/components/ui/table';
import { cn } from '@/lib/utils';

interface SortableHeadProps {
  label: string;
  field: string;
  sort: string;
  dir: 'asc' | 'desc';
  onSort: (field: string) => void;
  className?: string;
}

/** A table header that sorts by its column; announces the order to screen readers. */
export function SortableHead({ label, field, sort, dir, onSort, className }: SortableHeadProps) {
  const active = sort === field;
  const Icon = !active ? ArrowUpDown : dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <TableHead className={className} aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        className={cn('-ml-2 inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-left font-medium hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring', active ? 'text-foreground' : 'text-muted-foreground')}
        onClick={() => onSort(field)}
      >
        {label}
        <Icon className={cn('h-3.5 w-3.5', !active && 'opacity-50')} aria-hidden="true" />
      </button>
    </TableHead>
  );
}
