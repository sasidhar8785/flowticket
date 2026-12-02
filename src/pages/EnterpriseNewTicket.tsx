import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { baseTicketSchema, type BaseTicketForm } from '@/lib/ticket-form-schemas';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useToast } from '@/hooks/use-toast';
import { 
  Building2, 
  Loader2, 
  Plus, 
  Save, 
  ArrowLeft,
  FileText,
  Settings,
  User,
  Calendar,
  AlertCircle,
  CheckCircle2,
  Info,
  Zap,
  Clock,
  Target,
  Upload
} from 'lucide-react';
import { useEffectiveTenant } from '@/hooks/useTenant';
import { useAuth } from '@/contexts/AuthContext';
import { apiClient } from '@/lib/api-client';
import { useTickets } from '@/contexts/TicketContext';
import { customFieldsService, CustomFieldsError, CustomField } from '@/services/CustomFieldsService';
import { TicketCustomFieldInput } from '@/components/customFields/TicketCustomFieldInput';
import { initialFieldValues, toApiValue, validateTicketFieldValues } from '@/lib/customFieldValues';
import { PendingAttachments } from '@/components/tickets/PendingAttachments';
import { uploadTicketFiles } from '@/lib/attachments';


// SLA targets by priority
const SLA_TARGETS = {
  low: { response: '8 hours', resolution: '72 hours' },
  medium: { response: '4 hours', resolution: '24 hours' },
  high: { response: '2 hours', resolution: '8 hours' },
  critical: { response: '30 minutes', resolution: '4 hours' }
};

interface ExtendedTicketForm extends BaseTicketForm {
  [key: string]: any; // For custom fields
}

