import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router';
import { useTickets } from '@/contexts/TicketContext';
import { useAuth } from '@/contexts/AuthContext';
import { useEffectiveTenant } from '@/hooks/useTenant';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import RichTextEditor from '@/components/ui/RichTextEditor';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertCircle,
  ArrowLeft,
  Clock,
  Edit,
  MoreHorizontal,
  FileText,
  Target,
  Trash2,
  Copy,
  Loader2,
  Settings,
  Info,
  Zap,
  CheckCircle,
  Archive,
  Hourglass,
  XCircle,
  Mail,
  Network,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { apiClient } from '@/lib/api-client';
import { formatDate } from '@/lib/datetime';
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Ticket } from '@/types';
import { customFieldsService, CustomField } from '@/services/CustomFieldsService';
import { TicketCustomFieldValue } from '@/components/customFields/TicketCustomFieldValue';
import { decodeSanitized, isEmptyFieldValue, type FieldValueDisplay } from '@/lib/customFieldValues';
import TicketAttachments from '@/components/ui/TicketAttachments';
import { TicketComments } from '@/components/tickets/TicketComments';
import { TicketTimeline } from '@/components/tickets/TicketTimeline';
import { RelatedTickets } from '@/components/tickets/RelatedTickets';
import { CmdbTicketIntegration } from '@/components/cmdb/CmdbTicketIntegration';
import { TicketIntegrationLinks, TicketIntegrationsMenu } from '@/components/tickets/TicketIntegrations';
import { CsatPanel } from '@/components/tickets/CsatPanel';
import { AiTicketPanel } from '@/components/ai/AiTicketPanel';
import { can, isCustomer } from '@/lib/permissions';
import {
  TICKET_STATUS_OPTIONS,
  TICKET_STATUS_STYLES,
  isTicketStatus,
  ticketPriorityLabel,
  ticketStatusLabel,
} from '@/lib/ticket-meta';

const STATUS_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  open: Target,
  in_progress: Clock,
  waiting: Hourglass,
  resolved: CheckCircle,
  closed: Archive,
  cancelled: XCircle,
};

