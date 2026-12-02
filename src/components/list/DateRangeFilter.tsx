import React, { useEffect, useState } from 'react';
import { CalendarDays, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatDate } from '@/lib/datetime';
import { RANGE_PRESETS, describeRange, type RangePreset } from '@/lib/date-range';

export interface DateRangeValue { range: RangePreset; from: string; to: string }

const keyLabel = (key: string) => formatDate(new Date(`${key}T12:00:00Z`), { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** Text of an active range ("Last 7 days", "Mar 1, 2026 – Mar 31, 2026"); '' when no range is set. */
export const rangeText = (value: DateRangeValue) => describeRange(value.range, value.from, value.to, keyLabel);

interface DateRangeFilterProps {
  /** What the dates mean, e.g. "Created", "Time", "Updated" */
  label: string;
  value: DateRangeValue;
  onChange: (value: DateRangeValue) => void;
  /** Omit the "Last 24 hours" preset (e.g. for lists that are rarely that fresh) */
  presets?: Array<'1d' | '7d' | '30d'>;
}

/** Any time / presets / custom From-To range in one popover. */
export function DateRangeFilter({ label, value, onChange, presets = ['1d', '7d', '30d'] }: DateRangeFilterProps) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);
  useEffect(() => { setFrom(value.from); setTo(value.to); }, [value.from, value.to]);
  const invalid = !!from && !!to && from > to;
  const active = rangeText(value);
  const text = active ? `${label}: ${active}` : `${label}: any time`;
  const idBase = `range-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const choose = (range: RangePreset) => { onChange({ range, from: '', to: '' }); setOpen(false); };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" className="h-11 w-full justify-between gap-2 sm:w-auto" aria-label={text}>
          <CalendarDays className="h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />
          <span className="truncate">{text}</span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-60" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-3 p-3">
        <div className="grid gap-1" role="group" aria-label={`${label} date`}>
          {RANGE_PRESETS.filter((p) => p.value === '' || presets.includes(p.value as '1d' | '7d' | '30d')).map((p) => (
            <Button key={p.value || 'any'} variant={value.range === p.value ? 'secondary' : 'ghost'} className="h-11 justify-start" aria-pressed={value.range === p.value} onClick={() => choose(p.value)}>
              {p.label}
            </Button>
          ))}
        </div>
        <div className="space-y-2 border-t pt-3">
          <p className="text-sm font-medium">Custom range</p>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor={`${idBase}-from`} className="text-xs">From</Label>
              <Input id={`${idBase}-from`} type="date" className="h-11" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${idBase}-to`} className="text-xs">To</Label>
              <Input id={`${idBase}-to`} type="date" className="h-11" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
            </div>
          </div>
          {invalid && <p role="alert" className="text-xs text-destructive">The start date must be before the end date.</p>}
          <Button className="h-11 w-full" disabled={invalid || (!from && !to)} onClick={() => { onChange({ range: 'custom', from, to }); setOpen(false); }}>
            Apply range
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
