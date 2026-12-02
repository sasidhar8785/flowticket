import React, { useCallback, useEffect, useRef, useState } from 'react';
import { format } from 'date-fns';
import { Loader2, Lock, Mail, MessageSquare, MoreHorizontal, Paperclip, Pencil, Send, Trash2, X } from 'lucide-react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { canChangeComment, can, isCustomer, roleLabel } from '@/lib/permissions';
import { formatFileSize, isPreviewable, downloadAttachment, uploadTicketFiles } from '@/lib/attachments';
import { acceptAttribute, checkFiles, type FileProblem } from '@/lib/upload-policy';
import { useUploadPolicy } from '@/hooks/useUploadPolicy';
import { FileProblemList, UploadHint } from '@/components/ui/UploadFeedback';
import { TicketService, type TicketCommentRecord } from '@/services/ticketService';
import { CannedResponsePicker } from '@/components/tickets/CannedResponsePicker';
import { AI_REPLY_DRAFT_EVENT, type AiReplyDraftDetail } from '@/lib/assistant-events';
import { AttachmentPreviewDialog, type PreviewFile } from '@/components/tickets/AttachmentPreviewDialog';
import { getErrorMessage } from '@/lib/form-errors';

interface TicketCommentsProps {
  ticketId: string;
  user: { id?: string; role?: string | null } | null;
  /** Called after anything changed (comment added / edited / deleted, files attached): refresh history & attachments */
  onChanged?: () => void;
}

type Mode = 'reply' | 'internal';

/** Subtle, theme-safe amber for internal notes: tinted background + border from the amber palette, text from tokens. */
const INTERNAL_NOTE_CLASSES = 'border-amber-500/40 bg-amber-500/10';

