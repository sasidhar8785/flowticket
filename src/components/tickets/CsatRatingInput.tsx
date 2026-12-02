import React from 'react';
import { Meh, ThumbsDown, ThumbsUp, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { CSAT_LABELS, type CsatRating } from '@/services/ticketFeaturesService';

export const CSAT_ICONS: Record<CsatRating, LucideIcon> = { good: ThumbsUp, neutral: Meh, bad: ThumbsDown };
export const CSAT_ORDER: CsatRating[] = ['good', 'neutral', 'bad'];

/** Theme-token colours for each rating (text on tinted background). */
export const CSAT_TONE: Record<CsatRating, string> = {
  good: 'text-emerald-700 dark:text-emerald-400',
  neutral: 'text-muted-foreground',
  bad: 'text-destructive',
};

interface CsatRatingInputProps {
  value: CsatRating | null;
  onChange: (rating: CsatRating) => void;
  disabled?: boolean;
  /** Accessible name of the group. */
  label?: string;
}

/** Three large radio buttons (good / okay / bad). Each is at least 44px tall and keyboard operable. */
export const CsatRatingInput: React.FC<CsatRatingInputProps> = ({ value, onChange, disabled, label = 'How did we do?' }) => (
  <div role="radiogroup" aria-label={label} className="grid grid-cols-3 gap-2">
    {CSAT_ORDER.map((rating) => {
      const Icon = CSAT_ICONS[rating];
      const selected = value === rating;
      return (
        <button
          key={rating}
          type="button"
          role="radio"
          aria-checked={selected}
          disabled={disabled}
          onClick={() => onChange(rating)}
          className={cn(
            'flex min-h-[64px] flex-col items-center justify-center gap-1 rounded-lg border px-2 py-2 text-sm font-medium transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
            'disabled:cursor-not-allowed disabled:opacity-60',
            selected ? 'border-primary bg-primary/10 text-foreground' : 'border-border bg-background hover:bg-muted/50'
          )}
        >
          <Icon className={cn('h-6 w-6', selected ? CSAT_TONE[rating] : 'text-muted-foreground')} aria-hidden={true} />
          {CSAT_LABELS[rating]}
        </button>
      );
    })}
  </div>
);

export default CsatRatingInput;
