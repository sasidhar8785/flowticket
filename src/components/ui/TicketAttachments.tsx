import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { apiClient } from '@/lib/api-client';
import { isTenantAdmin } from '@/lib/permissions';
import {
  downloadAttachment,
  formatFileSize,
  isPreviewable,
  uploadTicketFilesDetailed,
  UploadError,
} from '@/lib/attachments';
import { acceptAttribute, checkFiles, type FileProblem } from '@/lib/upload-policy';
import { useUploadPolicy } from '@/hooks/useUploadPolicy';
import { FileProblemList, UploadHint, UploadProgress } from '@/components/ui/UploadFeedback';
import { AttachmentPreviewDialog, type PreviewFile } from '@/components/tickets/AttachmentPreviewDialog';
import { Download, Eye, File as FileGeneric, FileText, Image as ImageIcon, Loader2, Paperclip, Plus, Trash2 } from 'lucide-react';

interface AttachmentFile {
  id: string;
  file_name: string;
  original_name: string;
  file_size: number;
  mime_type: string;
  storage_key: string;
  uploaded_at: string;
  uploaded_by: string;
  comment_id?: number | null;
}

interface TicketAttachmentsProps {
  ticketId: string;
  /** Show the delete action (still limited to the uploader and admins, like the server) */
  canEdit?: boolean;
  /** Show "Add files" (staff on any ticket, customers on their own: the server enforces it) */
  canAdd?: boolean;
  onRefresh?: () => void;
}

const fileIcon = (mimeType: string) => {
  if (mimeType.startsWith('image/')) return <ImageIcon className="h-5 w-5 text-green-600 dark:text-green-400" aria-hidden="true" />;
  if (mimeType === 'application/pdf' || mimeType.startsWith('text/')) return <FileText className="h-5 w-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />;
  return <FileGeneric className="h-5 w-5 text-muted-foreground" aria-hidden="true" />;
};

