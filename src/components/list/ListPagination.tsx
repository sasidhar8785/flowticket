import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DEFAULT_PAGE_SIZES, pageCount, pageWindow, rangeLabel } from '@/lib/list-state';

interface ListPaginationProps {
  page: number;
  size: number;
  total: number;
  onPageChange: (page: number) => void;
  onSizeChange?: (size: number) => void;
  sizes?: readonly number[];
  /** Plural noun used in the summary and labels, e.g. "articles". */
  noun?: string;
  className?: string;
}

/** "1–25 of 312 articles", a page-size picker and Previous / numbered pages / Next. Hidden when nothing is listed. */
export function ListPagination({ page, size, total, onPageChange, onSizeChange, sizes = DEFAULT_PAGE_SIZES, noun = 'results', className }: ListPaginationProps) {
  if (total <= 0) return null;
  const pages = pageCount(size, total);
  const current = Math.min(page, pages);
  return (
    <nav aria-label={`${noun} pages`} className={`flex flex-col items-center justify-between gap-3 border-t pt-4 sm:flex-row ${className ?? ''}`}>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {rangeLabel(current, size, total)} {noun}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {onSizeChange && (
          <Select value={String(size)} onValueChange={(v) => onSizeChange(Number(v))}>
            <SelectTrigger className="h-11 w-40" aria-label={`${noun} per page`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {sizes.map((s) => <SelectItem key={s} value={String(s)}>{s} per page</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        {pages > 1 && (
          <>
            <Button type="button" variant="outline" className="h-11 gap-1" disabled={current <= 1} onClick={() => onPageChange(current - 1)}>
              <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Previous
            </Button>
            <div className="hidden items-center gap-1 sm:flex">
              {pageWindow(current, pages).map((n) => (
                <Button
                  key={n}
                  type="button"
                  variant={n === current ? 'default' : 'outline'}
                  className="h-11 min-w-11 px-3"
                  aria-label={`Page ${n}`}
                  aria-current={n === current ? 'page' : undefined}
                  onClick={() => onPageChange(n)}
                >
                  {n}
                </Button>
              ))}
            </div>
            <span className="text-sm text-muted-foreground sm:hidden">Page {current} of {pages}</span>
            <Button type="button" variant="outline" className="h-11 gap-1" disabled={current >= pages} onClick={() => onPageChange(current + 1)}>
              Next <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </>
        )}
      </div>
    </nav>
  );
}
