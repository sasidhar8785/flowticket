import React, { useRef, useState } from 'react';
import { Paperclip, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatFileSize } from '@/lib/attachments';
import { acceptAttribute, checkFiles, type FileProblem } from '@/lib/upload-policy';
import { useUploadPolicy } from '@/hooks/useUploadPolicy';
import { FileProblemList, UploadHint } from '@/components/ui/UploadFeedback';
import { cn } from '@/lib/utils';

interface PendingAttachmentsProps {
  files: File[];
  onChange: (files: File[]) => void;
  maxFiles?: number;
  disabled?: boolean;
}

/**
 * Files chosen on the new-ticket form. They are only held in the browser here and uploaded to the ticket right
 * after it is created (a file cannot belong to a ticket that does not exist yet).
 */
export const PendingAttachments: React.FC<PendingAttachmentsProps> = ({ files, onChange, maxFiles, disabled }) => {
  const livePolicy = useUploadPolicy();
  const policy = maxFiles ? { ...livePolicy, maxFiles } : livePolicy;
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [problems, setProblems] = useState<FileProblem[]>([]);

  const add = (picked: File[]) => {
    const { ok, problems: found } = checkFiles(picked, policy, files);
    setProblems(found);
    if (ok.length > 0) onChange([...files, ...ok]);
  };

  return (
    <div className="space-y-3">
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={acceptAttribute(policy)}
        aria-label="Choose files to attach"
        aria-describedby="pending-attachments-hint"
        onChange={(e) => {
          add(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      <button
        type="button"
        disabled={disabled}
        aria-describedby="pending-attachments-hint"
        onClick={() => input.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          add(Array.from(e.dataTransfer.files));
        }}
        className={cn(
          'flex min-h-[7rem] w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-input px-4 py-6 text-center transition-colors',
          'hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ring-offset-background',
          dragging && 'border-primary bg-primary/5'
        )}
      >
        <Upload className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
        <span className="text-sm font-medium text-foreground">Drop files here or choose files</span>
        <UploadHint policy={policy} id="pending-attachments-hint" as="span" />
      </button>

      <FileProblemList problems={problems} onDismiss={() => setProblems([])} />

      {files.length > 0 && (
        <ul className="space-y-2" aria-label="Files to attach">
          {files.map((file, index) => (
            <li key={`${file.name}-${index}`} className="flex items-center gap-2 rounded-md border bg-background py-1 pl-3 pr-1 text-sm">
              <Paperclip className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{file.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{formatFileSize(file.size)}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-11 w-11 shrink-0"
                aria-label={`Remove ${file.name}`}
                onClick={() => onChange(files.filter((_, i) => i !== index))}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default PendingAttachments;
