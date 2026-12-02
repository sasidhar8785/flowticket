import React, { useState, useEffect } from 'react';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { useAuth } from '@/contexts/AuthContext';
import { useCustomFields } from '@/contexts/CustomFieldsContext';
import { CustomField } from '@/types/customFields';
import { SecureDataSource } from '@/types/dataSourceTypes';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { 
  Select, 
  SelectContent, 
  SelectItem, 
  SelectTrigger, 
  SelectValue 
} from '@/components/ui/select';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Plus, X, Edit, FileUp, RefreshCw, Database, Globe, Trash2 } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { Separator } from '@/components/ui/separator';
import { useForm } from "react-hook-form";
import { apiOptionsSchema, type ApiOptionsForm } from "@/lib/ticket-form-schemas";
import { zodResolver } from "@hookform/resolvers/zod";
import { customFieldsService } from "@/services/CustomFieldsService";
import { tenantService } from "@/services/TenantService";
import { secureDataSourceService } from "@/services/SecureDataSourceService";
import SecureDataSourceManager from './SecureDataSourceManager';
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';

const CustomFieldsManager = () => {
  const { confirm, confirmDialog } = useConfirm();
  // Safely get auth context, handle case where it's not available
  let user = null;
  let tenantId = null;
  
  try {
    const authContext = useAuth();
    user = authContext.user;
    tenantId = authContext.tenantId;
  } catch (error) {
    // Auth context not available (rendered outside AuthProvider); fall back to defaults
  }
  const { 
    customFields, 
    loading, 
    addCustomField, 
    updateCustomField, 
    deleteCustomField,
    fetchCustomFieldsFromApi,
    fetchOptionsFromApi,
    fetchCustomFields
  } = useCustomFields();
  
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [formDirty, setFormDirty] = useState(false);
  
  // Unsaved changes protection
  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({
    when: formDirty && isDialogOpen,
  });
  
  const [currentField, setCurrentField] = useState<Partial<CustomField>>({
    name: '',
    type: 'text',
    description: '',
    required: false,
    options: [],
    category: ''
  });
  
  const [newOption, setNewOption] = useState('');
  const [apiUrl, setApiUrl] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [isLoadingOptions, setIsLoadingOptions] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [tenantSettings, setTenantSettings] = useState<any>(null);
  
  // Data source integration states
  const [dataSources, setDataSources] = useState<SecureDataSource[]>([]);
  const [isLoadingDataSources, setIsLoadingDataSources] = useState(false);
  const [showDataSourceDialog, setShowDataSourceDialog] = useState(false);
  const [selectedDataSource, setSelectedDataSource] = useState<string>('');

  const apiOptionsForm = useForm<ApiOptionsForm>({
    resolver: zodResolver(apiOptionsSchema),
    defaultValues: {
      url: "",
      headers: "",
      pathToOptions: "",
    },
  });

  // Fetch tenant settings and custom fields on component mount
  useEffect(() => {
    if (tenantId) {
      fetchTenantSettings();
      fetchCustomFields();
      fetchDataSources();
    }
  }, [tenantId]);

  const fetchTenantSettings = async () => {
    try {
      const settings = await tenantService.getTenantSettings(tenantId!);
      setTenantSettings({ ticket_categories: settings?.settings?.ticket_categories || [] });
    } catch (error) {
      console.error('Error fetching tenant settings:', error);
    }
  };

  const fetchDataSources = async () => {
    try {
      setIsLoadingDataSources(true);
      const sources = await secureDataSourceService.getDataSources();
      setDataSources(sources);
    } catch (error) {
      console.error('Error fetching data sources:', error);
      toast({
        title: "Error",
        description: "Failed to load data sources",
        variant: "destructive"
      });
    } finally {
      setIsLoadingDataSources(false);
    }
  };

  const resetForm = () => {
    setCurrentField({
      name: '',
      type: 'text',
      description: '',
      required: false,
      options: [],
      category: ''
    });
    setFormDirty(false);
    setIsEditing(false);
    setIsDialogOpen(false);
  };

  const handleSubmit = async () => {
    
    // Enhanced validation
    if (!currentField.name?.trim()) {
      toast({
        title: "Validation Error",
        description: "Field name is required",
        variant: "destructive"
      });
      return;
    }

    if (!currentField.type) {
      toast({
        title: "Validation Error",
        description: "Field type is required",
        variant: "destructive"
      });
      return;
    }

    // Check for duplicate field names in the same category
    const duplicateField = customFields.find(field => 
      field.name?.toLowerCase() === currentField.name?.toLowerCase() &&
      (field.category || '').toLowerCase() === (currentField.category || '').toLowerCase() &&
      field.id !== currentField.id // Exclude current field when editing
    );

    if (duplicateField) {
      toast({
        title: "Validation Error",
        description: `A field named "${currentField.name}" already exists${currentField.category ? ` in the ${currentField.category} category` : ' for all categories'}. Please choose a different name.`,
        variant: "destructive"
      });
      return;
    }

    if ((currentField.type === 'select' || currentField.type === 'multiselect') && !currentField.dataSourceId && (!currentField.options || currentField.options.length === 0)) {
      toast({
        title: "Validation Error",
        description: "Dropdown fields need at least one option",
        variant: "destructive"
      });
      return;
    }
    
    setIsSaving(true);

    try {
      if (isEditing && currentField.id) {
        await updateCustomField(currentField as CustomField);
      } else {
        await addCustomField(currentField as Omit<CustomField, 'id'>);
      }
      setFormDirty(false);
      resetForm();
    } catch (error) {
      console.error('Error saving custom field:', error);
    } finally {
      setIsSaving(false);
    }
  };

  const handleEdit = (field: CustomField) => {
    setCurrentField({ ...field });
    setFormDirty(false);
    setIsEditing(true);
    setIsDialogOpen(true);
  };

  const handleDelete = async (id: string) => {
    if (!(await confirm({
      title: 'Delete this custom field?',
      description: 'This removes the field and its value from every ticket. This can\u2019t be undone.',
      confirmLabel: 'Delete field',
      destructive: true,
    }))) {
      return;
    }

    setIsDeleting(true);
    try {
      await deleteCustomField(id);
    } catch (error) {
      console.error('Error deleting custom field:', error);
    } finally {
      setIsDeleting(false);
    }
  };

  const handleAddOption = () => {
    if (!newOption.trim()) return;
    
    setCurrentField(prev => ({
      ...prev,
      options: [...(prev.options || []), newOption.trim()]
    }));
    
    setNewOption('');
  };

  const handleRemoveOption = (index: number) => {
    setCurrentField(prev => ({
      ...prev,
      options: prev.options?.filter((_, i) => i !== index)
    }));
  };

  const handleApiImport = async () => {
    if (!apiUrl) {
      toast({
        title: "API URL Required",
        description: "Please enter a valid API URL to import custom fields",
        variant: "destructive"
      });
      return;
    }
    
    setIsImporting(true);
    try {
      await fetchCustomFieldsFromApi(apiUrl);
    } catch (error) {
      console.error('Error importing custom fields:', error);
    } finally {
      setIsImporting(false);
      setApiUrl('');
    }
  };

  const handleFetchOptions = async (values: ApiOptionsForm) => {
    setIsLoadingOptions(true);
    try {
      let headersObj = {};
      if (values.headers) {
        try {
          headersObj = JSON.parse(values.headers);
        } catch (e) {
          toast({
            title: "Invalid Headers Format",
            description: "Headers should be a valid JSON object",
            variant: "destructive"
          });
          return;
        }
      }

      const stringOptions = await fetchOptionsFromApi(values.url, headersObj, values.pathToOptions);
      
      if (stringOptions && stringOptions.length > 0) {
        setCurrentField(prev => ({
          ...prev,
          options: stringOptions
        }));
        
        toast({
          title: "Options Fetched",
          description: `Successfully loaded ${stringOptions.length} options from the API`,
        });
      }
    } catch (error) {
      toast({
        title: "Failed to Fetch Options",
        description: error instanceof Error ? error.message : "An unknown error occurred",
        variant: "destructive"
      });
    } finally {
      setIsLoadingOptions(false);
    }
  };

  // Filter fields by selected category
  const filteredFields = selectedCategory === 'all' 
    ? customFields 
    : customFields.filter(field => !field.category || field.category.toLowerCase() === selectedCategory.toLowerCase());

  const availableCategories: string[] = tenantSettings?.ticket_categories?.length ? tenantSettings.ticket_categories : ['General', 'Technical', 'Billing'];


  if (loading) {
    return (
      <div className="flex items-center justify-center p-8">
        <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
        <p>Loading custom fields...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h2 className="text-2xl font-semibold">Custom Fields</h2>
          <p className="text-muted-foreground">
            Create and manage custom fields for your ticket categories
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="outline">
                <FileUp className="mr-2 h-4 w-4" />
                Import Fields
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Import custom fields</DialogTitle>
                <DialogDescription>
                  Enter the URL of a REST API that returns custom fields data
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-4">
                <div className="space-y-2">
                  <Label htmlFor="api-url">API URL</Label>
                  <Input 
                    id="api-url" 
                    placeholder="https://api.example.com/custom-fields" 
                    value={apiUrl}
                    onChange={(e) => setApiUrl(e.target.value)}
                  />
                  <p className="text-sm text-muted-foreground">
                    The API should return an array of custom field objects
                  </p>
                </div>
              </div>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline">Cancel</Button>
                </DialogClose>
                <Button 
                  onClick={handleApiImport}
                  disabled={isImporting}
                >
                  {isImporting ? (
                    <>
                      <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                      Importing...
                    </>
                  ) : "Import Fields"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          
          <Dialog open={isDialogOpen} onOpenChange={async (open) => {
            if (!open && formDirty && !(await confirm({
              title: 'Discard your changes?',
              description: "What you typed won't be saved.",
              confirmLabel: 'Discard changes',
              destructive: true,
            }))) {
              return;
            }
            setIsDialogOpen(open);
            if (!open) {
              setFormDirty(false);
              resetForm();
            }
          }}>
            <DialogTrigger asChild>
              <Button onClick={() => {
                resetForm();
                setIsDialogOpen(true);
              }}>
                <Plus className="mr-2 h-4 w-4" />
                Add Custom Field
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>
                  {isEditing ? "Edit Custom Field" : "Add Custom Field"}
                </DialogTitle>
                <DialogDescription>
                  {isEditing ? "Modify the field details" : "Create a new custom field for a specific ticket category"}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-4">
                <div className="space-y-2">
                  <Label htmlFor="field-name">Name *</Label>
                  <Input 
                    id="field-name" 
                    placeholder="e.g., Customer ID"
                    value={currentField.name || ''}
                    onChange={(e) => { setFormDirty(true); setCurrentField(prev => ({ ...prev, name: e.target.value })); }}
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="field-category">Shown on tickets in</Label>
                  <Select 
                    value={currentField.category || '__all__'}
                    onValueChange={(value) => { setFormDirty(true); setCurrentField(prev => ({ ...prev, category: value === '__all__' ? '' : value })); }}
                  >
                    <SelectTrigger id="field-category" className="h-11">
                      <SelectValue placeholder="Select ticket category" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__all__" className="min-h-11">All categories</SelectItem>
                      {(currentField.category && !availableCategories.includes(currentField.category) ? [currentField.category, ...availableCategories] : availableCategories).map((category) => (
                        <SelectItem key={category} value={category} className="min-h-11">
                          {category}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                
                <div className="space-y-2">
                  <Label htmlFor="field-type">Field type *</Label>
                  <Select 
                    value={currentField.type}
                    onValueChange={(value: CustomField['type']) => {
                      setFormDirty(true);
                      setCurrentField(prev => ({ ...prev, type: value }));
                    }}
                  >
                    <SelectTrigger id="field-type" className="h-11">
                      <SelectValue placeholder="Select field type" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="text" className="min-h-11">Text (one line)</SelectItem>
                      <SelectItem value="textarea" className="min-h-11">Long text</SelectItem>
                      <SelectItem value="number" className="min-h-11">Number</SelectItem>
                      <SelectItem value="select" className="min-h-11">Dropdown</SelectItem>
                      <SelectItem value="multiselect" className="min-h-11">Multi-select list</SelectItem>
                      <SelectItem value="checkbox" className="min-h-11">Checkbox (yes or no)</SelectItem>
                      <SelectItem value="date" className="min-h-11">Date</SelectItem>
                      <SelectItem value="datetime" className="min-h-11">Date and time</SelectItem>
                      <SelectItem value="email" className="min-h-11">E-mail address</SelectItem>
                      <SelectItem value="url" className="min-h-11">Web address</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                
                <div className="space-y-2">
                  <Label htmlFor="field-description">Help text (optional)</Label>
                  <Textarea 
                    id="field-description" 
                    placeholder="Shown under the field to explain what to enter"
                    value={currentField.description || ''}
                    onChange={(e) => { setFormDirty(true); setCurrentField(prev => ({ ...prev, description: e.target.value })); }}
                  />
                </div>
                
                <div className="flex items-center space-x-2">
                  <Switch 
                    id="field-required"
                    checked={currentField.required || false}
                    onCheckedChange={(checked) => { setFormDirty(true); setCurrentField(prev => ({ ...prev, required: checked })); }}
                  />
                  <Label htmlFor="field-required">Required</Label>
                </div>
                
                {(currentField.type === 'select' || currentField.type === 'multiselect') && (
                  <div className="space-y-4">
                    {/* Data Source Integration Section */}
                    <div className="space-y-3 p-4 border rounded-lg bg-blue-50">
                      <div className="flex justify-between items-center">
                        <Label className="text-sm font-medium">Data source</Label>
                        <Button 
                          size="sm" 
                          variant="outline" 
                          onClick={() => setShowDataSourceDialog(true)}
                        >
                          <Database className="mr-1 h-3 w-3" />
                          Configure Data Source
                        </Button>
                      </div>
                      
                      <div className="space-y-3">
                        <div className="space-y-2">
                          <Label className="text-xs">Data source type</Label>
                          <Select 
                            value={currentField.dataSourceType || 'none'}
                            onValueChange={(value: 'api' | 'database' | 'none') => 
                              setCurrentField(prev => ({ 
                                ...prev, 
                                dataSourceType: value,
                                dataSourceId: value === 'none' ? undefined : prev.dataSourceId
                              }))
                            }
                          >
                            <SelectTrigger className="h-8">
                              <SelectValue placeholder="Select data source type" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">Fixed options</SelectItem>
                              <SelectItem value="api">Secure API Integration</SelectItem>
                              <SelectItem value="database">Database</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        {currentField.dataSourceType !== 'none' && (
                          <div className="space-y-2">
                            <Label className="text-xs">Choose a data source</Label>
                            <Select 
                              value={currentField.dataSourceId || ''}
                              onValueChange={(value) => 
                                setCurrentField(prev => ({ ...prev, dataSourceId: value }))
                              }
                            >
                              <SelectTrigger className="h-8">
                                <SelectValue placeholder="Select a data source" />
                              </SelectTrigger>
                              <SelectContent>
                                {dataSources
                                  .filter(ds => ds.sourceType === currentField.dataSourceType)
                                  .map((dataSource) => (
                                    <SelectItem key={dataSource.id} value={dataSource.id}>
                                      {dataSource.name} ({dataSource.sourceType})
                                    </SelectItem>
                                  ))}
                              </SelectContent>
                            </Select>
                            
                            {dataSources.filter(ds => ds.sourceType === currentField.dataSourceType).length === 0 && (
                              <p className="text-xs text-muted-foreground">
                                No {currentField.dataSourceType} data sources configured. Click "Configure Data Source" to add one.
                              </p>
                            )}
                          </div>
                        )}

                        <div className="flex items-center space-x-2">
                          <Switch 
                            id="dynamic-options"
                            checked={currentField.dynamicOptions || false}
                            onCheckedChange={(checked) => 
                              setCurrentField(prev => ({ ...prev, dynamicOptions: checked }))
                            }
                            disabled={currentField.dataSourceType === 'none'}
                          />
                          <Label htmlFor="dynamic-options" className="text-xs">
                            Load options dynamically in tickets
                          </Label>
                        </div>
                      </div>
                    </div>

                    <div className="flex justify-between items-center">
                      <Label>Fixed options {currentField.dataSourceType !== 'none' ? '(used if the data source is unavailable)' : ''}</Label>
                      <Dialog>
                        <DialogTrigger asChild>
                          <Button size="sm" variant="outline">
                            <Globe className="mr-1 h-3 w-3" />
                            Fetch from API
                          </Button>
                        </DialogTrigger>
                        <DialogContent>
                          <DialogHeader>
                            <DialogTitle>Fetch options from an API</DialogTitle>
                            <DialogDescription>
                              Enter the API details to fetch options for this select field
                            </DialogDescription>
                          </DialogHeader>
                          <Form {...apiOptionsForm}>
                            <form onSubmit={apiOptionsForm.handleSubmit(handleFetchOptions)} className="space-y-4 py-2">
                              <FormField
                                control={apiOptionsForm.control}
                                name="url"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>API URL</FormLabel>
                                    <FormControl>
                                      <Input 
                                        placeholder="https://api.example.com/options" 
                                        {...field} 
                                      />
                                    </FormControl>
                                    <FormDescription>
                                      The API endpoint that returns the options array
                                    </FormDescription>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                              
                              <FormField
                                control={apiOptionsForm.control}
                                name="headers"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Headers (Optional)</FormLabel>
                                    <FormControl>
                                      <Textarea 
                                        placeholder='{"Authorization": "Bearer token", "Content-Type": "application/json"}'
                                        className="min-h-20"
                                        {...field}
                                      />
                                    </FormControl>
                                    <FormDescription>
                                      Enter headers as a JSON object
                                    </FormDescription>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                              
                              <FormField
                                control={apiOptionsForm.control}
                                name="pathToOptions"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>Path to Options (Optional)</FormLabel>
                                    <FormControl>
                                      <Input 
                                        placeholder="data.items"
                                        {...field}
                                      />
                                    </FormControl>
                                    <FormDescription>
                                      Dot notation path to the options array in the response
                                    </FormDescription>
                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                              
                              <DialogFooter className="pt-4">
                                <DialogClose asChild>
                                  <Button type="button" variant="outline">Cancel</Button>
                                </DialogClose>
                                <Button 
                                  type="submit"
                                  disabled={isLoadingOptions}
                                >
                                  {isLoadingOptions ? (
                                    <>
                                      <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                                      Fetching...
                                    </>
                                  ) : "Fetch Options"}
                                </Button>
                              </DialogFooter>
                            </form>
                          </Form>
                        </DialogContent>
                      </Dialog>
                    </div>
                    <div className="space-y-2">
                      {currentField.options && currentField.options.map((option, index) => (
                        <div key={index} className="flex items-center">
                          <Input 
                            value={option} 
                            readOnly 
                            className="flex-1"
                          />
                          <Button 
                            type="button" 
                            variant="ghost" 
                            size="sm" 
                            className="ml-2"
                            onClick={() => handleRemoveOption(index)}
                          >
                            <X className="h-4 w-4" />
                            <span className="sr-only">Delete</span>
                          </Button>
                        </div>
                      ))}
                    </div>
                    
                    <div className="flex items-center space-x-2">
                      <Input 
                        placeholder="Add new option"
                        value={newOption}
                        onChange={(e) => setNewOption(e.target.value)}
                        className="flex-1"
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddOption();
                          }
                        }}
                      />
                      <Button 
                        type="button" 
                        variant="outline"
                        onClick={handleAddOption}
                      >
                        Add
                      </Button>
                    </div>
                  </div>
                )}
              </div>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline" onClick={resetForm}>Cancel</Button>
                </DialogClose>
                <Button 
                  onClick={handleSubmit}
                  disabled={isSaving}
                >
                  {isSaving ? (
                    <>
                      <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                      {isEditing ? "Updating..." : "Creating..."}
                    </>
                  ) : (
                    isEditing ? "Update Field" : "Create Field"
                  )}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Category Filter */}
      <div className="flex items-center space-x-4">
        <Label htmlFor="category-filter">Show fields for</Label>
        <Select value={selectedCategory} onValueChange={setSelectedCategory}>
          <SelectTrigger className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All categories</SelectItem>
            {availableCategories.map((category) => (
              <SelectItem key={category} value={category}>
                {category}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="text-sm text-muted-foreground">
          {filteredFields.length} field{filteredFields.length !== 1 ? 's' : ''} found
        </div>
      </div>

      {/* Custom Fields Table */}
      <Card>
        <CardHeader>
          <CardTitle>Custom Fields</CardTitle>
          <CardDescription>
            Manage your custom fields below
          </CardDescription>
        </CardHeader>
        <CardContent>
          {filteredFields.length === 0 ? (
            <div className="text-center py-8">
              <p className="mb-2 text-muted-foreground">
                {selectedCategory === 'all' 
                  ? "No custom fields defined yet." 
                  : `No custom fields apply to the ${selectedCategory} category.`}
              </p>
              <p className="text-sm text-muted-foreground">
                Custom fields allow you to store additional information on tickets for specific categories.
              </p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Required</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead>Options</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredFields.map((field) => (
                  <TableRow key={field.id}>
                    <TableCell className="font-medium">{field.name}</TableCell>
                    <TableCell>
                      <span className="capitalize">{field.type === 'checkbox' ? 'Checkbox' : field.type === 'multiselect' ? 'Multi-select' : field.type === 'textarea' ? 'Long text' : field.type === 'datetime' ? 'Date and time' : field.type}</span>
                    </TableCell>
                    <TableCell>
                      {field.category || <span className="text-muted-foreground">All categories</span>}
                    </TableCell>
                    <TableCell>
                      {field.required ? (
                        <span className="text-red-500">Yes</span>
                      ) : (
                        <span className="text-muted-foreground">No</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <span className="text-sm text-muted-foreground">
                        {field.description || '-'}
                      </span>
                    </TableCell>
                    <TableCell>
                      {(field.type === 'select' || field.type === 'multiselect') && field.options && field.options.length > 0 ? (
                        <div className="flex flex-wrap gap-1 max-w-xs">
                          {field.options.slice(0, 2).map((option, index) => (
                            <div 
                              key={index} 
                              className="bg-secondary text-secondary-foreground px-2 py-1 rounded-md text-xs"
                            >
                              {option}
                            </div>
                          ))}
                          {field.options.length > 2 && (
                            <div className="text-xs text-muted-foreground px-2 py-1">
                              +{field.options.length - 2} more
                            </div>
                          )}
                        </div>
                      ) : '-'}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end space-x-1">
                        <Button 
                          variant="ghost" 
                          size="sm" 
                          onClick={() => handleEdit(field)}
                          disabled={isDeleting}
                        >
                          <Edit className="h-4 w-4" />
                          <span className="sr-only">Edit</span>
                        </Button>
                        <Button 
                          variant="ghost" 
                          size="sm" 
                          onClick={() => handleDelete(field.id)}
                          disabled={isDeleting}
                          className="text-destructive hover:text-destructive/80"
                        >
                          <Trash2 className="h-4 w-4" />
                          <span className="sr-only">Delete</span>
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* API and database reference card */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>API and database reference</CardTitle>
          <CardDescription>
            Use the provided resources to integrate with your backend
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <h3 className="text-md font-medium mb-2">API Integration</h3>
            <p className="text-sm text-muted-foreground mb-2">
              This application integrates with RESTful APIs for custom fields and ticket management.
              Endpoint format examples:
            </p>
            <div className="bg-muted p-3 rounded-md text-xs font-mono overflow-x-auto">
              <p>GET /api/custom-fields/definitions?category=Technical - The fields that apply to a category (and to all categories)</p>
              <p>POST /api/tickets - Create a ticket; send custom_fields as an object of field id (or field name) to value</p>
              <p>GET /api/tickets/:id/custom-fields - The values saved on a ticket</p>
              <p>POST /api/tickets/:id/custom-fields - Change values: {'{'} "fieldValues": [{'{'} "fieldId", "value" {'}'}] {'}'}</p>
            </div>
          </div>
          
          <Separator />
          
          <div>
            <h3 className="text-md font-medium mb-2">Database Schema</h3>
            <p className="text-sm text-muted-foreground mb-2">
              Field definitions are stored in the custom_field_definitions table and the values on tickets in custom_field_values:
            </p>
            <div className="bg-muted p-3 rounded-md text-xs font-mono overflow-x-auto">
              <p>-- custom_field_definitions</p>
              <p>id, tenant_id, name, field_type, options (jsonb), required, order_index</p>
              <p>category (empty = all categories), field_config (jsonb: help text, default, rules, active, staff only)</p>
              <p>-- custom_field_values</p>
              <p>ticket_id, field_id, tenant_id, value (text)</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Data Source Configuration Dialog */}
      <Dialog open={showDataSourceDialog} onOpenChange={setShowDataSourceDialog}>
        <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Data source setup</DialogTitle>
            <DialogDescription>
              Configure secure connections to external APIs and databases for dynamic field options
            </DialogDescription>
          </DialogHeader>
          
          <div className="p-4">
            <SecureDataSourceManager 
              onDataSourceSelect={(dataSource) => {
                // When a data source is selected from the manager, update the current field
                setCurrentField(prev => ({ 
                  ...prev, 
                  dataSourceId: dataSource.id,
                  dataSourceType: dataSource.sourceType 
                }));
                fetchDataSources(); // Refresh the data sources list
                setShowDataSourceDialog(false);
              }}
            />
          </div>
        </DialogContent>
      </Dialog>

      <UnsavedChangesDialog
        open={showPrompt}
        onConfirm={confirmNavigation}
        onCancel={cancelNavigation}
      />
      {confirmDialog}
    </div>
  );
};

export default CustomFieldsManager;