// Tinted backgrounds work in light and dark themes; the text colour comes from the palette step that stays readable.
const PRIORITY_STYLES: Record<string, { className: string; icon: React.ComponentType<{ className?: string }> }> = {
  low: { className: 'bg-green-500/15 text-green-700 dark:text-green-300 border-green-500/30', icon: Clock },
  medium: { className: 'bg-yellow-500/15 text-yellow-800 dark:text-yellow-300 border-yellow-500/30', icon: Target },
  high: { className: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30', icon: Zap },
  critical: { className: 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30', icon: AlertCircle },
};

const EnterpriseViewTicket = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { tenantName } = useEffectiveTenant();
  const { getTicketById, updateTicket, deleteTicket, users } = useTickets();
  const { toast } = useToast();

  const customer = isCustomer(user);
  const mayEdit = can(user, 'ticket.edit');
  const mayDelete = can(user, 'ticket.delete');
  const mayChangeStatus = can(user, 'ticket.changeStatus');

  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, any>>({});
  const [customFieldDisplay, setCustomFieldDisplay] = useState<Record<string, FieldValueDisplay>>({});
  const [showEmptyFields, setShowEmptyFields] = useState(false);
  const [isLoadingFields, setIsLoadingFields] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [updatingAssignee, setUpdatingAssignee] = useState(false);
  // bumped whenever something happens that belongs in the history
  const [historyKey, setHistoryKey] = useState(0);
  const [attachmentsKey, setAttachmentsKey] = useState(0);
  const bumpHistory = () => setHistoryKey((n) => n + 1);

  useEffect(() => {
    if (id) {
      loadTicketData();
    }
  }, [id]);

  const loadTicketData = async () => {
    if (!id) return;

    setLoadError(null);
    try {
      const ticketData = await getTicketById(id);
      if (ticketData) {
        setTicket(ticketData);

        // Load custom fields if category exists
        if (ticketData.category) {
          await loadCustomFields(ticketData.category, id);
        }
      } else {
        setLoadError('This ticket doesn\'t exist or you don\'t have access to it.');
      }
    } catch (error) {
      console.error('Error loading ticket:', error);
      setLoadError('We couldn\'t load this ticket. Check your connection and try again.');
    }
  };

  const loadCustomFields = async (category: string, ticketId: string) => {
    setIsLoadingFields(true);
    try {
      // Load field definitions
      const fields = await customFieldsService.getCustomFieldsByCategory(category);
      setCustomFields(fields);

      // Load field values for this ticket
      try {
        const loaded = await customFieldsService.getCustomFieldValueDetails(ticketId);
        setCustomFieldValues(loaded.values);
        setCustomFieldDisplay(loaded.display);
      } catch (error) {
        console.error('Error loading custom field values:', error);
        toast({
          title: 'Custom field values not loaded',
          description: 'The saved custom field values for this ticket could not be loaded.',
          variant: 'destructive',
        });
      }
    } catch (error) {
      console.error('Error loading custom fields:', error);
      toast({
        title: 'Custom fields not loaded',
        description: 'Could not load the custom fields for this ticket.',
        variant: 'destructive',
      });
    } finally {
      setIsLoadingFields(false);
    }
  };

  // Fields with an answer are shown. Fields nobody filled in are noise: customers never see them, staff can open them
  // behind a small toggle (so they still know what is missing). A yes/no field always reads Yes or No, so it stays.
  const isFilled = (f: CustomField) => f.field_type === 'boolean' || !isEmptyFieldValue(customFieldValues[f.id]);
  const filledCustomFields = customFields.filter(isFilled);
  const emptyCustomFields = customer ? [] : customFields.filter((f) => !isFilled(f));
  const shownCustomFields = showEmptyFields ? customFields : filledCustomFields;

  const renderCustomField = (field: CustomField) => (
    <div key={field.id} className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-words text-sm font-medium text-muted-foreground">{decodeSanitized(field.name)}</span>
        {field.staff_only && <Badge variant="secondary" className="text-xs">Staff only</Badge>}
      </div>
      <div className="text-sm text-foreground">
        <TicketCustomFieldValue field={field} value={customFieldValues[field.id]} display={customFieldDisplay[field.id]} />
      </div>
      {field.description && <p className="break-words text-xs text-muted-foreground">{decodeSanitized(field.description)}</p>}
    </div>
  );

  if (loadError) {
    return (
      <div className="mx-auto max-w-md py-16 text-center">
        <h1 className="text-xl font-semibold">Ticket unavailable</h1>
        <p className="mt-2 text-muted-foreground">{loadError}</p>
        <div className="mt-6 flex justify-center gap-2">
          <Button variant="outline" className="h-11" onClick={() => navigate('/tickets')}>Back to tickets</Button>
          <Button className="h-11" onClick={loadTicketData}>Try again</Button>
        </div>
      </div>
    );
  }

  if (!ticket) {
    return (
      <div role="status" className="flex min-h-[40vh] items-center justify-center">
        <div className="text-center">
          <Loader2 className="mx-auto mb-3 h-8 w-8 animate-spin text-muted-foreground" aria-hidden="true" />
          <p className="text-muted-foreground">Loading ticket…</p>
        </div>
      </div>
    );
  }

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast({ title: 'Link copied' });
    } catch {
      toast({ title: "Couldn't copy the link", description: 'Copy it from the address bar instead.', variant: 'destructive' });
    }
  };

  const handleStatusChange = async (status: string) => {
    if (status === ticket.status) return;
    setUpdatingStatus(true);
    try {
      await updateTicket(ticket.id, { status: status as Ticket['status'] });
      setTicket({ ...ticket, status: status as Ticket['status'], updatedAt: new Date().toISOString() } as Ticket);
      toast({ title: 'Status updated' });
      bumpHistory();
    } catch (error) {
      toast({ title: "Couldn't update the status", description: 'Something went wrong. Try again.', variant: 'destructive' });
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleAssign = async (value: string) => {
    const assigneeId = value === 'unassigned' ? null : value;
    const person = users.find((u: any) => u.id === assigneeId);
    setUpdatingAssignee(true);
    try {
      await updateTicket(ticket.id, { assignedTo: assigneeId as any });
      setTicket({ ...ticket, assigned_to: assigneeId, assignee_name: person?.name ?? null, updatedAt: new Date().toISOString() } as any);
      toast({ title: assigneeId ? `Assigned to ${person?.name ?? 'the selected person'}` : 'Ticket unassigned' });
      bumpHistory();
    } catch {
      toast({ title: "Couldn't change the assignee", description: 'Something went wrong. Try again.', variant: 'destructive' });
    } finally {
      setUpdatingAssignee(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await deleteTicket(ticket.id);
      toast({ title: 'Ticket deleted' });
      navigate('/tickets');
    } catch (error) {
      toast({ title: "Couldn't delete the ticket", description: 'Something went wrong. Try again.', variant: 'destructive' });
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const statusKey = isTicketStatus(ticket.status) ? ticket.status : null;
  const StatusIcon = STATUS_ICONS[ticket.status] || Target;
  const priorityStyle = PRIORITY_STYLES[ticket.priority] || { className: 'bg-muted text-muted-foreground border-border', icon: Target };
  const PriorityIcon = priorityStyle.icon;
  const reporter = ticket.created_by_name || ticket.createdBy || 'Unknown';
  // Tickets created from e-mail by people without an account carry the real requester
  const viaEmail = ticket.source === 'email' || Boolean(ticket.requester_email);
  const requesterName = ticket.requester_name || ticket.requester_email || reporter;
  const hasActions = mayEdit || mayDelete;

  return (
    <div className="min-h-[60vh]">
      <div className="page-wide">
        {/* Page title */}
        <div className="mb-6">
          <Button variant="ghost" className="-ml-3 mb-2 h-11 text-muted-foreground" onClick={() => navigate('/tickets')}>
            <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />
            {customer ? 'My tickets' : 'Tickets'}
          </Button>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center space-x-3">
              <div className="rounded-lg bg-primary/10 p-2">
                <FileText className="h-6 w-6 text-primary" aria-hidden="true" />
              </div>
              <div>
                <h1 className="text-3xl font-semibold tracking-tight text-foreground">{ticket.title}</h1>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 text-muted-foreground">
                  <span>{tenantName ? `${tenantName} · ` : ''}Ticket {/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(ticket.id)) ? String(ticket.id).slice(-8) : String(ticket.id)}</span>
                  {viaEmail && (
                    <span className="inline-flex items-center gap-1 text-sm">
                      <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                      via email{ticket.requester_email ? ` from ${ticket.requester_name || ticket.requester_email}` : ''}
                    </span>
                  )}
                </p>
              </div>
            </div>
            <div className="flex items-center space-x-3">
              {!customer && <TicketIntegrationsMenu ticketId={ticket.id} ticket={ticket as unknown as Record<string, unknown>} />}
              {mayEdit && (
                <Button className="h-11" onClick={() => navigate(`/tickets/${ticket.id}/edit`)}>
                  <Edit className="h-4 w-4 mr-2" aria-hidden="true" />
                  Edit
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" className="h-11 w-11" aria-label="More actions">
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={handleCopyLink}>
                    <Copy className="h-4 w-4 mr-2" />
                    Copy link
                  </DropdownMenuItem>
                  {hasActions && mayDelete && (
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setConfirmDelete(true)}>
                      <Trash2 className="h-4 w-4 mr-2" />
                      Delete
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Main column */}
          <div className="lg:col-span-2 space-y-6">
            <Card className="border-border">
              <CardHeader className="bg-muted/50 border-b border-border">
                <div className="flex items-center space-x-2">
                  <FileText className="h-5 w-5 text-muted-foreground" />
                  <CardTitle className="text-lg text-foreground">Description</CardTitle>
                </div>
              </CardHeader>
              <CardContent className="p-6 space-y-6">
                <RichTextEditor
                  content={ticket.description || ''}
                  onChange={() => {}} // No-op since this is readonly
                  readonly={true}
                  className="border-none shadow-none"
                />
              </CardContent>
            </Card>

            {(filledCustomFields.length > 0 || emptyCustomFields.length > 0) && (
              <Card className="border-border">
                <CardHeader className="bg-muted/50 border-b border-border">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-2">
                      <Settings className="h-5 w-5 text-muted-foreground" />
                      <CardTitle className="text-lg text-foreground">Additional information</CardTitle>
                      {isLoadingFields && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                    </div>
                    <Badge variant="outline">{ticket.category}</Badge>
                  </div>
                </CardHeader>
                <CardContent className="p-6">
                  {isLoadingFields ? (
                    <div className="flex items-center justify-center py-8">
                      <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                    </div>
                  ) : (
                    <>
                      {shownCustomFields.length > 0 && (
                        <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
                          {shownCustomFields.map(renderCustomField)}
                        </div>
                      )}
                      {emptyCustomFields.length > 0 && (
                        <Button
                          type="button"
                          variant="ghost"
                          className={`min-h-11 px-2 text-muted-foreground${shownCustomFields.length > 0 ? ' mt-3' : ''}`}
                          aria-expanded={showEmptyFields}
                          onClick={() => setShowEmptyFields((open) => !open)}
                        >
                          {showEmptyFields ? 'Hide empty fields' : `Show ${emptyCustomFields.length} empty ${emptyCustomFields.length === 1 ? 'field' : 'fields'}`}
                        </Button>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            )}

            <TicketComments
              ticketId={ticket.id}
              user={user}
              onChanged={() => { bumpHistory(); setAttachmentsKey((n) => n + 1); }}
            />

            <TicketTimeline ticket={ticket} refreshKey={historyKey} />
          </div>

          {/* Sidebar */}
          <div className="space-y-6">
            <Card className="border-border">
              <CardHeader className="bg-muted/50 border-b border-border">
                <CardTitle className="text-lg text-foreground">Status & priority</CardTitle>
              </CardHeader>
              <CardContent className="p-6 space-y-4">
                <div className="space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="text-sm font-medium text-muted-foreground">Status</span>
                    <Badge className={cn('border', statusKey ? TICKET_STATUS_STYLES[statusKey] : 'bg-muted text-muted-foreground')}>
                      <StatusIcon className="h-3 w-3 mr-1" aria-hidden="true" />
                      {ticketStatusLabel(ticket.status)}
                    </Badge>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-sm font-medium text-muted-foreground">Priority</span>
                    <Badge className={cn('border', priorityStyle.className)}>
                      <PriorityIcon className="h-3 w-3 mr-1" aria-hidden="true" />
                      {ticketPriorityLabel(ticket.priority)}
                    </Badge>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-sm font-medium text-muted-foreground">Category</span>
                    <Badge variant="outline">{ticket.category || 'Uncategorized'}</Badge>
                  </div>
                </div>
              </CardContent>
            </Card>

            {!customer && <AiTicketPanel ticket={ticket} />}

            <Card className="border-border">
              <CardHeader className="bg-muted/50 border-b border-border">
                <CardTitle className="text-lg text-foreground">Details</CardTitle>
              </CardHeader>
              <CardContent className="p-6 space-y-3">
                <div className="flex justify-between items-center gap-2">
                  <span className="text-sm text-muted-foreground">Created</span>
                  <span className="text-sm font-medium text-foreground">{formatDate(ticket.createdAt)}</span>
                </div>
                <div className="flex justify-between items-center gap-2">
                  <span className="text-sm text-muted-foreground">Last updated</span>
                  <span className="text-sm font-medium text-foreground">{formatDate(ticket.updatedAt)}</span>
                </div>
                {!customer && (
                  <div className="pt-2">
                    <Button asChild variant="outline" className="min-h-[44px] w-full justify-start">
                      <Link to={`/impact-analysis?q=${encodeURIComponent(ticket.category || '')}`}>
                        <Network className="mr-2 h-4 w-4" aria-hidden="true" />
                        Check service impact
                      </Link>
                    </Button>
                  </div>
                )}
                <div className="flex justify-between items-start gap-2">
                  <span className="text-sm text-muted-foreground">{customer ? 'Requested by' : 'Requester'}</span>
                  <span className="min-w-0 text-right text-sm font-medium text-foreground">
                    <span className="block truncate">{requesterName}</span>
                    {viaEmail && (
                      <span className="block truncate text-xs font-normal text-muted-foreground">
                        <Mail className="mr-1 inline h-3 w-3 align-[-1px]" aria-hidden="true" />
                        {ticket.requester_email ? `${ticket.requester_email} · ` : ''}via email
                      </span>
                    )}
                  </span>
                </div>
                {!customer && (
                  <div className="flex justify-between items-center gap-2">
                    <span className="text-sm text-muted-foreground">Assignee</span>
                    <span className="truncate text-sm font-medium text-foreground">{ticket.assignee_name || 'Unassigned'}</span>
                  </div>
                )}
              </CardContent>
            </Card>

            <TicketAttachments
              key={attachmentsKey}
              ticketId={ticket.id}
              canAdd
              canEdit
              onRefresh={bumpHistory}
            />

            {mayChangeStatus && (
              <Card className="border-border">
                <CardHeader className="bg-muted/50 border-b border-border">
                  <CardTitle className="text-lg text-foreground">Update</CardTitle>
                </CardHeader>
                <CardContent className="p-6 space-y-3">
                  <div className="space-y-2">
                    <Label htmlFor="ticket-status">Change status</Label>
                    <Select value={ticket.status} onValueChange={handleStatusChange} disabled={updatingStatus}>
                      <SelectTrigger id="ticket-status" className="h-11">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TICKET_STATUS_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">{statusKey ? TICKET_STATUS_OPTIONS.find((o) => o.value === statusKey)?.hint : ''}</p>
                  </div>
                  {mayEdit && (
                    <div className="space-y-2">
                      <Label htmlFor="ticket-assignee">Assignee</Label>
                      <Select value={(ticket as any).assigned_to || (ticket as any).assignee_id || 'unassigned'} onValueChange={handleAssign} disabled={updatingAssignee}>
                        <SelectTrigger id="ticket-assignee" className="h-11">
                          <SelectValue placeholder="Unassigned" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="unassigned">Unassigned</SelectItem>
                          {users.map((u: any) => (
                            <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            {!customer && <RelatedTickets ticketId={ticket.id} ticketTitle={ticket.title} onMerged={loadTicketData} />}
            {!customer && <CmdbTicketIntegration ticketId={ticket.id} canEdit />}
            {!customer && <TicketIntegrationLinks ticketId={ticket.id} />}
            <CsatPanel ticketId={ticket.id} ticketStatus={ticket.status} />
          </div>
        </div>
      </div>

      <AlertDialog open={confirmDelete} onOpenChange={(open) => { if (!deleting) setConfirmDelete(open); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this ticket?</AlertDialogTitle>
            <AlertDialogDescription>
              The ticket and its comments will be permanently deleted. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deleting}
              onClick={(e) => { e.preventDefault(); handleDelete(); }}
            >
              {deleting ? 'Deleting…' : 'Delete ticket'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default EnterpriseViewTicket;