export function TicketComments({ ticketId, user, onChanged }: TicketCommentsProps) {
  const { toast } = useToast();
  const customer = isCustomer(user);
  const canWriteInternal = can(user, 'comment.internal');

  const [comments, setComments] = useState<TicketCommentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [mode, setMode] = useState<Mode>('reply');
  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [fileProblems, setFileProblems] = useState<FileProblem[]>([]);
  const uploadPolicy = useUploadPolicy();
  const [sending, setSending] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const [editingId, setEditingId] = useState<string | number | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [pendingDelete, setPendingDelete] = useState<TicketCommentRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [preview, setPreview] = useState<PreviewFile | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setComments(await TicketService.getComments(ticketId));
    } catch (error) {
      setLoadError(getErrorMessage(error, "The comments couldn't be loaded."));
    } finally {
      setLoading(false);
    }
  }, [ticketId]);

  useEffect(() => { load(); }, [load]);

  // "Use this reply" in the AI panel of the ticket page puts the draft in the reply box (always as a public reply).
  useEffect(() => {
    const onDraft = (event: Event) => {
      const detail = (event as CustomEvent<AiReplyDraftDetail>).detail;
      if (!detail || String(detail.ticketId) !== String(ticketId)) return;
      setMode('reply');
      setDraft(detail.text);
    };
    window.addEventListener(AI_REPLY_DRAFT_EVENT, onDraft);
    return () => window.removeEventListener(AI_REPLY_DRAFT_EVENT, onDraft);
  }, [ticketId]);

  // Something else added a comment to this ticket (e.g. "Run tool" posting its result as an internal note).
  useEffect(() => {
    const onChanged = (event: Event) => {
      if (String((event as CustomEvent<{ ticketId?: string }>).detail?.ticketId) === String(ticketId)) load();
    };
    window.addEventListener('ticket-comments-changed', onChanged);
    return () => window.removeEventListener('ticket-comments-changed', onChanged);
  }, [ticketId, load]);

  const internalMode = mode === 'internal' && canWriteInternal;

  const handlePickFiles = (event: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = '';
    const { ok, problems } = checkFiles(picked, uploadPolicy, files);
    setFileProblems(problems);
    if (ok.length > 0) setFiles([...files, ...ok]);
  };

  const handleSend = async () => {
    const content = draft.trim();
    if (!content || sending) return;
    setSending(true);
    try {
      const saved = await TicketService.addComment(ticketId, content, { isInternal: internalMode });
      if (files.length > 0) {
        try {
          await uploadTicketFiles(ticketId, files, saved.id);
        } catch (uploadError) {
          toast({
            title: internalMode ? 'Note added, but the files were not attached' : 'Reply sent, but the files were not attached',
            description: uploadError instanceof Error ? uploadError.message : 'Add them again from Attachments.',
            variant: 'destructive',
          });
        }
      }
      setDraft('');
      setFiles([]);
      // reload to pick up the author name, role and attachments exactly as the server stores them
      await load();
      toast({ title: internalMode ? 'Internal note added' : 'Reply sent' });
      onChanged?.();
    } catch (error) {
      toast({
        title: internalMode ? "Couldn't add the note" : "Couldn't send the reply",
        description: getErrorMessage(error, 'Try again.'),
        variant: 'destructive',
      });
    } finally {
      setSending(false);
    }
  };

  const startEdit = (comment: TicketCommentRecord) => {
    setEditingId(comment.id);
    setEditDraft(comment.content);
  };

  const saveEdit = async () => {
    const content = editDraft.trim();
    if (editingId === null || !content) return;
    setSavingEdit(true);
    try {
      const updated = await TicketService.updateComment(ticketId, editingId, content);
      setComments((prev) => prev.map((c) => (String(c.id) === String(editingId) ? { ...c, ...updated, attachments: c.attachments } : c)));
      setEditingId(null);
      toast({ title: 'Comment updated' });
      onChanged?.();
    } catch (error) {
      toast({ title: "Couldn't save your changes", description: getErrorMessage(error, 'Try again.'), variant: 'destructive' });
    } finally {
      setSavingEdit(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await TicketService.deleteComment(ticketId, pendingDelete.id);
      setComments((prev) => prev.filter((c) => String(c.id) !== String(pendingDelete.id)));
      setPendingDelete(null);
      toast({ title: pendingDelete.is_internal ? 'Internal note deleted' : 'Comment deleted' });
      onChanged?.();
    } catch (error) {
      toast({ title: "Couldn't delete the comment", description: getErrorMessage(error, 'Try again.'), variant: 'destructive' });
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  const composerPlaceholder = internalMode
    ? 'Write a note for your team. The customer will not see it.'
    : customer ? 'Write a message to the support team' : 'Write a reply to the customer';

  return (
    <Card className="border-border">
      <CardHeader className="border-b border-border bg-muted/50">
        <CardTitle className="flex items-center gap-2 text-lg text-foreground">
          <MessageSquare className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
          Conversation{!loading && !loadError ? ` (${comments.length})` : ''}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6 p-6">
        {/* Composer */}
        <div className={cn('space-y-3 rounded-lg border p-3', internalMode ? INTERNAL_NOTE_CLASSES : 'border-border')}>
          {canWriteInternal && (
            <Tabs value={mode} onValueChange={(value) => setMode(value as Mode)}>
              <TabsList className="h-11" aria-label="Type of message">
                <TabsTrigger value="reply" className="h-9 px-4">Reply</TabsTrigger>
                <TabsTrigger value="internal" className="h-9 gap-1.5 px-4">
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  Internal note
                </TabsTrigger>
              </TabsList>
            </Tabs>
          )}
          {internalMode && (
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Only your team can see internal notes.
            </p>
          )}
          <Textarea
            aria-label={internalMode ? 'Internal note' : 'Reply'}
            placeholder={composerPlaceholder}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={4}
            className="resize-y bg-background"
          />
          <FileProblemList problems={fileProblems} onDismiss={() => setFileProblems([])} />
          {files.length > 0 && (
            <ul className="flex flex-wrap gap-2" aria-label="Files to attach">
              {files.map((file, index) => (
                <li key={`${file.name}-${index}`} className="flex items-center gap-1 rounded-md border bg-background py-1 pl-2 pr-1 text-sm">
                  <Paperclip className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  <span className="max-w-[12rem] truncate">{file.name}</span>
                  <span className="text-xs text-muted-foreground">{formatFileSize(file.size)}</span>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-11 w-11"
                    aria-label={`Remove ${file.name}`}
                    onClick={() => setFiles((prev) => prev.filter((_, i) => i !== index))}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                accept={acceptAttribute(uploadPolicy)}
                onChange={handlePickFiles}
                aria-label="Choose files to attach"
                aria-describedby="comment-attachments-hint"
              />
              <Button variant="ghost" className="h-11" onClick={() => fileInput.current?.click()} disabled={sending}>
                <Paperclip className="mr-2 h-4 w-4" aria-hidden="true" />
                Attach files
              </Button>
              {!customer && (
                <CannedResponsePicker
                  ticketId={ticketId}
                  disabled={sending}
                  onInsert={(text) => setDraft((prev) => (prev.trim() ? `${prev.replace(/\s+$/, '')}\n\n${text}` : text))}
                />
              )}
            </div>
            <Button className="h-11" onClick={handleSend} disabled={!draft.trim() || sending}>
              {sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="mr-2 h-4 w-4" aria-hidden="true" />}
              {sending ? 'Sending…' : internalMode ? 'Add note' : 'Send reply'}
            </Button>
          </div>
          <UploadHint policy={uploadPolicy} id="comment-attachments-hint" />
        </div>

        {/* Thread */}
        {loading ? (
          <div role="status" className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            Loading the conversation…
          </div>
        ) : loadError ? (
          <div role="alert" className="py-6 text-center">
            <p className="text-muted-foreground">We couldn't load the conversation. {loadError}</p>
            <Button variant="outline" className="mt-3 h-11" onClick={load}>Try again</Button>
          </div>
        ) : comments.length === 0 ? (
          <div className="py-6 text-center">
            <MessageSquare className="mx-auto mb-3 h-10 w-10 text-muted-foreground/40" aria-hidden="true" />
            <p className="text-muted-foreground">No messages yet</p>
            <p className="text-sm text-muted-foreground">Start the conversation above.</p>
          </div>
        ) : (
          <ol className="space-y-4">
            {comments.map((comment) => {
              const internal = Boolean(comment.is_internal);
              const editing = String(editingId) === String(comment.id);
              const author = comment.author || comment.author_email || 'User';
              const mayChange = canChangeComment(user, comment);
              return (
                <li
                  key={comment.id}
                  className={cn('flex gap-3 rounded-lg border p-3', internal ? INTERNAL_NOTE_CLASSES : 'border-transparent')}
                  data-internal={internal || undefined}
                >
                  <Avatar className="h-8 w-8 shrink-0">
                    <AvatarFallback className={internal ? 'bg-amber-500/20 text-foreground' : 'bg-primary/10 text-primary'}>
                      {author.charAt(0).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-medium text-foreground">{author}</span>
                      {comment.author_role && !customer && (
                        <span className="text-xs text-muted-foreground">{roleLabel(comment.author_role)}</span>
                      )}
                      {comment.source === 'email' && (
                        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                          <Mail className="h-3 w-3" aria-hidden="true" />
                          via email
                        </span>
                      )}
                      {internal && (
                        <Badge variant="outline" className="gap-1 border-amber-500/50 bg-amber-500/15 text-foreground">
                          <Lock className="h-3 w-3" aria-hidden="true" />
                          Internal note
                        </Badge>
                      )}
                      <time className="text-xs text-muted-foreground" dateTime={comment.created_at}>
                        {format(new Date(comment.created_at), 'MMM d, yyyy \'at\' h:mm a')}
                      </time>
                      {comment.edited_at && <span className="text-xs text-muted-foreground">(edited)</span>}
                      {mayChange && !editing && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" className="ml-auto h-11 w-11" aria-label={`Actions for the comment by ${author}`}>
                              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => startEdit(comment)}>
                              <Pencil className="mr-2 h-4 w-4" aria-hidden="true" />
                              Edit
                            </DropdownMenuItem>
                            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setPendingDelete(comment)}>
                              <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
                              Delete
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </div>

                    {editing ? (
                      <div className="space-y-2">
                        <Textarea aria-label="Edit comment" value={editDraft} onChange={(e) => setEditDraft(e.target.value)} rows={4} className="bg-background" />
                        <div className="flex justify-end gap-2">
                          <Button variant="outline" className="h-11" onClick={() => setEditingId(null)} disabled={savingEdit}>Cancel</Button>
                          <Button className="h-11" onClick={saveEdit} disabled={!editDraft.trim() || savingEdit}>
                            {savingEdit ? 'Saving…' : 'Save changes'}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <p className="whitespace-pre-wrap break-words text-sm text-foreground">{comment.content}</p>
                    )}

                    {comment.attachments && comment.attachments.length > 0 && (
                      <ul className="flex flex-wrap gap-2 pt-1">
                        {comment.attachments.map((file) => (
                          <li key={file.id}>
                            <Button
                              variant="outline"
                              className="h-11 max-w-[16rem] gap-2"
                              onClick={() => {
                                if (isPreviewable(file.mimeType)) setPreview({ id: file.id, name: file.name, mimeType: file.mimeType, size: file.size });
                                else downloadAttachment(file.id, file.name).catch(() => toast({ title: "Couldn't download the file", variant: 'destructive' }));
                              }}
                            >
                              <Paperclip className="h-4 w-4 shrink-0" aria-hidden="true" />
                              <span className="truncate">{file.name}</span>
                              <span className="shrink-0 text-xs text-muted-foreground">{formatFileSize(file.size)}</span>
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </CardContent>

      <AttachmentPreviewDialog file={preview} onOpenChange={(open) => { if (!open) setPreview(null); }} />

      <AlertDialog open={pendingDelete !== null} onOpenChange={(open) => { if (!open && !deleting) setPendingDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pendingDelete?.is_internal ? 'Delete this internal note?' : 'Delete this comment?'}</AlertDialogTitle>
            <AlertDialogDescription>It will be permanently removed from the ticket. This can't be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deleting}
              onClick={(e) => { e.preventDefault(); confirmDelete(); }}
            >
              {deleting ? 'Deleting…' : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

export default TicketComments;
