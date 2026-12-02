import React from 'react';
import { RotateCw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { supportedText, type FileProblem, type UploadPolicy } from '@/lib/upload-policy';

/** "Supported: images (JPG, PNG, ...). Up to 10 files, 25 MB each." built from the live server limits. */
export const UploadHint: React.FC<{ policy: UploadPolicy; id?: string; className?: string; as?: 'p' | 'span' }> = ({ policy, id, className, as: Tag = 'p' }) => (
  <Tag id={id} className={className ?? 'text-xs text-muted-foreground'}>{supportedText(policy)}</Tag>
);

interface FileProblemListProps {
  problems: FileProblem[];
  onDismiss: () => void;
  /** Shown when some of the files can be sent again (the server refused them for a temporary reason) */
  onRetry?: () => void;
}

/** Plain-language reason per file that could not be added or sent, with Dismiss and optional Try again (44 px targets). */
export const FileProblemList: React.FC<FileProblemListProps> = ({ problems, onDismiss, onRetry }) => {
  if (problems.length === 0) return null;
  return (
    <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
      <p className="font-medium text-destructive">
        {problems.length === 1 ? "1 file wasn't added" : `${problems.length} files weren't added`}
      </p>
      <ul className="mt-1 space-y-1 text-foreground">
        {problems.map((problem, index) => (
          <li key={`${problem.name}-${index}`}>
            <span className="font-medium break-all">{problem.name}</span>
            <span className="text-muted-foreground">: {problem.message}</span>
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap gap-2">
        {onRetry && (
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={onRetry}>
            <RotateCw className="mr-2 h-4 w-4" aria-hidden="true" />
            Try again
          </Button>
        )}
        <Button type="button" variant="ghost" className="min-h-[44px]" onClick={onDismiss}>
          <X className="mr-2 h-4 w-4" aria-hidden="true" />
          Dismiss
        </Button>
      </div>
    </div>
  );
};

/** Determinate progress while files are being sent (0 to 1). */
export const UploadProgress: React.FC<{ fraction: number; label?: string }> = ({ fraction, label = 'Uploading' }) => {
  const percent = Math.round(Math.min(Math.max(fraction, 0), 1) * 100);
  return (
    <div role="status" aria-live="polite" className="space-y-1">
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{label}…</span>
        <span>{percent}%</span>
      </div>
      <Progress value={percent} aria-label={label} className="h-2" />
    </div>
  );
};
