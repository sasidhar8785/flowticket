import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, MessageSquareText, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/contexts/AuthContext';
import { isStaff, isTenantAdmin } from '@/lib/permissions';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { toast } from '@/components/common/appToast';
import { CannedResponseDialog } from '@/components/settings/CannedResponseDialog';
import { cannedResponsesApi, type CannedPlaceholder, type CannedResponse } from '@/services/ticketFeaturesService';
import { getErrorMessage } from '@/lib/form-errors';

/**
 * Settings > Canned responses. The tenant library: shared responses (managed by admins) and personal ones
 * (managed by their owner). Agents insert them from the reply box on a ticket.
 */
const CannedResponsesSettings: React.FC = () => {
  const { user } = useAuth();
  const { confirm, confirmDialog } = useConfirm();
  const [responses, setResponses] = useState<CannedResponse[] | null>(null);
  const [placeholders, setPlaceholders] = useState<CannedPlaceholder[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<CannedResponse | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    document.title = 'Canned responses | FlowTicket';
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [list, keys] = await Promise.all([cannedResponsesApi.list(), cannedResponsesApi.placeholders()]);
      setResponses(list);
      setPlaceholders(keys);
    } catch (e) {
      setError(getErrorMessage(e, "Canned responses couldn't be loaded."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (responses ?? []).filter((r) => !term || r.title.toLowerCase().includes(term) || r.body.toLowerCase().includes(term));
  }, [responses, query]);

  if (!isStaff(user?.role)) {
    return (
      <div className="py-12 text-center">
        <h1 className="text-xl font-semibold">Canned responses are for agents</h1>
        <p className="text-muted-foreground">Ask an administrator if you need access.</p>
      </div>
    );
  }

  const handleSaved = (saved: CannedResponse) => {
    setResponses((current) => {
      const list = current ?? [];
      return list.some((r) => r.id === saved.id) ? list.map((r) => (r.id === saved.id ? saved : r)) : [saved, ...list];
    });
    toast.success('Response saved');
    if (saved.unknownPlaceholders?.length) {
      toast.warning('Unknown placeholders', `${saved.unknownPlaceholders.map((k) => `{{${k}}}`).join(', ')} will be left as written.`);
    }
  };

  const handleDelete = async (response: CannedResponse) => {
    const ok = await confirm({
      title: `Delete “${response.title}”?`,
      description: response.scope === 'shared' ? 'Every agent loses this response. This can’t be undone.' : 'This can’t be undone.',
      confirmLabel: 'Delete response',
      destructive: true,
    });
    if (!ok) return;
    setDeletingId(response.id);
    try {
      await cannedResponsesApi.remove(response.id);
      setResponses((current) => (current ? current.filter((r) => r.id !== response.id) : current));
      toast.success('Response deleted');
    } catch (e) {
      toast.error("Couldn't delete the response", e instanceof Error ? e.message : undefined);
    } finally {
      setDeletingId(null);
    }
  };

  const openNew = () => { setEditing(null); setDialogOpen(true); };
  const openEdit = (response: CannedResponse) => { setEditing(response); setDialogOpen(true); };

  return (
    <div className="page-wide space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Canned responses</h1>
          <p className="text-muted-foreground">Reusable replies with placeholders such as the requester’s name and the ticket number.</p>
        </div>
        <Button className="min-h-[44px]" onClick={openNew}>
          <Plus className="mr-2 h-4 w-4" aria-hidden={true} />
          New response
        </Button>
      </div>

      <div className="relative sm:w-80">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden={true} />
        <Input type="search" aria-label="Search canned responses" placeholder="Search responses" value={query} onChange={(e) => setQuery(e.target.value)} className="h-11 pl-9" />
      </div>

      {error ? (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-6">
            <p role="alert" className="text-destructive">{error}</p>
            <Button variant="outline" className="min-h-[44px]" onClick={load}>Try again</Button>
          </CardContent>
        </Card>
      ) : responses === null ? (
        <p role="status" className="flex items-center gap-2 py-8 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden={true} /> Loading responses…
        </p>
      ) : responses.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 p-10 text-center">
            <MessageSquareText className="h-8 w-8 text-muted-foreground" aria-hidden={true} />
            <div>
              <h2 className="font-medium">No canned responses yet</h2>
              <p className="text-sm text-muted-foreground">Save the replies you send again and again, then insert them from any ticket.</p>
            </div>
            <Button className="min-h-[44px]" onClick={openNew}>Create the first one</Button>
          </CardContent>
        </Card>
      ) : visible.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">No responses match “{query}”.</p>
      ) : (
        <ul className="space-y-3">
          {visible.map((response) => (
            <li key={response.id}>
              <Card>
                <CardHeader className="pb-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <CardTitle className="truncate text-base">{response.title}</CardTitle>
                      <Badge variant={response.scope === 'shared' ? 'secondary' : 'outline'} className="text-xs">
                        {response.scope === 'shared' ? 'Shared with the team' : 'Only you'}
                      </Badge>
                    </div>
                    {response.canManage && (
                      <div className="flex shrink-0">
                        <Button variant="ghost" size="icon" className="h-11 w-11" aria-label={`Edit ${response.title}`} onClick={() => openEdit(response)}>
                          <Pencil className="h-4 w-4" aria-hidden={true} />
                        </Button>
                        <Button variant="ghost" size="icon" className="h-11 w-11 text-destructive hover:text-destructive" aria-label={`Delete ${response.title}`} onClick={() => handleDelete(response)} disabled={deletingId === response.id}>
                          {deletingId === response.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden={true} /> : <Trash2 className="h-4 w-4" aria-hidden={true} />}
                        </Button>
                      </div>
                    )}
                  </div>
                </CardHeader>
                <CardContent>
                  <p className="line-clamp-3 whitespace-pre-wrap text-sm text-muted-foreground">{response.body}</p>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <CannedResponseDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        response={editing}
        canCreateShared={isTenantAdmin(user?.role)}
        placeholders={placeholders}
        onSaved={handleSaved}
      />
      {confirmDialog}
    </div>
  );
};

export default CannedResponsesSettings;
