import React, { useEffect, useState } from 'react';
import { Download, Loader2, FileX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  fetchAttachmentBlob,
  formatFileSize,
  looksLikePdf,
  previewKind,
  saveBlob,
} from '@/lib/attachments';

export interface PreviewFile {
  id: string;
  name: string;
  mimeType: string;
  size?: number | null;
}

interface AttachmentPreviewDialogProps {
  file: PreviewFile | null;
  onOpenChange: (open: boolean) => void;
}

type State =
  | { status: 'loading' }
  | { status: 'ready'; url: string; blob: Blob; kind: 'image' | 'pdf' | null }
  | { status: 'error'; message: string };

/**
 * Inline preview of images and PDFs. The file is fetched with the user's token and shown from an object URL;
 * images in <img>, PDFs in the browser's viewer after checking the %PDF- signature. Anything else, and every
 * download, is saved as a file instead of being opened.
 */
export function AttachmentPreviewDialog({ file, onOpenChange }: AttachmentPreviewDialogProps) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!file) return undefined;
    let cancelled = false;
    let objectUrl: string | null = null;
    setState({ status: 'loading' });

    (async () => {
      try {
        const blob = await fetchAttachmentBlob(file.id);
        if (cancelled) return;
        let kind = previewKind(file.mimeType);
        if (kind === 'pdf' && !(await looksLikePdf(blob))) kind = null;
        if (cancelled) return;
        objectUrl = kind ? URL.createObjectURL(new Blob([blob], { type: kind === 'pdf' ? 'application/pdf' : blob.type })) : '';
        setState({ status: 'ready', url: objectUrl, blob, kind });
      } catch (error) {
        if (!cancelled) {
          setState({ status: 'error', message: error instanceof Error ? error.message : "The file couldn't be loaded." });
        }
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file, attempt]);

  const open = file !== null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-4xl grid-rows-[auto_minmax(0,1fr)_auto]">
        <DialogHeader>
          <DialogTitle className="truncate pr-6">{file?.name ?? 'Attachment'}</DialogTitle>
          <DialogDescription>
            {file ? `${file.mimeType}${file.size ? ` · ${formatFileSize(file.size)}` : ''}` : ''}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-[40vh] overflow-auto rounded-md border bg-muted/30">
          {state.status === 'loading' && (
            <div role="status" className="flex h-full min-h-[40vh] items-center justify-center text-muted-foreground">
              <Loader2 className="mr-2 h-5 w-5 animate-spin" aria-hidden="true" />
              Loading preview…
            </div>
          )}
          {state.status === 'error' && (
            <div role="alert" className="flex h-full min-h-[40vh] flex-col items-center justify-center gap-3 p-6 text-center">
              <FileX className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm text-muted-foreground">{state.message}</p>
              <Button variant="outline" className="h-11" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
            </div>
          )}
          {state.status === 'ready' && state.kind === 'image' && (
            <img src={state.url} alt={file?.name ?? 'Attachment preview'} className="mx-auto max-h-[70vh] max-w-full object-contain" />
          )}
          {state.status === 'ready' && state.kind === 'pdf' && (
            <iframe src={state.url} title={file?.name ?? 'PDF preview'} className="h-[70vh] w-full" />
          )}
          {state.status === 'ready' && state.kind === null && (
            <div className="flex h-full min-h-[40vh] flex-col items-center justify-center gap-2 p-6 text-center">
              <FileX className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm text-muted-foreground">There's no preview for this file type. Download it to open it.</p>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" className="h-11" onClick={() => onOpenChange(false)}>Close</Button>
          <Button
            className="h-11"
            disabled={state.status !== 'ready'}
            onClick={() => { if (file && state.status === 'ready') saveBlob(state.blob, file.name); }}
          >
            <Download className="mr-2 h-4 w-4" aria-hidden="true" />
            Download
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default AttachmentPreviewDialog;