const EnterpriseNewTicket = () => {
  const { tenantId, tenantName } = useEffectiveTenant();
  const { user } = useAuth();
  const { createTicket } = useTickets();
  const { toast } = useToast();
  const navigate = useNavigate();

  // State management
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLoadingFields, setIsLoadingFields] = useState(false);
  const [categories, setCategories] = useState<string[]>([]);
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, any>>({});
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
  const [kbSuggestions, setKbSuggestions] = useState<any[]>([]);
  const [isSearchingKb, setIsSearchingKb] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  // values of a restored draft, applied once the fields of its category have loaded
  const draftFieldValuesRef = React.useRef<Record<string, any> | null>(null);

  // Draft key for localStorage
  const DRAFT_KEY = `ticket_draft_${tenantId}`;

  // Form setup
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
    reset,
  } = useForm<BaseTicketForm>({
    resolver: zodResolver(baseTicketSchema),
    defaultValues: {
      title: '',
      description: '',
      category: '',
      priority: 'medium',
    },
  });

  const selectedCategory = watch('category');

  // Load categories on mount
  useEffect(() => {
    loadCategories();
    loadDraft();
  }, [tenantId]);

  // Load custom fields when category changes
  useEffect(() => {
    if (selectedCategory) {
      loadCustomFields(selectedCategory);
    } else {
      setCustomFields([]);
      setCustomFieldValues({});
    }
  }, [selectedCategory]);

  // Auto-save draft on form changes (debounced)
  useEffect(() => {
    const timeoutId = setTimeout(() => {
      const formValues = watch();
      if (formValues.title || formValues.description) {
        saveDraft(formValues);
      }
    }, 1000);
    return () => clearTimeout(timeoutId);
  }, [watch('title'), watch('description'), watch('category'), watch('priority'), customFieldValues]);

  // Search KB when title changes (debounced)
  useEffect(() => {
    const title = watch('title');
    if (title && title.length > 5) {
      const timeoutId = setTimeout(() => {
        searchKnowledgeBase(title);
      }, 500);
      return () => clearTimeout(timeoutId);
    } else {
      setKbSuggestions([]);
    }
  }, [watch('title')]);

  // Draft functions
  const saveDraft = (formValues: Partial<BaseTicketForm>) => {
    try {
      const draft = {
        ...formValues,
        customFieldValues,
        savedAt: new Date().toISOString()
      };
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
      setHasDraft(true);
    } catch (error) {
      console.error('Error saving draft:', error);
    }
  };

  const loadDraft = () => {
    try {
      const draftStr = localStorage.getItem(DRAFT_KEY);
      if (draftStr) {
        const draft = JSON.parse(draftStr);
        if (draft.title) setValue('title', draft.title);
        if (draft.description) setValue('description', draft.description);
        if (draft.category) setValue('category', draft.category);
        if (draft.priority) setValue('priority', draft.priority);
        if (draft.customFieldValues && Object.keys(draft.customFieldValues).length > 0) draftFieldValuesRef.current = draft.customFieldValues;
        setHasDraft(true);
        toast({
          title: 'Draft Restored',
          description: `Last saved ${new Date(draft.savedAt).toLocaleString()}`,
        });
      }
    } catch (error) {
      console.error('Error loading draft:', error);
    }
  };

  const clearDraft = () => {
    localStorage.removeItem(DRAFT_KEY);
    setHasDraft(false);
    reset();
    setCustomFieldValues({});
    toast({
      title: 'Draft Cleared',
      description: 'Form has been reset',
    });
  };

  // KB search function
  const searchKnowledgeBase = async (query: string) => {
    setIsSearchingKb(true);
    try {
      // apiClient adds the real access token, the tenant header, token refresh and the API base URL
      const data = await apiClient.get<any>('/api/kb/articles/search', { params: { q: query, limit: 3 } });
      const list = Array.isArray(data) ? data : (data?.articles ?? data?.data ?? []);
      setKbSuggestions(Array.isArray(list) ? list : []);
    } catch (error) {
      console.error('Error searching KB:', error);
    } finally {
      setIsSearchingKb(false);
    }
  };

  const loadCategories = async () => {
    try {
      const categoryList = await customFieldsService.getTenantCategories();
      setCategories(categoryList);
    } catch (error) {
      console.error('Error loading categories:', error);
      toast({
        title: 'Error',
        description: 'Failed to load ticket categories',
        variant: 'destructive',
      });
    }
  };

  const loadCustomFields = async (category: string) => {
    setIsLoadingFields(true);
    try {
      const fields = await customFieldsService.getCustomFieldsByCategory(category);
      // The fields of another category start from their defaults; a restored draft brings its own values back once.
      const draft = draftFieldValuesRef.current;
      draftFieldValuesRef.current = null;
      const values = initialFieldValues(fields);
      if (draft) for (const f of fields) if (f.id in draft) values[f.id] = draft[f.id];
      setCustomFields(fields);
      setCustomFieldValues(values);
      setValidationErrors({});
    } catch (error) {
      console.error('Error loading custom fields:', error);
      setCustomFields([]);
      toast({
        title: 'Error',
        description: 'Failed to load custom fields',
        variant: 'destructive',
      });
    } finally {
      setIsLoadingFields(false);
    }
  };

  const handleCustomFieldChange = (fieldId: string, value: any) => {
    setCustomFieldValues(prev => ({
      ...prev,
      [fieldId]: value,
    }));

    // Clear validation error for this field
    if (validationErrors[fieldId]) {
      setValidationErrors(prev => {
        const { [fieldId]: _, ...rest } = prev;
        return rest;
      });
    }
  };

  const validateCustomFields = (): boolean => {
    const errors = validateTicketFieldValues(customFields, customFieldValues);
    setValidationErrors(errors);
    if (Object.keys(errors).length > 0) focusFirstInvalidField(errors);
    return Object.keys(errors).length === 0;
  };

  const focusFirstInvalidField = (errors: Record<string, string>) => {
    const first = customFields.find((f) => errors[f.id]);
    if (first) setTimeout(() => document.querySelector<HTMLElement>(`[data-field-id="${first.id}"]`)?.focus(), 0);
  };

  const onSubmit = async (data: BaseTicketForm) => {
    // Validate custom fields
    if (!validateCustomFields()) {
      toast({
        title: 'Some fields need attention',
        description: 'Fix the highlighted fields under More details.',
        variant: 'destructive',
      });
      return;
    }

    if (!user?.id || !tenantId) {
      toast({
        title: 'Authentication Error',
        description: 'Please log in to create a ticket',
        variant: 'destructive',
      });
      return;
    }

    setIsSubmitting(true);

    try {
      // Prepare ticket data for direct API call
      const ticketData = {
        title: data.title,
        description: data.description,
        category: data.category,
        priority: data.priority,
        status: 'open',
        createdBy: user.id,
        tenantId: tenantId,
      };

      // Create ticket with custom fields in one transaction
      const ticket = await customFieldsService.createTicketWithCustomFields(
        ticketData,
        Object.fromEntries(customFields.map((f) => [f.id, toApiValue(f, customFieldValues[f.id])]))
      );

      // A file can only belong to a ticket that exists, so the chosen files are uploaded now.
      let attachmentsFailed = false;
      if (attachedFiles.length > 0) {
        try {
          await uploadTicketFiles(ticket.id, attachedFiles);
        } catch {
          attachmentsFailed = true;
        }
      }

      toast({
        title: 'Ticket created',
        description: attachmentsFailed
          ? `${ticket.id} was created, but the files could not be attached. Add them from the ticket page.`
          : `${ticket.id} was created.`,
        variant: attachmentsFailed ? 'destructive' : undefined,
      });
      setAttachedFiles([]);

      // Clear draft and reset form
      localStorage.removeItem(DRAFT_KEY);
      setHasDraft(false);
      reset();
      setCustomFieldValues({});
      setValidationErrors({});
      navigate('/tickets');

    } catch (error) {
      console.error('Error creating ticket:', error);
      if (error instanceof CustomFieldsError && Object.keys(error.fieldErrors).length > 0) {
        setValidationErrors(error.fieldErrors);
        focusFirstInvalidField(error.fieldErrors);
      }
      toast({
        title: 'Error',
        description: error instanceof Error ? error.message : 'Failed to create ticket. Please try again.',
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
      idPrefix="new-cf"
      value={customFieldValues[field.id]}
      error={validationErrors[field.id]}
      disabled={isSubmitting}
      onChange={(value) => handleCustomFieldChange(field.id, value)}
    />
  );

  const getPriorityConfig = (priority: string) => {
    const configs = {
      low: { color: 'bg-green-100 text-green-800 border-green-200 dark:bg-green-950/50 dark:text-green-200 dark:border-green-900', icon: Clock, label: 'Low Priority' },
      medium: { color: 'bg-yellow-100 text-yellow-800 border-yellow-200 dark:bg-yellow-950/50 dark:text-yellow-200 dark:border-yellow-900', icon: Target, label: 'Medium Priority' },
      high: { color: 'bg-orange-100 text-orange-800 border-orange-200 dark:bg-orange-950/50 dark:text-orange-200 dark:border-orange-900', icon: Zap, label: 'High Priority' },
      critical: { color: 'bg-red-100 text-red-800 border-red-200 dark:bg-red-950/50 dark:text-red-200 dark:border-red-900', icon: AlertCircle, label: 'Critical Priority' }
    };
    return configs[priority as keyof typeof configs] || configs.medium;
  };

  const getCategoryIcon = (category: string) => {
    const icons = {
      'Technical': Settings,
      'Billing': FileText,
      'Feature Request': Plus,
      'General': User,
      'Bug Report': AlertCircle
    };
    return icons[category as keyof typeof icons] || FileText;
  };

  return (
    <div className="min-h-[60vh]">
      {/* Main Content */}
      <div className="page-form">
        {/* Page Title */}
        <div className="mb-6">
          <Button type="button" variant="ghost" className="-ml-3 mb-2 h-11 text-muted-foreground" onClick={() => navigate('/tickets')}>
            <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />
            Tickets
          </Button>
          <div className="flex items-center space-x-3 mb-2">
            <div className="p-2 bg-blue-100 dark:bg-blue-950 rounded-lg">
              <Plus className="h-6 w-6 text-blue-600 dark:text-blue-400" />
            </div>
            <div>
              <h1 className="text-3xl font-semibold tracking-tight text-foreground">New ticket</h1>
              <p className="text-muted-foreground mt-1">Describe the issue and we'll route it to your team.</p>
            </div>
          </div>
          
          {/* Progress Indicator */}
          <div className="flex items-center space-x-4 mt-6">
            <div className="flex items-center space-x-2">
              <div className={`w-8 h-8 rounded-full flex items-center justify-center ${
                watch('title') && watch('description') ? 'bg-green-100 text-green-600 dark:bg-green-950 dark:text-green-300' : 'bg-blue-100 text-blue-600 dark:bg-blue-950 dark:text-blue-300'
              }`}>
                {watch('title') && watch('description') ? <CheckCircle2 className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
              </div>
              <span className={`text-sm font-medium ${
                watch('title') && watch('description') ? 'text-green-600 dark:text-green-400' : 'text-blue-600 dark:text-blue-400'
              }`}>
                Request
              </span>
            </div>
            <div className="h-px bg-border flex-1"></div>
            <div className="flex items-center space-x-2">
              <div className={`w-8 h-8 rounded-full flex items-center justify-center ${
                watch('category') && watch('priority') ? 'bg-green-100 text-green-600 dark:bg-green-950 dark:text-green-300' : 'bg-muted/50 text-muted-foreground'
              }`}>
                {watch('category') && watch('priority') ? <CheckCircle2 className="h-4 w-4" /> : <Settings className="h-4 w-4" />}
              </div>
              <span className={`text-sm font-medium ${
                watch('category') && watch('priority') ? 'text-green-600 dark:text-green-400' : 'text-muted-foreground'
              }`}>
                Category
              </span>
            </div>
            <div className="h-px bg-border flex-1"></div>
            <div className="flex items-center space-x-2">
              <div className={`w-8 h-8 rounded-full flex items-center justify-center ${
                customFields.length > 0 && Object.keys(customFieldValues).length > 0 ? 'bg-green-100 text-green-600 dark:bg-green-950 dark:text-green-300' : 'bg-muted/50 text-muted-foreground'
              }`}>
                {customFields.length > 0 && Object.keys(customFieldValues).length > 0 ? <CheckCircle2 className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
              </div>
              <span className={`text-sm font-medium ${
                customFields.length > 0 && Object.keys(customFieldValues).length > 0 ? 'text-green-600 dark:text-green-400' : 'text-muted-foreground'
              }`}>
                Details
              </span>
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-8">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            {/* Main Form - Left Column */}
            <div className="lg:col-span-2 space-y-6">
              
              {/* Ticket details Card */}
              <Card className="border-border">
                <CardHeader className="bg-muted/50 border-b border-border">
                  <div className="flex items-center space-x-2">
                    <FileText className="h-5 w-5 text-muted-foreground" />
                    <CardTitle className="text-lg text-foreground">Your request</CardTitle>
                  </div>
                  <CardDescription className="text-muted-foreground">
                    Give your request a short title and describe what is happening.
                  </CardDescription>
                </CardHeader>
                <CardContent className="p-6 space-y-6">
                  {/* Title */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="title" className="text-sm font-semibold text-muted-foreground">
                        Title *
                      </Label>
                      <span className={`text-xs ${(watch('title')?.length || 0) > 180 ? 'text-orange-600' : 'text-muted-foreground'}`}>
                        {watch('title')?.length || 0}/200
                      </span>
                    </div>
                    <Input
                      id="title"
                      {...register('title')}
                      placeholder="A short summary, for example: Cannot connect to the VPN"
                      className={`${errors.title ? 'border-red-300 focus:border-red-500' : 'border-border focus:border-blue-500'} h-11`}
                      maxLength={200}
                    />
                    {errors.title && (
                      <div className="flex items-center space-x-1 text-red-600 dark:text-red-400 text-sm">
                        <AlertCircle className="h-4 w-4" />
                        <span>{errors.title.message}</span>
                      </div>
                    )}
                  </div>

                  {/* KB Suggestions */}
                  {kbSuggestions.length > 0 && (
                    <Alert className="border-blue-200 bg-blue-50 dark:border-blue-900 dark:bg-blue-950/40">
                      <Info className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                      <AlertDescription className="text-blue-800 dark:text-blue-200">
                        <div className="font-medium mb-2">These articles may already answer your question:</div>
                        <div className="space-y-1">
                          {kbSuggestions.map((article: any, idx: number) => (
                            <a
                              key={idx}
                              href={`/knowledge-base/${article.id}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="block text-sm text-blue-700 hover:text-blue-900 hover:underline dark:text-blue-300 dark:hover:text-blue-100"
                            >
                              → {article.title}
                            </a>
                          ))}
                        </div>
                        <p className="text-xs mt-2 text-blue-600 dark:text-blue-400">Have a look before you submit.</p>
                      </AlertDescription>
                    </Alert>
                  )}

                  {/* Description */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="description" className="text-sm font-semibold text-muted-foreground">
                        Detailed Description *
                      </Label>
                      <span className={`text-xs ${(watch('description')?.length || 0) > 4500 ? 'text-orange-600' : 'text-muted-foreground'}`}>
                        {watch('description')?.length || 0}/5000
                      </span>
                    </div>
                    <Textarea
                      id="description"
                      {...register('description')}
                      placeholder="Provide detailed information about your request, including steps to reproduce, expected outcome, and any relevant context"
                      rows={6}
                      className={`${errors.description ? 'border-red-300 focus:border-red-500' : 'border-border focus:border-blue-500'} resize-none`}
                      maxLength={5000}
                    />
                    {errors.description && (
                      <div className="flex items-center space-x-1 text-red-600 dark:text-red-400 text-sm">
                        <AlertCircle className="h-4 w-4" />
                        <span>{errors.description.message}</span>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>

              {/* Category Card */}
              <Card className="border-border">
                <CardHeader className="bg-muted/50 border-b border-border">
                  <div className="flex items-center space-x-2">
                    <Settings className="h-5 w-5 text-muted-foreground" />
                    <CardTitle className="text-lg text-foreground">Category and priority</CardTitle>
                  </div>
                  <CardDescription className="text-muted-foreground">
                    This helps us send your request to the right team.
                  </CardDescription>
                </CardHeader>
                <CardContent className="p-6">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    {/* Category */}
                    <div className="space-y-2">
                      <Label htmlFor="category" className="text-sm font-semibold text-muted-foreground">
                        Category *
                      </Label>
                      <Select
                        value={watch('category')}
                        onValueChange={(value) => setValue('category', value)}
                      >
                        <SelectTrigger id="category" aria-invalid={!!errors.category} className={`h-11 ${errors.category ? 'border-red-300' : 'border-border'}`}>
                          <SelectValue placeholder="Select category" />
                        </SelectTrigger>
                        <SelectContent>
                          {categories.map((category) => {
                            const IconComponent = getCategoryIcon(category);
                            return (
                              <SelectItem key={category} value={category} className="flex items-center">
                                <div className="flex items-center space-x-2">
                                  <IconComponent className="h-4 w-4" />
                                  <span>{category}</span>
                                </div>
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>
                      {errors.category && (
                        <div className="flex items-center space-x-1 text-red-600 dark:text-red-400 text-sm">
                          <AlertCircle className="h-4 w-4" />
                          <span>{errors.category.message}</span>
                        </div>
                      )}
                    </div>

                    {/* Priority */}
                    <div className="space-y-2">
                      <Label htmlFor="priority" className="text-sm font-semibold text-muted-foreground">
                        Priority Level *
                      </Label>
                      <Select
                        value={watch('priority')}
                        onValueChange={(value) => setValue('priority', value as any)}
                      >
                        <SelectTrigger id="priority" aria-invalid={!!errors.priority} className={`h-11 ${errors.priority ? 'border-red-300' : 'border-border'}`}>
                          <SelectValue placeholder="Select priority" />
                        </SelectTrigger>
                        <SelectContent>
                          {['low', 'medium', 'high', 'critical'].map((priority) => {
                            const config = getPriorityConfig(priority);
                            const IconComponent = config.icon;
                            return (
                              <SelectItem key={priority} value={priority}>
                                <div className="flex items-center space-x-2">
                                  <IconComponent className="h-4 w-4" />
                                  <span className="capitalize">{priority}</span>
                                </div>
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>
                      {errors.priority && (
                        <div className="flex items-center space-x-1 text-red-600 dark:text-red-400 text-sm">
                          <AlertCircle className="h-4 w-4" />
                          <span>{errors.priority.message}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Show selected priority badge */}
                  {watch('priority') && (
                    <div className="mt-4 p-3 bg-muted/50 rounded-lg border border-border">
                      <div className="flex items-center space-x-2">
                        <Info className="h-4 w-4 text-muted-foreground" />
                        <span className="text-sm text-muted-foreground">Priority:</span>
                        {(() => {
                          const config = getPriorityConfig(watch('priority'));
                          const IconComponent = config.icon;
                          return (
                            <Badge className={config.color}>
                              <IconComponent className="h-3 w-3 mr-1" />
                              {config.label}
                            </Badge>
                          );
                        })()}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Custom Fields Card */}
              {selectedCategory && (
                <Card className="border-border">
                  <CardHeader className="bg-muted/50 border-b border-border">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center space-x-2">
                        <Plus className="h-5 w-5 text-muted-foreground" />
                        <CardTitle className="text-lg text-foreground">More details</CardTitle>
                        {isLoadingFields && <Loader2 className="h-4 w-4 animate-spin text-blue-500" />}
                      </div>
                      <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900">
                        {selectedCategory}
                      </Badge>
                    </div>
                    <CardDescription className="text-muted-foreground">
                      A few extra questions for this category.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="p-6">
                    {isLoadingFields ? (
                      <div className="flex items-center justify-center py-12">
                        <div className="text-center">
                          <Loader2 className="h-8 w-8 animate-spin text-blue-500 mx-auto mb-3" />
                          <p className="text-muted-foreground">Loading the extra questions...</p>
                        </div>
                      </div>
                    ) : customFields.length > 0 ? (
                      <div className="space-y-6">
                        {customFields.map(renderCustomField)}
                      </div>
                    ) : (
                      <div className="text-center py-8">
                        <CheckCircle2 className="h-12 w-12 text-green-600 dark:text-green-400 mx-auto mb-3" />
                        <p className="text-muted-foreground font-medium">Nothing more to fill in.</p>
                        <p className="text-muted-foreground text-sm">This category has no extra questions.</p>
                      </div>
                    )}
                  </CardContent>
                </Card>
              )}

              {/* File Upload Card */}
              <Card className="border-border">
                <CardHeader className="bg-muted/50 border-b border-border">
                  <div className="flex items-center space-x-2">
                    <Upload className="h-5 w-5 text-muted-foreground" />
                    <CardTitle className="text-lg text-foreground">Attachments</CardTitle>
                  </div>
                  <CardDescription className="text-muted-foreground">
                    Add screenshots or files that show the problem.
                  </CardDescription>
                </CardHeader>
                <CardContent className="p-6">
                  <PendingAttachments files={attachedFiles} onChange={setAttachedFiles} disabled={isSubmitting} />
                </CardContent>
              </Card>
            </div>

            {/* Sidebar - Right Column */}
            <div className="space-y-6">
              {/* Action Panel */}
              <Card className="border-border sticky top-6">
                <CardHeader className="bg-muted/40 border-b border-border">
                  <CardTitle className="text-lg text-foreground flex items-center space-x-2">
                    <Save className="h-5 w-5" />
                    <span>Ready to send?</span>
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-6 space-y-4">
                  {hasDraft && (
                    <Alert className="border-amber-200 bg-amber-50 py-2 dark:border-amber-900 dark:bg-amber-950/40">
                      <AlertDescription className="text-amber-800 dark:text-amber-200 text-xs">
                        Draft auto-saved. Your progress is preserved.
                      </AlertDescription>
                    </Alert>
                  )}
                  
                  <Button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full h-11 text-white font-medium"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        Creating ticket...
                      </>
                    ) : (
                      <>
                        <Plus className="h-4 w-4 mr-2" />
                        Create ticket
                      </>
                    )}
                  </Button>
                  
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => navigate('/tickets')}
                    disabled={isSubmitting}
                    className="w-full h-11 border-border text-muted-foreground hover:bg-muted/50"
                  >
                    Cancel
                  </Button>

                  {hasDraft && (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={clearDraft}
                      disabled={isSubmitting}
                      className="w-full h-9 text-sm text-muted-foreground hover:text-red-600 hover:bg-red-50 dark:hover:text-red-400 dark:hover:bg-red-950/40"
                    >
                      Clear draft and start over
                    </Button>
                  )}
                </CardContent>
              </Card>

              {/* Help Panel */}
              <Card className="border-border">
                <CardHeader className="bg-muted/50 border-b border-border">
                  <CardTitle className="text-lg text-foreground flex items-center space-x-2">
                    <Info className="h-5 w-5" />
                    <span>Tips for a faster answer</span>
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-6 space-y-4">
                  <Alert className="border-blue-200 bg-blue-50 dark:border-blue-900 dark:bg-blue-950/40">
                    <Info className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    <AlertDescription className="text-blue-800 text-sm">
                      <strong>Tip:</strong> The more detail you give, the faster we can help.
                    </AlertDescription>
                  </Alert>
                  
                  <div className="space-y-3 text-sm text-muted-foreground">
                    <div className="flex items-start space-x-2">
                      <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400 mt-0.5 flex-shrink-0" />
                      <span>Add screenshots or error messages</span>
                    </div>
                    <div className="flex items-start space-x-2">
                      <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400 mt-0.5 flex-shrink-0" />
                      <span>Say which device, app or browser you use</span>
                    </div>
                    <div className="flex items-start space-x-2">
                      <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400 mt-0.5 flex-shrink-0" />
                      <span>List the steps that lead to the problem</span>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Stats Panel */}
              {watch('priority') && (
                <Card className="border-border">
                  <CardHeader className="bg-muted/50 border-b border-border">
                    <CardTitle className="text-lg text-foreground flex items-center space-x-2">
                      <Target className="h-5 w-5" />
                      <span>Response targets</span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="p-6">
                    <div className="space-y-3">
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-muted-foreground">First reply within:</span>
                        <Badge variant="outline" className="bg-green-50 text-green-700 border-green-200 dark:bg-green-950/40 dark:text-green-300 dark:border-green-900">
                          <Clock className="h-3 w-3 mr-1" />
                          {SLA_TARGETS[watch('priority') as keyof typeof SLA_TARGETS]?.response || '4 hours'}
                        </Badge>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-muted-foreground">Resolved within:</span>
                        <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900">
                          <Calendar className="h-3 w-3 mr-1" />
                          {SLA_TARGETS[watch('priority') as keyof typeof SLA_TARGETS]?.resolution || '24 hours'}
                        </Badge>
                      </div>
                      <Separator className="my-2" />
                      <p className="text-xs text-muted-foreground text-center">
                        Targets depend on the priority.
                      </p>
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

export default EnterpriseNewTicket;