const formatDate = (value: string) =>
  new Date(value).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const TicketAttachments = React.forwardRef<{ refresh: () => void }, TicketAttachmentsProps>(({
  ticketId,
  canEdit = false,
  canAdd = false,
  onRefresh,
}, ref) => {
  const [attachments, setAttachments] = useState<AttachmentFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewFile | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AttachmentFile | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [problems, setProblems] = useState<FileProblem[]>([]);
  const [retryable, setRetryable] = useState<File[]>([]);
  const policy = useUploadPolicy();
  const fileInput = useRef<HTMLInputElement>(null);
  const { toast } = useToast();
  const { user } = useAuth();

  const fetchAttachments = useCallback(async () => {
    if (!ticketId) return;
    try {
      setLoading(true);
      setError(null);
      const response = await apiClient.fetchRaw(`/api/files/ticket/${encodeURIComponent(ticketId)}`);
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.error || `HTTP ${response.status}`);
      }
      setAttachments(result.files || []);
    } catch (err) {
      console.error('Error fetching attachments:', err);
      setError(err instanceof Error ? err.message : 'Failed to load attachments');
    } finally {
      setLoading(false);
    }
  }, [ticketId]);

  useImperativeHandle(ref, () => ({ refresh: fetchAttachments }), [fetchAttachments]);

  useEffect(() => {
    if (ticketId) fetchAttachments();
  }, [ticketId, fetchAttachments]);

  const canDelete = (attachment: AttachmentFile) =>
    canEdit && Boolean(user) && (isTenantAdmin(user) || String(attachment.uploaded_by) === String(user?.id));

  const handleDownload = async (attachment: AttachmentFile) => {
    try {
      await downloadAttachment(attachment.id, attachment.original_name || attachment.file_name || 'download');
    } catch (err) {
      toast({
        title: "Couldn't download the file",
        description: err instanceof Error ? err.message : 'Try again.',
        variant: 'destructive',
      });
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      const response = await apiClient.fetchRaw(`/api/files/${encodeURIComponent(pendingDelete.id)}`, { method: 'DELETE' });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || `HTTP ${response.status}`);
      }
      setAttachments((prev) => prev.filter((file) => file.id !== pendingDelete.id));
      toast({ title: 'Attachment removed', description: pendingDelete.original_name });
      onRefresh?.();
      setPendingDelete(null);
    } catch (err) {
      toast({
        title: "Couldn't remove the attachment",
        description: err instanceof Error ? err.message : 'Try again.',
        variant: 'destructive',
      });
    } finally {
      setDeleting(false);
    }
  };

  const sendFiles = async (toSend: File[], earlier: FileProblem[] = []) => {
    setUploading(true);
    setProgress(0);
    setRetryable([]);
    setProblems(earlier);
    try {
      const { stored, failures } = await uploadTicketFilesDetailed(ticketId, toSend, undefined, setProgress);
      if (stored > 0) toast({ title: stored === 1 ? 'File attached' : `${stored} files attached` });
      if (failures.length > 0) {
        setProblems([...earlier, ...failures.map((f) => ({ name: f.name, message: f.message }))]);
        setRetryable(toSend.filter((file) => failures.some((f) => f.name === file.name)));
      }
      await fetchAttachments();
      onRefresh?.();
    } catch (err) {
      const failures = err instanceof UploadError ? err.failures : [];
      setProblems(failures.length > 0
        ? [...earlier, ...failures.map((f) => ({ name: f.name, message: f.message }))]
        : [...earlier, { name: toSend.length === 1 ? toSend[0].name : `${toSend.length} files`, message: err instanceof Error ? err.message : 'Try again.' }]);
      setRetryable(toSend);
    } finally {
      setUploading(false);
    }
  };

  const handlePicked = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (picked.length === 0) return;
    const { ok, problems: found } = checkFiles(picked, policy);
    if (ok.length === 0) {
      setRetryable([]);
      setProblems(found);
      return;
    }
    await sendFiles(ok, found);
  };

  const header = (
    <CardHeader className="border-b border-border bg-muted/50">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2 text-lg text-foreground">
          <Paperclip className="h-5 w-5" aria-hidden="true" />
          Attachments
          {attachments.length > 0 && <Badge variant="secondary">{attachments.length}</Badge>}
        </CardTitle>
        {canAdd && (
          <>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              accept={acceptAttribute(policy)}
              onChange={handlePicked}
              aria-label="Choose files to attach"
              aria-describedby="ticket-attachments-hint"
            />
            <Button variant="outline" className="h-11" disabled={uploading} onClick={() => fileInput.current?.click()}>
              {uploading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="mr-2 h-4 w-4" aria-hidden="true" />}
              {uploading ? 'Uploading…' : 'Add files'}
            </Button>
          </>
        )}
      </div>
      {canAdd && <UploadHint policy={policy} id="ticket-attachments-hint" className="mt-2 text-xs text-muted-foreground" />}
      {uploading && <div className="mt-3"><UploadProgress fraction={progress} label="Uploading files" /></div>}
      {problems.length > 0 && (
        <div className="mt-3">
          <FileProblemList
            problems={problems}
            onDismiss={() => { setProblems([]); setRetryable([]); }}
            onRetry={retryable.length > 0 && !uploading ? () => { void sendFiles(retryable); } : undefined}
          />
        </div>
      )}
    </CardHeader>
  );

  if (loading && attachments.length === 0) {
    return (
      <Card className="border-border">
        {header}
        <CardContent role="status" className="flex items-center justify-center gap-2 p-6 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
          Loading attachments…
        </CardContent>
      </Card>
    );
  }

  if (error) {
    return (
      <Card className="border-border">
        {header}
        <CardContent className="p-6">
          <Alert variant="destructive">
            <AlertDescription>We couldn't load the attachments. {error}</AlertDescription>
          </Alert>
          <Button onClick={fetchAttachments} variant="outline" className="mt-4 h-11">Try again</Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="border-border">
      {header}
      <CardContent className="p-6">
        {attachments.length === 0 ? (
          <div className="py-6 text-center text-muted-foreground">
            <Paperclip className="mx-auto mb-2 h-10 w-10 opacity-40" aria-hidden="true" />
            <p>No attachments yet</p>
            {canAdd && <p className="text-sm">Add screenshots, logs or documents with Add files.</p>}
          </div>
        ) : (
          <ul className="space-y-3">
            {attachments.map((attachment) => {
              const name = attachment.original_name || attachment.file_name;
              return (
                <li key={attachment.id} className="flex items-center justify-between gap-2 rounded-lg border border-border p-3 hover:bg-muted/40">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    {fileIcon(attachment.mime_type)}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-foreground">{name}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatFileSize(attachment.file_size)} · {formatDate(attachment.uploaded_at)}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center">
                    {isPreviewable(attachment.mime_type) && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-11 w-11"
                        aria-label={`Preview ${name}`}
                        onClick={() => setPreview({ id: attachment.id, name, mimeType: attachment.mime_type, size: attachment.file_size })}
                      >
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    )}
                    <Button variant="ghost" size="icon" className="h-11 w-11" aria-label={`Download ${name}`} onClick={() => handleDownload(attachment)}>
                      <Download className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    {canDelete(attachment) && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-11 w-11 text-destructive hover:bg-destructive/10 hover:text-destructive"
                        aria-label={`Remove ${name}`}
                        onClick={() => setPendingDelete(attachment)}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>

      <AttachmentPreviewDialog file={preview} onOpenChange={(open) => { if (!open) setPreview(null); }} />

      <AlertDialog open={pendingDelete !== null} onOpenChange={(open) => { if (!open && !deleting) setPendingDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this attachment?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete?.original_name} will be permanently deleted. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deleting}
              onClick={(e) => { e.preventDefault(); confirmDelete(); }}
            >
              {deleting ? 'Removing…' : 'Remove attachment'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
});

TicketAttachments.displayName = 'TicketAttachments';

export default TicketAttachments;
