import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ticketEditSchema, type TicketEditInput, type TicketEditData } from '@/lib/ticket-form-schemas';
import { useTickets } from '@/contexts/TicketContext';
import { useAuth } from '@/contexts/AuthContext';
import { useEffectiveTenant } from '@/hooks/useTenant';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Separator } from '@/components/ui/separator';
import RichTextEditor from '@/components/ui/RichTextEditor';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import {
  AlertCircle,
  ArrowLeft,
  Calendar as CalendarIcon,
  Save,
  Edit,
  User,
  FileText,
  Target,
  Clock,
  CheckCircle,
  Archive,
  Hourglass,
  XCircle,
  Building2,
  Loader2,
  Settings,
  Info,
  Plus,
  X,
  Zap
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { TICKET_STATUS_LABELS } from '@/lib/ticket-meta';
import { useToast } from '@/hooks/use-toast';
import { format } from 'date-fns';
import { Ticket } from '@/types';
import { customFieldsService, CustomFieldsError, CustomField } from '@/services/CustomFieldsService';
import { TicketCustomFieldInput } from '@/components/customFields/TicketCustomFieldInput';
import { fromApiValue, initialFieldValues, isEmptyFieldValue, toApiValue, validateTicketFieldValue } from '@/lib/customFieldValues';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import TicketAttachments from '@/components/ui/TicketAttachments';

type TicketFormInput = TicketEditInput;
type TicketFormData = TicketEditData;

const EnterpriseEditTicket = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { tenantId, tenantName } = useEffectiveTenant();
  const { getTicketById, updateTicket, getUsers } = useTickets();
  const { toast } = useToast();

  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, any>>({});
  const [customFieldErrors, setCustomFieldErrors] = useState<Record<string, string>>({});
  // the values as loaded: only fields that differ are sent, so an untouched old value that no longer passes a stricter rule cannot block a save
  const [savedFieldValues, setSavedFieldValues] = useState<Record<string, any>>({});
  const [isLoadingFields, setIsLoadingFields] = useState(false);
  const [leaveTarget, setLeaveTarget] = useState<string | null>(null);
  const [leavingAllowed, setLeavingAllowed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  
  // Ref to refresh attachments list after upload
  const attachmentsRef = useRef<{ refresh: () => void }>(null);

  const users = getUsers();
  // The same list as the new-ticket form: the categories configured for this organization (/tenant/categories)
  const [tenantCategories, setTenantCategories] = useState<string[]>([]);

  const form = useForm<TicketFormInput, unknown, TicketFormData>({
    resolver: zodResolver(ticketEditSchema),
    defaultValues: {
      title: '',
      description: '',
      category: '',
      priority: 'medium',
      status: 'open',
      assignedTo: 'unassigned',
      tags: [],
    },
  });

  // Status and priority configurations
  const statusConfig = {
    open: { label: TICKET_STATUS_LABELS.open, color: 'bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-950/50 dark:text-blue-200 dark:border-blue-900', icon: Target },
    'in_progress': { label: TICKET_STATUS_LABELS.in_progress, color: 'bg-yellow-100 text-yellow-800 border-yellow-200 dark:bg-yellow-950/50 dark:text-yellow-200 dark:border-yellow-900', icon: Clock },
    waiting: { label: TICKET_STATUS_LABELS.waiting, color: 'bg-purple-100 text-purple-800 border-purple-200 dark:bg-purple-950/50 dark:text-purple-200 dark:border-purple-900', icon: Hourglass },
    resolved: { label: TICKET_STATUS_LABELS.resolved, color: 'bg-green-100 text-green-800 border-green-200 dark:bg-green-950/50 dark:text-green-200 dark:border-green-900', icon: CheckCircle },
    closed: { label: TICKET_STATUS_LABELS.closed, color: 'bg-gray-100 text-gray-800 border-gray-200 dark:bg-gray-950/50 dark:text-gray-200 dark:border-gray-900', icon: Archive },
    cancelled: { label: TICKET_STATUS_LABELS.cancelled, color: 'bg-gray-100 text-gray-800 border-gray-200 dark:bg-gray-950/50 dark:text-gray-200 dark:border-gray-900', icon: XCircle }
  };

  const priorityConfig = {
    low: { label: 'Low', color: 'bg-green-100 text-green-800 border-green-200 dark:bg-green-950/50 dark:text-green-200 dark:border-green-900', icon: Clock },
    medium: { label: 'Medium', color: 'bg-yellow-100 text-yellow-800 border-yellow-200 dark:bg-yellow-950/50 dark:text-yellow-200 dark:border-yellow-900', icon: Target },
    high: { label: 'High', color: 'bg-orange-100 text-orange-800 border-orange-200 dark:bg-orange-950/50 dark:text-orange-200 dark:border-orange-900', icon: Zap },
    critical: { label: 'Critical', color: 'bg-red-100 text-red-800 border-red-200 dark:bg-red-950/50 dark:text-red-200 dark:border-red-900', icon: AlertCircle }
  };

  useEffect(() => {
    if (id) {
      loadTicketData();
    }
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    customFieldsService.getTenantCategories()
      .then((list) => { if (!cancelled) setTenantCategories(list); })
      .catch(() => {
        if (!cancelled) {
          toast({ title: 'Error', description: 'Failed to load ticket categories', variant: 'destructive' });
        }
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A ticket can carry a category that was removed later: keep it selectable so saving does not silently change it.
  const availableCategories = ticket?.category && !tenantCategories.includes(ticket.category)
    ? [ticket.category, ...tenantCategories]
    : tenantCategories;

  const loadTicketData = async () => {
    if (!id) return;

    try {
      const ticketData = await getTicketById(id);
      if (ticketData) {
        setTicket(ticketData);
        
        // Set form values
        form.reset({
          title: ticketData.title,
          description: ticketData.description,
          category: ticketData.category || '',
          priority: ticketData.priority as any,
          status: ticketData.status as any,
          assignedTo: ticketData.assignedTo || 'unassigned',
          dueDate: ticketData.dueDate ? new Date(ticketData.dueDate) : undefined,
          tags: [], // Initialize with empty array since tags might not exist
        });

        // Load custom fields if category exists
        if (ticketData.category) {
          await loadCustomFields(ticketData.category, id);
        }
      } else {
        toast({
          title: 'Error',
          description: 'Ticket not found',
          variant: 'destructive',
        });
        navigate('/tickets');
      }
    } catch (error) {
      console.error('Error loading ticket:', error);
      toast({
        title: 'Error',
        description: 'Failed to load ticket data',
        variant: 'destructive',
      });
    }
  };

  const loadCustomFields = async (category: string, ticketId: string) => {
    setIsLoadingFields(true);
    setCustomFieldErrors({});
    try {
      // Load field definitions
      const fields = await customFieldsService.getCustomFieldsByCategory(category);
      setCustomFields(fields);

      // Load field values for this ticket
      try {
        const stored = await customFieldsService.getCustomFieldValues(ticketId);
        const values: Record<string, any> = {};
        for (const f of fields) values[f.id] = f.id in stored ? fromApiValue(f, stored[f.id]) : initialFieldValues([f])[f.id];
        setCustomFieldValues(values);
        // a default that fills an empty field counts as a change the person can save
        setSavedFieldValues(Object.fromEntries(fields.map((f) => [f.id, f.id in stored ? values[f.id] : fromApiValue(f, null)])));
      } catch (error) {
        console.error('Error loading custom field values:', error);
        toast({
          title: 'Custom field values not loaded',
          description: 'The saved custom field values for this ticket could not be loaded, so the fields below may look empty. Reload the page before saving.',
          variant: 'destructive',
        });
      }
    } catch (error) {
      console.error('Error loading custom fields:', error);
      toast({
        title: 'Custom fields not loaded',
        description: 'Could not load the custom fields for this category.',
        variant: 'destructive',
      });
    } finally {
      setIsLoadingFields(false);
    }
  };

  const handleCategoryChange = async (category: string) => {
    if (category) {
      await loadCustomFields(category, id!);
    } else {
      setCustomFields([]);
      setCustomFieldValues({});
      setSavedFieldValues({});
    }
  };

  const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');
  const changedFields = customFields.filter((f) => !sameValue(customFieldValues[f.id], savedFieldValues[f.id]));
  const customFieldsDirty = changedFields.length > 0;
  const formDirty = form.formState.isDirty || customFieldsDirty;

  // Unsaved changes protection: links, the browser's back button and closing the tab, plus our own Cancel and back buttons.
  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({ when: formDirty && !leavingAllowed });
  const leave = (path: string) => (formDirty && !leavingAllowed ? setLeaveTarget(path) : navigate(path));

  const focusFirstInvalidField = (errors: Record<string, string>) => {
    const first = customFields.find((f) => errors[f.id]);
    if (first) document.querySelector<HTMLElement>(`[data-field-id="${first.id}"]`)?.focus();
  };

  const onSubmit = async (data: TicketFormData) => {
    if (!ticket || !id) return;

    // Check the custom fields first, so nothing is saved while a field still needs attention.
    const errors: Record<string, string> = {};
    for (const f of customFields) {
      const changed = changedFields.includes(f);
      if (changed || (f.is_required && isEmptyFieldValue(customFieldValues[f.id]))) {
        const message = validateTicketFieldValue(f, customFieldValues[f.id]);
        if (message) errors[f.id] = message;
      }
    }
    setCustomFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      toast({ title: 'Some fields need attention', description: 'Fix the highlighted fields under More details.', variant: 'destructive' });
      focusFirstInvalidField(errors);
      return;
    }

    setIsSubmitting(true);
    try {
      // Update ticket
      await updateTicket(id, {
        ...data,
        assignedTo: data.assignedTo === 'unassigned' ? null : data.assignedTo,
        dueDate: data.dueDate?.toISOString(),
        updatedAt: new Date().toISOString(),
      });

      // Save the custom field values that changed
      if (changedFields.length > 0) {
        try {
          await customFieldsService.saveCustomFieldValues(
            id,
            Object.fromEntries(changedFields.map((f) => [f.id, toApiValue(f, customFieldValues[f.id])]))
          );
        } catch (error) {
          console.error('Error saving custom field values:', error);
          if (error instanceof CustomFieldsError) {
            setCustomFieldErrors(error.fieldErrors);
            focusFirstInvalidField(error.fieldErrors);
          }
          toast({
            title: 'Ticket saved, custom fields not saved',
            description: error instanceof Error ? error.message : 'The custom field values could not be saved. Please try again.',
            variant: 'destructive',
          });
          return;
        }
      }

      toast({ title: 'Ticket updated' });

      setLeavingAllowed(true);
      navigate(`/tickets/${id}`);
    } catch (error) {
      console.error('Error updating ticket:', error);
      toast({
        title: "Couldn't update the ticket",
        description: 'Something went wrong. Try again.',
        variant: 'destructive',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderCustomField = (field: CustomField) => (
    <TicketCustomFieldInput
      key={field.id}
      field={field}
      idPrefix="edit-cf"
      value={customFieldValues[field.id]}
      error={customFieldErrors[field.id]}
      disabled={isSubmitting}
      onChange={(value) => {
        setCustomFieldValues((prev) => ({ ...prev, [field.id]: value }));
        setCustomFieldErrors((prev) => {
          const { [field.id]: _removed, ...rest } = prev;
          return rest;
        });
      }}
    />
  );

  if (!ticket) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="h-8 w-8 animate-spin text-blue-500 mx-auto mb-3" />
          <p className="text-muted-foreground">Loading ticket…</p>
        </div>
      </div>
    );
  }

  // the ticket number (TICK-1234); a raw UUID is not something a person should read
  const ticketRef = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(ticket.id) ? 'Change the details below' : `${ticket.id} · change the details below`;

  return (
    <div className="min-h-[60vh]">
      {/* Main Content */}
      <div className="page-wide">
        {/* Page Title */}
        <div className="mb-6">
          <Button type="button" variant="ghost" className="-ml-3 mb-2 h-11 text-muted-foreground" onClick={() => leave(`/tickets/${id}`)}>
            <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />
            Ticket
          </Button>
          <div className="flex items-center space-x-3">
            <div className="p-2 bg-muted/40 rounded-lg">
              <Edit className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-3xl font-semibold tracking-tight text-foreground">
                Edit ticket
              </h1>
              <p className="mt-1 text-muted-foreground">{ticketRef}</p>
            </div>
          </div>
        </div>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
            <div className="grid gap-6 xl:grid-cols-[minmax(0,56rem)_24rem] xl:items-start">
            <div className="space-y-6">
            
            {/* Ticket details */}
            <Card className="border-border">
              <CardHeader className="bg-muted/40 border-b border-border">
                <div className="flex items-center space-x-2">
                  <FileText className="h-5 w-5 text-muted-foreground" />
                  <CardTitle className="text-lg text-foreground">Ticket details</CardTitle>
                </div>
                <CardDescription>Update the core details of your ticket</CardDescription>
              </CardHeader>
              <CardContent className="p-6 space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="md:col-span-2">
                    <FormField
                      control={form.control}
                      name="title"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-sm font-semibold text-muted-foreground">
                            Title <span className="text-red-500">*</span>
                          </FormLabel>
                          <FormControl>
                            <Input 
                              {...field} 
                              placeholder="Enter a clear, descriptive title"
                              className="border-border focus:border-blue-400 focus:ring-blue-400"
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  <FormField
                    control={form.control}
                    name="category"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-sm font-semibold text-muted-foreground">
                          Category <span className="text-red-500">*</span>
                        </FormLabel>
                        <Select 
                          value={field.value} 
                          onValueChange={(value) => {
                            field.onChange(value);
                            handleCategoryChange(value);
                          }}
                        >
                          <FormControl>
                            <SelectTrigger className="border-border">
                              <SelectValue placeholder="Select category" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {availableCategories.map((category) => (
                              <SelectItem key={category} value={category}>
                                {category}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {tenantCategories.length > 0 && field.value && !tenantCategories.includes(field.value) && (
                          <p className="text-sm text-muted-foreground" data-testid="category-not-in-list">
                            &ldquo;{field.value}&rdquo; is no longer in your category list. It stays as it is until you choose another category.
                          </p>
                        )}
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="priority"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-sm font-semibold text-muted-foreground">
                          Priority <span className="text-red-500">*</span>
                        </FormLabel>
                        <Select value={field.value} onValueChange={field.onChange}>
                          <FormControl>
                            <SelectTrigger className="border-border">
                              <SelectValue placeholder="Select priority" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {Object.entries(priorityConfig).map(([key, config]) => {
                              const Icon = config.icon;
                              return (
                                <SelectItem key={key} value={key}>
                                  <div className="flex items-center space-x-2">
                                    <Icon className="h-3 w-3" />
                                    <span>{config.label}</span>
                                  </div>
                                </SelectItem>
                              );
                            })}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <FormField
                    control={form.control}
                    name="status"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-sm font-semibold text-muted-foreground">
                          Status <span className="text-red-500">*</span>
                        </FormLabel>
                        <Select value={field.value} onValueChange={field.onChange}>
                          <FormControl>
                            <SelectTrigger className="border-border">
                              <SelectValue placeholder="Select status" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {Object.entries(statusConfig).map(([key, config]) => {
                              const Icon = config.icon;
                              return (
                                <SelectItem key={key} value={key}>
                                  <div className="flex items-center space-x-2">
                                    <Icon className="h-3 w-3" />
                                    <span>{config.label}</span>
                                  </div>
                                </SelectItem>
                              );
                            })}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="assignedTo"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-sm font-semibold text-muted-foreground">
                          Assigned To
                        </FormLabel>
                        <Select value={field.value} onValueChange={field.onChange}>
                          <FormControl>
                            <SelectTrigger className="border-border">
                              <SelectValue placeholder="Select assignee" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="unassigned">Unassigned</SelectItem>
                            {users.map((user) => (
                              <SelectItem key={user.id} value={user.id}>
                                {user.name} ({user.email})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <FormField
                  control={form.control}
                  name="description"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm font-semibold text-muted-foreground">
                        Description <span className="text-red-500">*</span>
                      </FormLabel>
                      <FormControl>
                        <RichTextEditor 
                          content={field.value || ''} 
                          onChange={field.onChange}
                          placeholder="Provide a detailed description of the issue or request..."
                          minHeight="150px"
                          className="border-border focus:border-blue-400 focus:ring-blue-400"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </CardContent>
            </Card>

            {/* Custom Fields */}
            {customFields.length > 0 && (
              <Card className="border-border">
                <CardHeader className="bg-muted/40 border-b border-border">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-2">
                      <Settings className="h-5 w-5 text-muted-foreground" />
                      <CardTitle className="text-lg text-foreground">More details</CardTitle>
                      {isLoadingFields && <Loader2 className="h-4 w-4 animate-spin text-blue-500" />}
                    </div>
                    <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900">
                      {form.watch('category')}
                    </Badge>
                  </div>
                  <CardDescription>Extra details for this category. Fields marked Required must be filled in.</CardDescription>
                </CardHeader>
                <CardContent className="p-6">
                  {isLoadingFields ? (
                    <div className="flex items-center justify-center py-8">
                      <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                      {customFields.map(renderCustomField)}
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            </div>

            {/* Attachments: the list and "Add files" live in one card */}
            <div className="xl:sticky xl:top-20">
            <TicketAttachments 
              ref={attachmentsRef}
              ticketId={ticket?.id || ''} 
              canEdit={true}
              canAdd
            />
            </div>
            </div>

            {/* Action Buttons */}
            <div className="sticky bottom-0 z-10 -mx-1 flex items-center justify-between gap-3 border-t border-border bg-background/95 px-1 py-4 backdrop-blur supports-[backdrop-filter]:bg-background/80">
              <Button
                type="button"
                variant="outline"
                onClick={() => leave(`/tickets/${id}`)}
                className="h-11 border-border text-muted-foreground hover:bg-muted/50"
              >
                <ArrowLeft className="h-4 w-4 mr-2" />
                Cancel
              </Button>
              
              <Button
                type="submit"
                disabled={isSubmitting}
                className="h-11 px-8"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Saving…
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4 mr-2" />
                    Save changes
                  </>
                )}
              </Button>
            </div>
          </form>
        </Form>
      </div>
      <UnsavedChangesDialog
        open={showPrompt || leaveTarget !== null}
        onConfirm={() => {
          if (leaveTarget) {
            const target = leaveTarget;
            setLeaveTarget(null);
            setLeavingAllowed(true);
            navigate(target);
          } else {
            confirmNavigation();
          }
        }}
        onCancel={() => {
          setLeaveTarget(null);
          cancelNavigation();
        }}
      />
    </div>
  );
};

export default EnterpriseEditTicket;
