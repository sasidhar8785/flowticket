import React, { useState, useEffect } from 'react';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { 
  Plus, 
  Edit, 
  ArrowUp,
  ArrowDown,
  Trash2, 
  Download, 
  Upload, 
  Database, 
  RefreshCw, 
  TestTube, 
  ExternalLink,
  AlertCircle,
  CheckCircle,
  Clock,
  Zap,
  FileSpreadsheet,
  Globe,
  Search,
  Filter,
  Settings,
  TrendingUp,
  Link
} from 'lucide-react';
import { 
  dynamicCustomFieldsService, 
  type DataSource, 
  type DynamicCustomField, 
  type FieldTemplate,
  type FieldImportResult,
  type DataSourceConfig,
  type DataSourceCapabilities
} from '@/services/dynamicCustomFieldsService';
import { customFieldsService } from '@/services/CustomFieldsService';
import { CustomFieldDialog, fieldTypeLabel } from '@/components/customFields/CustomFieldDialog';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { DataSourceTypeFields, webhookUrl } from '@/components/customFields/DataSourceTypeFields';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import { parseFile, downloadTable } from '@/lib/tabular';
import { sheetToFieldDocs, fieldDocsToSheet } from '@/lib/customFieldsSheet';

interface EnhancedCustomFieldsManagerProps {
  tenantId: string;
}

const EnhancedCustomFieldsManager: React.FC<EnhancedCustomFieldsManagerProps> = ({ tenantId }) => {
  const { confirm, confirmDialog } = useConfirm();
  const { toast } = useToast();
  
  // State management
  const [activeTab, setActiveTab] = useState('fields');
  const [dataSources, setDataSources] = useState<DataSource[]>([]);
  const [dynamicFields, setDynamicFields] = useState<DynamicCustomField[]>([]);
  const [fieldTemplates, setFieldTemplates] = useState<FieldTemplate[]>([]);
  const [loading, setLoading] = useState(false);
  
  // Data Source Dialog State
  const [dataSourceDialog, setDataSourceDialog] = useState(false);
  const [currentDataSource, setCurrentDataSource] = useState<Partial<DataSource>>({
    name: '',
    type: 'api',
    description: '',
    configuration: {},
    isActive: true
  });
  const [isEditingDataSource, setIsEditingDataSource] = useState(false);
  const [testingDataSource, setTestingDataSource] = useState(false);
  // database / file / webhook sources
  const [capabilities, setCapabilities] = useState<DataSourceCapabilities | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [savingDataSource, setSavingDataSource] = useState(false);
  const [rotatingSecret, setRotatingSecret] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<{ name: string; secret: string; endpoint: string } | null>(null);
  const [dataSourceDirty, setDataSourceDirty] = useState(false);
  
  // Unsaved changes protection for data source dialog
  const { showPrompt: showDataSourcePrompt, confirmNavigation: confirmDataSourceNav, cancelNavigation: cancelDataSourceNav } = useUnsavedChangesWarning({
    when: dataSourceDirty && dataSourceDialog,
  });
  
  // Dynamic Field Dialog State
  const [fieldDialog, setFieldDialog] = useState(false);
  // the field being edited (null = creating a new one)
  const [editingField, setEditingField] = useState<DynamicCustomField | null>(null);
  const [categories, setCategories] = useState<string[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<DynamicCustomField | null>(null);
  const [deleteUsage, setDeleteUsage] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [fieldDirty, setFieldDirty] = useState(false);
  
  // Unsaved changes protection for field dialog
  const { showPrompt: showFieldPrompt, confirmNavigation: confirmFieldNav, cancelNavigation: cancelFieldNav } = useUnsavedChangesWarning({
    when: fieldDirty && fieldDialog,
  });
  
  // JSON Import State
  const [importDialog, setImportDialog] = useState(false);
  const [importDoc, setImportDoc] = useState<{ fields: unknown[] } | null>(null);
  const [importFileName, setImportFileName] = useState('');
  const [importMode, setImportMode] = useState<'skip' | 'update'>('skip');
  const [importPreview, setImportPreview] = useState<FieldImportResult | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  // Load data
  useEffect(() => {
    loadData();
  }, [tenantId]);

  const loadData = async () => {
    setLoading(true);
    try {
      const [dataSourcesData, fieldsData, templatesData] = await Promise.all([
        dynamicCustomFieldsService.getDataSources(tenantId),
        dynamicCustomFieldsService.getDynamicCustomFields(tenantId),
        dynamicCustomFieldsService.getFieldTemplates(tenantId)
      ]);
      
      
      // Force state updates with explicit logging
      setDataSources([...dataSourcesData]);
      
      setDynamicFields([...fieldsData]);
      
      setFieldTemplates([...templatesData]);
      customFieldsService.getTenantCategories().then(setCategories).catch(() => setCategories([]));
      
      // Force a re-render by toggling loading
      setTimeout(() => {
      }, 100);
    } catch (error) {
      console.error('Error loading data:', error);
      toast({
        title: "Error",
        description: "Failed to load custom fields data",
        variant: "destructive"
      });
    } finally {
      setLoading(false);
    }
  };

  // What the server can do for database / file / webhook sources (installed drivers, file formats, encryption key)
  useEffect(() => {
    if (!dataSourceDialog || currentDataSource.type === 'api' || capabilities) return;
    setCapabilitiesError(null);
    dynamicCustomFieldsService.getDataSourceCapabilities(tenantId).then(setCapabilities).catch((e) => setCapabilitiesError(e instanceof Error ? e.message : 'Try again.'));
  }, [dataSourceDialog, currentDataSource.type, capabilities, tenantId]);

  const patchConfig = (patch: Partial<DataSourceConfig>) => {
    setCurrentDataSource((prev) => ({ ...prev, configuration: { ...prev.configuration, ...patch } }));
    setDataSourceDirty(true);
  };

  const handleRotateSecret = async () => {
    if (!currentDataSource.id) return;
    setRotatingSecret(true);
    try {
      const secret = await dynamicCustomFieldsService.rotateWebhookSecret(tenantId, currentDataSource.id);
      setRevealedSecret({ name: currentDataSource.name || 'Webhook source', secret, endpoint: currentDataSource.configuration?.webhook_config?.endpoint || '' });
      await loadData();
    } catch (error) {
      toast({ title: "Couldn't rotate the secret", description: error instanceof Error ? error.message : 'Try again.', variant: 'destructive' });
    } finally {
      setRotatingSecret(false);
    }
  };

  // Data Source Management
  const handleCreateDataSource = () => {
    setPendingFile(null);
    setCurrentDataSource({
      name: '',
      type: 'api',
      description: '',
      configuration: {},
      isActive: true
    });
    setDataSourceDirty(false);
    setIsEditingDataSource(false);
    setDataSourceDialog(true);
  };

  const handleEditDataSource = (dataSource: DataSource) => {
    setPendingFile(null);
    setCurrentDataSource(dataSource);
    setDataSourceDirty(false);
    setIsEditingDataSource(true);
    setDataSourceDialog(true);
  };

  const handleSaveDataSource = async () => {
    const type = currentDataSource.type || 'api';
    if (!currentDataSource.name?.trim()) {
      toast({ title: 'Enter a name', description: 'Give the data source a name.', variant: 'destructive' });
      return;
    }
    if (type === 'database') {
      const db = currentDataSource.configuration?.db_config;
      if (!db?.query?.trim()) {
        toast({ title: 'Enter the SELECT statement', description: 'It returns the options of the field.', variant: 'destructive' });
        return;
      }
      if (!isEditingDataSource && !db.connection_string?.trim()) {
        toast({ title: 'Enter the connection string', description: 'For example postgres://user:password@host:5432/database', variant: 'destructive' });
        return;
      }
    }
    if (type === 'file' && !pendingFile && !currentDataSource.configuration?.file_config?.filename) {
      toast({ title: 'Choose a file', description: 'Upload a CSV or JSON file with the options.', variant: 'destructive' });
      return;
    }
    setSavingDataSource(true);
    try {
      let saved: DataSource & { webhookSecret?: string };
      if (isEditingDataSource && currentDataSource.id) {
        saved = await dynamicCustomFieldsService.updateDataSource(tenantId, currentDataSource.id, currentDataSource);
      } else {
        saved = await dynamicCustomFieldsService.createDataSource(tenantId, currentDataSource as Omit<DataSource, 'id' | 'createdAt' | 'updatedAt' | 'syncStatus' | 'dataCount'>);
      }
      let uploadProblem: string | null = null;
      if (type === 'file' && pendingFile) {
        try {
          const result = await dynamicCustomFieldsService.uploadDataSourceFile(tenantId, saved.id, pendingFile);
          if (!result.success) uploadProblem = result.errors?.join(', ') || 'The file could not be read.';
        } catch (error) {
          uploadProblem = error instanceof Error ? error.message : 'The file could not be uploaded.';
        }
      }
      setDataSourceDirty(false);
      setDataSourceDialog(false);
      setPendingFile(null);
      if (uploadProblem) {
        toast({ title: 'Saved, but the file was not loaded', description: uploadProblem, variant: 'destructive' });
      } else {
        toast({ title: isEditingDataSource ? 'Data source updated' : 'Data source created' });
      }
      if (saved.webhookSecret) {
        setRevealedSecret({ name: saved.name, secret: saved.webhookSecret, endpoint: saved.configuration.webhook_config?.endpoint || '' });
      }
      await loadData();
    } catch (error) {
      console.error('Error saving data source:', error);
      toast({
        title: "Couldn't save the data source",
        description: error instanceof Error ? error.message : 'Try again.',
        variant: "destructive"
      });
    } finally {
      setSavingDataSource(false);
    }
  };

  const handleTestDataSource = async () => {
    if (!currentDataSource.configuration) return;
    
    setTestingDataSource(true);
    try {
      const result = currentDataSource.type && currentDataSource.type !== 'api'
        ? await dynamicCustomFieldsService.testTypedDataSource(tenantId, currentDataSource)
        : await dynamicCustomFieldsService.testDataSource(tenantId, currentDataSource.configuration);
      
      if (result.success) {
        toast({
          title: "Test Successful",
          description: `Retrieved ${result.recordCount} records in ${result.performance.responseTime}ms`
        });
      } else {
        toast({
          title: "Test Failed",
          description: result.errors?.join(', ') || 'Unknown error',
          variant: "destructive"
        });
      }
    } catch (error) {
      console.error('Error testing data source:', error);
      toast({
        title: "Test Failed",
        description: "Failed to test data source connection",
        variant: "destructive"
      });
    } finally {
      setTestingDataSource(false);
    }
  };

  const handleSyncDataSource = async (dataSourceId: string) => {
    try {
      const result = await dynamicCustomFieldsService.syncDataSource(tenantId, dataSourceId);
      
      if (result.success) {
        toast({
          title: "Sync Successful",
          description: `Synced ${result.recordCount} records`
        });
        await loadData();
      } else {
        toast({
          title: "Sync Failed",
          description: result.errors?.join(', ') || 'Unknown error',
          variant: "destructive"
        });
        await loadData();
      }
    } catch (error) {
      console.error('Error syncing data source:', error);
      toast({
        title: "Sync Failed",
        description: "Failed to sync data source",
        variant: "destructive"
      });
    }
  };

  const handleDeleteDataSource = async (dataSourceId: string) => {
    if (!(await confirm({
      title: 'Delete this data source?',
      description: 'Fields that use it will no longer be able to load their list. This can\u2019t be undone.',
      confirmLabel: 'Delete data source',
      destructive: true,
    }))) {
      return;
    }

    try {
      await dynamicCustomFieldsService.deleteDataSource(tenantId, dataSourceId);
      toast({
        title: "Success",
        description: "Data source deleted successfully"
      });
      await loadData();
    } catch (error) {
      console.error('Error deleting data source:', error);
      toast({
        title: "Error",
        description: "Failed to delete data source",
        variant: "destructive"
      });
    }
  };

  // Dynamic Field Management
  const handleCreateField = () => {
    setEditingField(null);
    setFieldDialog(true);
  };

  const handleEditField = (field: DynamicCustomField) => {
    setEditingField(field);
    setFieldDialog(true);
  };

  const handleSaveField = async (values: Partial<DynamicCustomField>, id?: string) => {
    // errors go back to the dialog, which shows the server's reason next to the form
    if (id) {
      await dynamicCustomFieldsService.updateDynamicCustomField(tenantId, id, values);
      toast({ title: 'Field saved' });
    } else {
      await dynamicCustomFieldsService.createDynamicCustomField(tenantId, values as Omit<DynamicCustomField, 'id' | 'tenantId' | 'createdAt' | 'updatedAt' | 'createdBy'>);
      toast({ title: 'Field created' });
    }
    await loadData();
  };

  // Moving a field one place up or down saves the whole order.
  const handleMoveField = async (field: DynamicCustomField, direction: -1 | 1) => {
    const index = dynamicFields.findIndex((f) => f.id === field.id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= dynamicFields.length) return;
    const next = [...dynamicFields];
    [next[index], next[target]] = [next[target], next[index]];
    setMovingId(field.id);
    setDynamicFields(next.map((f, i) => ({ ...f, displayOrder: i + 1 })));
    try {
      await dynamicCustomFieldsService.reorderDynamicCustomFields(tenantId, next.map((f) => f.id));
    } catch (error) {
      toast({ title: "Couldn't change the order", description: error instanceof Error ? error.message : 'Try again.', variant: 'destructive' });
      await loadData();
    } finally {
      setMovingId(null);
    }
  };

  // Deleting removes the values tickets hold, so the person sees how many first and can switch the field off instead.
  const askDeleteField = async (field: DynamicCustomField) => {
    setDeleteTarget(field);
    setDeleteUsage(null);
    try {
      const usage = await dynamicCustomFieldsService.getFieldUsageAnalytics(tenantId, field.id);
      setDeleteUsage(usage[0]?.usageCount ?? 0);
    } catch {
      setDeleteUsage(null);
    }
  };

  const handleDeleteField = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const { valuesRemoved } = await dynamicCustomFieldsService.deleteDynamicCustomField(tenantId, deleteTarget.id);
      toast({ title: 'Field deleted', description: valuesRemoved > 0 ? `${valuesRemoved} saved value${valuesRemoved === 1 ? ' was' : 's were'} removed from tickets.` : undefined });
      setDeleteTarget(null);
      await loadData();
    } catch (error) {
      toast({ title: "Couldn't delete the field", description: error instanceof Error ? error.message : 'Try again.', variant: 'destructive' });
    } finally {
      setDeleting(false);
    }
  };

  const handleTurnOff = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await dynamicCustomFieldsService.updateDynamicCustomField(tenantId, deleteTarget.id, { isActive: false });
      toast({ title: 'Field turned off', description: 'It no longer shows on tickets. Saved values are kept.' });
      setDeleteTarget(null);
      await loadData();
    } catch (error) {
      toast({ title: "Couldn't turn the field off", description: error instanceof Error ? error.message : 'Try again.', variant: 'destructive' });
    } finally {
      setDeleting(false);
    }
  };

  // Template Management
  const handleApplyTemplate = async (templateId: string) => {
    try {
      const { created, skipped } = await dynamicCustomFieldsService.applyFieldTemplate(tenantId, templateId);
      toast({
        title: created.length > 0 ? 'Template applied' : 'Nothing to add',
        description:
          created.length > 0
            ? `Created ${created.length} field${created.length === 1 ? '' : 's'}${skipped.length ? `, skipped ${skipped.length} that already exist` : ''}.`
            : 'All fields of this template already exist.'
      });
      await loadData();
    } catch (error) {
      console.error('Error applying template:', error);
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to apply template",
        variant: "destructive"
      });
    }
  };

  // JSON Import/Export
  const resetImport = () => {
    setImportDoc(null);
    setImportFileName('');
    setImportPreview(null);
    setImportError(null);
    setImportMode('skip');
  };

  const handleImportFile = async (file: File | null) => {
    setImportPreview(null);
    setImportError(null);
    setImportDoc(null);
    setImportFileName(file?.name || '');
    if (!file) return;
    try {
      let fields: unknown;
      if (/\.(xlsx|xlsm|csv|tsv)$/i.test(file.name)) {
        // Spreadsheet: Name, Type, Category, Required, Options, Description columns (the Export Excel layout).
        const parsedFile = await parseFile(file);
        const sheet = parsedFile.sheets[0];
        const result = sheetToFieldDocs(sheet);
        if (result.fields.length === 0) throw new Error(result.problems[0] || 'The sheet has no fields.');
        if (result.problems.length > 0) toast({ title: 'Some rows were skipped', description: result.problems.slice(0, 3).join(' '), variant: 'destructive' });
        fields = result.fields;
      } else {
        const parsed = JSON.parse(await file.text());
        fields = Array.isArray(parsed) ? parsed : parsed?.fields;
      }
      if (!Array.isArray(fields) || fields.length === 0) throw new Error('The file has no "fields" list.');
      setImportDoc({ fields });
      setImportBusy(true);
      setImportPreview(await dynamicCustomFieldsService.importFieldsJson(tenantId, { fields }, { mode: importMode, dryRun: true }));
    } catch (error) {
      setImportError(error instanceof SyntaxError ? 'That file is not valid JSON.' : error instanceof Error ? error.message : 'The file could not be read.');
    } finally {
      setImportBusy(false);
    }
  };

  const refreshPreview = async (mode: 'skip' | 'update') => {
    setImportMode(mode);
    if (!importDoc) return;
    setImportBusy(true);
    try {
      setImportPreview(await dynamicCustomFieldsService.importFieldsJson(tenantId, importDoc, { mode, dryRun: true }));
    } catch (error) {
      setImportError(error instanceof Error ? error.message : 'Preview failed');
    } finally {
      setImportBusy(false);
    }
  };

  const handleImport = async () => {
    if (!importDoc) return;
    setImportBusy(true);
    try {
      const result = await dynamicCustomFieldsService.importFieldsJson(tenantId, importDoc, { mode: importMode });
      toast({
        title: result.errors.length ? 'Imported with problems' : 'Import complete',
        description: `Created ${result.fieldsCreated}, updated ${result.fieldsUpdated}, skipped ${result.skipped.length}${result.errors.length ? `, ${result.errors.length} invalid` : ''}.`,
        variant: result.errors.length ? 'destructive' : undefined
      });
      setImportDialog(false);
      resetImport();
      await loadData();
    } catch (error) {
      setImportError(error instanceof Error ? error.message : 'Import failed');
    } finally {
      setImportBusy(false);
    }
  };

  const handleExportSheet = async (format: 'xlsx' | 'csv') => {
    try {
      const blob = await dynamicCustomFieldsService.exportFieldsJson(tenantId);
      const doc = JSON.parse(await blob.text());
      const { columns, rows } = fieldDocsToSheet(Array.isArray(doc) ? doc : doc.fields || []);
      downloadTable('custom-fields', format, columns, rows, 'Custom fields');
      toast({ title: 'Exported', description: `Custom fields saved as custom-fields.${format}` });
    } catch (error) {
      toast({ title: 'Export failed', description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
    }
  };

  const handleExport = async () => {
    try {
      const blob = await dynamicCustomFieldsService.exportFieldsJson(tenantId);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.style.display = 'none';
      a.href = url;
      a.download = 'custom-fields.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
      toast({ title: 'Exported', description: 'Custom fields saved as custom-fields.json' });
    } catch (error) {
      console.error('Error exporting fields:', error);
      toast({
        title: 'Export failed',
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive'
      });
    }
  };

  // Helper functions
  const getDataSourceIcon = (type: string) => {
    switch (type) {
      case 'api': return <Globe className="h-4 w-4" />;
      case 'database': return <Database className="h-4 w-4" />;
      case 'file': return <FileSpreadsheet className="h-4 w-4" />;
      case 'webhook': return <Link className="h-4 w-4" />;
      default: return <Database className="h-4 w-4" />;
    }
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'success': return <CheckCircle className="h-4 w-4 text-green-500" />;
      case 'error': return <AlertCircle className="h-4 w-4 text-red-500" />;
      case 'syncing': return <RefreshCw className="h-4 w-4 text-blue-500 animate-spin" />;
      default: return <Clock className="h-4 w-4 text-muted-foreground" />;
    }
  };

  const formatLastSync = (lastSync?: string) => {
    if (!lastSync) return 'Never';
    const date = new Date(lastSync);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffMins < 1440) return `${Math.floor(diffMins / 60)}h ago`;
    return `${Math.floor(diffMins / 1440)}d ago`;
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center space-x-2">
            <Zap className="h-5 w-5" />
            <span>Custom fields</span>
          </CardTitle>
          <CardDescription>
            Create fields, start from a template, or move a set of fields to another organization with JSON import and export.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <TabsList className="grid w-full grid-cols-4">
              <TabsTrigger value="fields">Fields</TabsTrigger>
              <TabsTrigger value="datasources">Data sources</TabsTrigger>
              <TabsTrigger value="templates">Templates</TabsTrigger>
              <TabsTrigger value="analytics">Analytics</TabsTrigger>
            </TabsList>

            {/* Fields Tab */}
            <TabsContent value="fields" className="space-y-4">
              <div className="flex flex-wrap justify-between items-center gap-3">
                <div className="flex flex-wrap gap-2">
                  <Button onClick={handleCreateField}>
                    <Plus className="h-4 w-4 mr-2" />
                    Create field
                  </Button>
                  <Button variant="outline" onClick={() => setDataSourceDialog(true)}>
                    <Database className="h-4 w-4 mr-2" />
                    Add data source
                  </Button>
                  <Button variant="outline" onClick={() => { resetImport(); setImportDialog(true); }}>
                    <Upload className="h-4 w-4 mr-2" />
                    Import
                  </Button>
                  <Button variant="outline" onClick={handleExport} disabled={dynamicFields.length === 0}>
                    <Download className="h-4 w-4 mr-2" />
                    Export JSON
                  </Button>
                  <Button variant="outline" onClick={() => handleExportSheet('xlsx')} disabled={dynamicFields.length === 0}>
                    <Download className="h-4 w-4 mr-2" />
                    Export Excel
                  </Button>
                </div>
                <Badge variant="secondary">
                  {dynamicFields.length} {dynamicFields.length === 1 ? 'field' : 'fields'}
                </Badge>
              </div>

              <div className="overflow-x-auto">
              <Table className="min-w-[46rem]">
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Shown in</TableHead>
                    <TableHead>Data source</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {dynamicFields.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                        No custom fields yet. Choose Create field to add one, or start from the Templates tab.
                      </TableCell>
                    </TableRow>
                  )}
                  {dynamicFields.map((field, index) => (
                    <TableRow key={field.id} className={field.isActive === false ? 'opacity-70' : undefined}>
                      <TableCell className="max-w-[16rem]">
                        <div className="break-words font-medium">{field.name}</div>
                        {field.description && <div className="break-words text-sm text-muted-foreground">{field.description}</div>}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="whitespace-normal">{fieldTypeLabel(field.fieldType)}</Badge>
                      </TableCell>
                      <TableCell>{field.category || <span className="text-muted-foreground">All categories</span>}</TableCell>
                      <TableCell>
                        {field.dataSourceId ? (
                          <div className="flex items-center space-x-1">
                            {getDataSourceIcon(dataSources.find(ds => ds.id === field.dataSourceId)?.type || 'api')}
                            <span className="text-sm">
                              {dataSources.find(ds => ds.id === field.dataSourceId)?.name || 'Unknown'}
                            </span>
                          </div>
                        ) : (
                          <span className="text-sm text-muted-foreground">Fixed options</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {field.isRequired ? (
                            <Badge variant="default" className="bg-red-100 text-red-800 hover:bg-red-100">Required</Badge>
                          ) : (
                            <Badge variant="secondary">Optional</Badge>
                          )}
                          {field.isActive === false && <Badge variant="outline">Turned off</Badge>}
                          {field.staffOnly && <Badge variant="outline">Staff only</Badge>}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="icon" className="h-11 w-11" aria-label={`Move ${field.name} up`} disabled={index === 0 || movingId !== null} onClick={() => handleMoveField(field, -1)}>
                            <ArrowUp className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="icon" className="h-11 w-11" aria-label={`Move ${field.name} down`} disabled={index === dynamicFields.length - 1 || movingId !== null} onClick={() => handleMoveField(field, 1)}>
                            <ArrowDown className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="icon" className="h-11 w-11" aria-label={`Edit ${field.name}`} onClick={() => handleEditField(field)}>
                            <Edit className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="icon" className="h-11 w-11 text-destructive hover:text-destructive" aria-label={`Delete ${field.name}`} onClick={() => askDeleteField(field)}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              </div>
            </TabsContent>

            {/* Data Sources Tab */}
            <TabsContent value="datasources" className="space-y-4">
              <div className="flex justify-between items-center">
                <Button onClick={handleCreateDataSource}>
                  <Plus className="h-4 w-4 mr-2" />
                  Add data source
                </Button>
                <div className="space-x-2">
                  <Badge variant="secondary">
                    {dataSources.length} data sources configured
                  </Badge>
                  <Badge variant="outline" className="bg-blue-50">
                    Debug: Array Length = {dataSources.length}
                  </Badge>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {dataSources.length === 0 && (
                  <div className="col-span-full">
                    <Card className="border-dashed">
                      <CardContent className="pt-6">
                        <div className="text-center text-muted-foreground">
                          <Database className="h-12 w-12 mx-auto mb-4 opacity-50" />
                          <h3 className="text-lg font-medium mb-2">No Data Sources</h3>
                          <p className="text-sm mb-4">
                            No data sources found. Check console for loading details.
                          </p>
                          <Button onClick={handleCreateDataSource}>
                            <Plus className="h-4 w-4 mr-2" />
                            Create Your First Data Source
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  </div>
                )}
                {dataSources.map((source) => (
                  <Card key={source.id}>
                    <CardHeader className="pb-3">
                      <CardTitle className="text-base flex items-center justify-between">
                        <div className="flex items-center space-x-2">
                          {getDataSourceIcon(source.type)}
                          <span>{source.name}</span>
                        </div>
                        <div className="flex items-center space-x-1">
                          {getStatusIcon(source.syncStatus)}
                          <Switch checked={source.isActive} />
                        </div>
                      </CardTitle>
                      <CardDescription className="text-sm">
                        {source.description}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="pt-0">
                      <div className="space-y-2 text-sm">
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Type:</span>
                          <Badge variant="outline">{source.type.toUpperCase()}</Badge>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Records:</span>
                          <span>{source.dataCount.toLocaleString()}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Last Sync:</span>
                          <span>{formatLastSync(source.lastSync)}</span>
                        </div>
                      </div>
                      
                      <div className="flex space-x-1 mt-4">
                        <Button variant="outline" size="sm" onClick={() => handleEditDataSource(source)}>
                          <Settings className="h-3 w-3" />
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => handleSyncDataSource(source.id)} aria-label={`Sync ${source.name}`} title={source.type === 'file' ? 'Upload a new file from Edit to refresh this source' : source.type === 'webhook' ? 'This source is refreshed by pushes to its endpoint' : 'Fetch now and refresh the cached options'} disabled={source.type === 'file' || source.type === 'webhook'}>
                          <RefreshCw className="h-3 w-3" />
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => handleDeleteDataSource(source.id)}>
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </TabsContent>

            {/* Templates Tab */}
            <TabsContent value="templates" className="space-y-4">
              <div className="flex justify-between items-center">
                <div className="space-y-1">
                  <h3 className="text-lg font-medium">Field Templates</h3>
                  <p className="text-sm text-muted-foreground">
                    Pre-configured field sets for common use cases
                  </p>
                </div>
                <Badge variant="secondary">
                  {fieldTemplates.length} templates available
                </Badge>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {fieldTemplates.map((template) => (
                  <Card key={template.id}>
                    <CardHeader>
                      <CardTitle className="text-base">{template.name}</CardTitle>
                      <CardDescription>{template.description}</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <div className="space-y-3">
                        <div className="flex justify-between text-sm">
                          <span className="text-muted-foreground">Fields:</span>
                          <span>{template.fields.length}</span>
                        </div>
                        <div className="flex justify-between text-sm">
                          <span className="text-muted-foreground">Category:</span>
                          <Badge variant="outline">{template.category}</Badge>
                        </div>
                        <div className="flex justify-between text-sm">
                          <span className="text-muted-foreground">Already added:</span>
                          <span>{template.alreadyApplied} of {template.fields.length}</span>
                        </div>
                        
                        <Button 
                          variant="outline" 
                          size="sm" 
                          className="w-full"
                          onClick={() => handleApplyTemplate(template.id)}
                          disabled={template.alreadyApplied >= template.fields.length}
                        >
                          Apply Template
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </TabsContent>

            {/* Analytics Tab */}
            <TabsContent value="analytics" className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base flex items-center space-x-2">
                      <TrendingUp className="h-4 w-4" />
                      <span>Field Usage</span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold">{dynamicFields.length}</div>
                    <p className="text-sm text-muted-foreground">Active Fields</p>
                  </CardContent>
                </Card>
                
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base flex items-center space-x-2">
                      <Database className="h-4 w-4" />
                      <span>Data Sources</span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold">{dataSources.filter(ds => ds.isActive).length}</div>
                    <p className="text-sm text-muted-foreground">Active Sources</p>
                  </CardContent>
                </Card>
                
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base flex items-center space-x-2">
                      <CheckCircle className="h-4 w-4" />
                      <span>Sync Status</span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold text-green-600">
                      {dataSources.filter(ds => ds.syncStatus === 'success').length}
                    </div>
                    <p className="text-sm text-muted-foreground">Healthy Sources</p>
                  </CardContent>
                </Card>
              </div>
              
              <Card>
                <CardHeader>
                  <CardTitle>Recent activity</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2 text-sm">
                    <p className="text-muted-foreground">Field analytics and usage reports will be displayed here.</p>
                    <p className="text-muted-foreground">This section shows field completion rates, most used fields, and performance metrics.</p>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      {/* Data Source Dialog */}
      <Dialog open={dataSourceDialog} onOpenChange={setDataSourceDialog}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {isEditingDataSource ? 'Edit Data Source' : 'Create Data Source'}
            </DialogTitle>
            <DialogDescription>
              Configure external data source for dynamic field options
            </DialogDescription>
          </DialogHeader>
          
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="ds-name">Name</Label>
                <Input
                  id="ds-name"
                  value={currentDataSource.name || ''}
                  onChange={(e) => setCurrentDataSource(prev => ({ ...prev, name: e.target.value }))}
                  placeholder="Customer database"
                />
              </div>
              
              <div className="space-y-2">
                <Label htmlFor="ds-type">Type</Label>
                <Select 
                  value={currentDataSource.type} 
                  disabled={isEditingDataSource}
                  onValueChange={(value) => setCurrentDataSource(prev => ({ ...prev, type: value as any, configuration: {} }))}
                >
                  <SelectTrigger id="ds-type" className="min-h-[44px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="api">REST API</SelectItem>
                    <SelectItem value="database">Database (read-only SELECT)</SelectItem>
                    <SelectItem value="file">File upload (CSV or JSON)</SelectItem>
                    <SelectItem value="webhook">Webhook (pushed options)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="ds-description">Description</Label>
              <Textarea
                id="ds-description"
                value={currentDataSource.description || ''}
                onChange={(e) => setCurrentDataSource(prev => ({ ...prev, description: e.target.value }))}
                placeholder="Brief description of the data source"
              />
            </div>

            {currentDataSource.type === 'api' && (
              <div className="space-y-4 p-4 border rounded-lg">
                <h4 className="font-medium">API Configuration</h4>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>API URL</Label>
                    <Input
                      value={currentDataSource.configuration?.url || ''}
                      onChange={(e) => setCurrentDataSource(prev => ({
                        ...prev,
                        configuration: { ...prev.configuration, url: e.target.value }
                      }))}
                      placeholder="https://api.example.com/data"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Method</Label>
                    <Select
                      value={currentDataSource.configuration?.method || 'GET'}
                      onValueChange={(value) => setCurrentDataSource(prev => ({
                        ...prev,
                        configuration: { ...prev.configuration, method: value as 'GET' | 'POST' }
                      }))}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="GET">GET</SelectItem>
                        <SelectItem value="POST">POST</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                
                {/* Authentication Configuration */}
                <div className="space-y-4 p-4 border rounded-lg bg-muted/40">
                  <h5 className="font-medium text-blue-900">🔐 Authentication & Security</h5>
                  <div className="space-y-2">
                    <Label>Authentication</Label>
                    <Select
                      value={currentDataSource.configuration?.auth_type || 'none'}
                      onValueChange={(value) => setCurrentDataSource(prev => ({
                        ...prev,
                        configuration: { 
                          ...prev.configuration,
                          auth_type: value as DataSourceConfig['auth_type'],
                          enhanced_auth_config: {}// Reset auth config when type changes
                        }
                      }))}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">None</SelectItem>
                        <SelectItem value="bearer">Bearer token</SelectItem>
                        <SelectItem value="apikey">API Key</SelectItem>
                        <SelectItem value="basic">Username and password</SelectItem>
                        <SelectItem value="oauth2">OAuth2</SelectItem>
                        <SelectItem value="jwt">JWT Token</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Bearer token Configuration */}
                  {currentDataSource.configuration?.auth_type === 'bearer' && (
                    <div className="space-y-3 p-3 bg-blue-50 rounded border">
                      <h6 className="text-sm font-medium text-blue-800">Bearer token Settings</h6>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-2">
                          <Label className="text-xs">Token</Label>
                          <Input
                            type="password"
                            value={currentDataSource.configuration?.enhanced_auth_config?.bearer?.token || ''}
                            onChange={(e) => setCurrentDataSource(prev => ({
                              ...prev,
                              configuration: {
                                ...prev.configuration,
                                enhanced_auth_config: {
                                  ...prev.configuration?.enhanced_auth_config,
                                  bearer: {
                                    ...prev.configuration?.enhanced_auth_config?.bearer,
                                    token: e.target.value
                                  }
                                }
                              }
                            }))}
                            placeholder="your-bearer-token"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label className="text-xs">Header name</Label>
                          <Input
                            value={currentDataSource.configuration?.enhanced_auth_config?.bearer?.header_name || 'Authorization'}
                            onChange={(e) => setCurrentDataSource(prev => ({
                              ...prev,
                              configuration: {
                                ...prev.configuration,
                                enhanced_auth_config: {
                                  ...prev.configuration?.enhanced_auth_config,
                                  bearer: {
                                    ...prev.configuration?.enhanced_auth_config?.bearer,
                                    header_name: e.target.value
                                  }
                                }
                              }
                            }))}
                            placeholder="Authorization"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* API Key Configuration */}
                  {currentDataSource.configuration?.auth_type === 'apikey' && (
                    <div className="space-y-3 p-3 bg-green-50 rounded border">
                      <h6 className="text-sm font-medium text-green-800">API Key Settings</h6>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-2">
                          <Label className="text-xs">Key name</Label>
                          <Input
                            value={currentDataSource.configuration?.enhanced_auth_config?.apikey?.key || ''}
                            onChange={(e) => setCurrentDataSource(prev => ({
                              ...prev,
                              configuration: {
                                ...prev.configuration,
                                enhanced_auth_config: {
                                  ...prev.configuration?.enhanced_auth_config,
                                  apikey: {
                                    ...prev.configuration?.enhanced_auth_config?.apikey,
                                    key: e.target.value
                                  }
                                }
                              }
                            }))}
                            placeholder="X-API-Key"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label className="text-xs">API key</Label>
                          <Input
                            type="password"
                            value={currentDataSource.configuration?.enhanced_auth_config?.apikey?.value || ''}
                            onChange={(e) => setCurrentDataSource(prev => ({
                              ...prev,
                              configuration: {
                                ...prev.configuration,
                                enhanced_auth_config: {
                                  ...prev.configuration?.enhanced_auth_config,
                                  apikey: {
                                    ...prev.configuration?.enhanced_auth_config?.apikey,
                                    value: e.target.value
                                  }
                                }
                              }
                            }))}
                            placeholder="your-api-key"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Username and password Configuration */}
                  {currentDataSource.configuration?.auth_type === 'basic' && (
                    <div className="space-y-3 p-3 bg-yellow-50 rounded border">
                      <h6 className="text-sm font-medium text-yellow-800">Username and passwordentication</h6>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-2">
                          <Label className="text-xs">Username</Label>
                          <Input
                            value={currentDataSource.configuration?.enhanced_auth_config?.basic?.username || ''}
                            onChange={(e) => setCurrentDataSource(prev => ({
                              ...prev,
                              configuration: {
                                ...prev.configuration,
                                enhanced_auth_config: {
                                  ...prev.configuration?.enhanced_auth_config,
                                  basic: {
                                    ...prev.configuration?.enhanced_auth_config?.basic,
                                    username: e.target.value
                                  }
                                }
                              }
                            }))}
                            placeholder="admin"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label className="text-xs">Password</Label>
                          <Input
                            type="password"
                            value={currentDataSource.configuration?.enhanced_auth_config?.basic?.password || ''}
                            onChange={(e) => setCurrentDataSource(prev => ({
                              ...prev,
                              configuration: {
                                ...prev.configuration,
                                enhanced_auth_config: {
                                  ...prev.configuration?.enhanced_auth_config,
                                  basic: {
                                    ...prev.configuration?.enhanced_auth_config?.basic,
                                    password: e.target.value
                                  }
                                }
                              }
                            }))}
                            placeholder="password"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* OAuth2 Configuration */}
                  {currentDataSource.configuration?.auth_type === 'oauth2' && (
                    <div className="space-y-3 p-3 bg-purple-50 rounded border">
                      <h6 className="text-sm font-medium text-purple-800">OAuth2 Settings</h6>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-2">
                          <Label className="text-xs">Client ID</Label>
                          <Input
                            value={currentDataSource.configuration?.enhanced_auth_config?.oauth2?.client_id || ''}
                            onChange={(e) => setCurrentDataSource(prev => ({
                              ...prev,
                              configuration: {
                                ...prev.configuration,
                                enhanced_auth_config: {
                                  ...prev.configuration?.enhanced_auth_config,
                                  oauth2: {
                                    ...prev.configuration?.enhanced_auth_config?.oauth2,
                                    client_id: e.target.value
                                  }
                                }
                              }
                            }))}
                            placeholder="your-client-id"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label className="text-xs">Client secret</Label>
                          <Input
                            type="password"
                            value={currentDataSource.configuration?.enhanced_auth_config?.oauth2?.client_secret || ''}
                            onChange={(e) => setCurrentDataSource(prev => ({
                              ...prev,
                              configuration: {
                                ...prev.configuration,
                                enhanced_auth_config: {
                                  ...prev.configuration?.enhanced_auth_config,
                                  oauth2: {
                                    ...prev.configuration?.enhanced_auth_config?.oauth2,
                                    client_secret: e.target.value
                                  }
                                }
                              }
                            }))}
                            placeholder="your-client-secret"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label className="text-xs">Auth URL</Label>
                          <Input
                            value={currentDataSource.configuration?.enhanced_auth_config?.oauth2?.auth_url || ''}
                            onChange={(e) => setCurrentDataSource(prev => ({
                              ...prev,
                              configuration: {
                                ...prev.configuration,
                                enhanced_auth_config: {
                                  ...prev.configuration?.enhanced_auth_config,
                                  oauth2: {
                                    ...prev.configuration?.enhanced_auth_config?.oauth2,
                                    auth_url: e.target.value
                                  }
                                }
                              }
                            }))}
                            placeholder="https://api.example.com/oauth/authorize"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label className="text-xs">Token URL</Label>
                          <Input
                            value={currentDataSource.configuration?.enhanced_auth_config?.oauth2?.token_url || ''}
                            onChange={(e) => setCurrentDataSource(prev => ({
                              ...prev,
                              configuration: {
                                ...prev.configuration,
                                enhanced_auth_config: {
                                  ...prev.configuration?.enhanced_auth_config,
                                  oauth2: {
                                    ...prev.configuration?.enhanced_auth_config?.oauth2,
                                    token_url: e.target.value
                                  }
                                }
                              }
                            }))}
                            placeholder="https://api.example.com/oauth/token"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* JWT Configuration */}
                  {currentDataSource.configuration?.auth_type === 'jwt' && (
                    <div className="space-y-3 p-3 bg-indigo-50 rounded border">
                      <h6 className="text-sm font-medium text-indigo-800">JWT Token Settings</h6>
                      <div className="space-y-2">
                        <Label className="text-xs">JWT Token</Label>
                        <Textarea
                          value={currentDataSource.configuration?.enhanced_auth_config?.jwt?.token || ''}
                          onChange={(e) => setCurrentDataSource(prev => ({
                            ...prev,
                            configuration: {
                              ...prev.configuration,
                              enhanced_auth_config: {
                                ...prev.configuration?.enhanced_auth_config,
                                jwt: {
                                  ...prev.configuration?.enhanced_auth_config?.jwt,
                                  token: e.target.value
                                }
                              }
                            }
                          }))}
                          placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                          rows={3}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* SSL Configuration */}
                <div className="space-y-4 p-4 border rounded-lg bg-muted/40">
                  <div className="flex items-center justify-between">
                    <h5 className="font-medium text-green-900">🔒 SSL/TLS Security</h5>
                    <Switch
                      checked={currentDataSource.configuration?.ssl_config?.verify_ssl || false}
                      onCheckedChange={(checked) => setCurrentDataSource(prev => ({
                        ...prev,
                        configuration: {
                          ...prev.configuration,
                          ssl_config: {
                            ...prev.configuration?.ssl_config,
                            verify_ssl: checked
                          }
                        }
                      }))}
                    />
                  </div>
                  
                  {currentDataSource.configuration?.ssl_config?.verify_ssl && (
                    <div className="space-y-3 p-3 bg-green-50 rounded border">
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-2">
                          <Label className="text-xs">SSL certificate path</Label>
                          <Input
                            value={currentDataSource.configuration?.ssl_config?.ssl_cert_path || ''}
                            onChange={(e) => setCurrentDataSource(prev => ({
                              ...prev,
                              configuration: {
                                ...prev.configuration,
                                ssl_config: {
                                  ...prev.configuration?.ssl_config,
                                  ssl_cert_path: e.target.value
                                }
                              }
                            }))}
                            placeholder="/path/to/client.crt"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label className="text-xs">SSL key path</Label>
                          <Input
                            value={currentDataSource.configuration?.ssl_config?.ssl_key_path || ''}
                            onChange={(e) => setCurrentDataSource(prev => ({
                              ...prev,
                              configuration: {
                                ...prev.configuration,
                                ssl_config: {
                                  ...prev.configuration?.ssl_config,
                                  ssl_key_path: e.target.value
                                }
                              }
                            }))}
                            placeholder="/path/to/client.key"
                          />
                        </div>
                        <div className="space-y-2 col-span-2">
                          <Label className="text-xs">CA certificate path</Label>
                          <Input
                            value={currentDataSource.configuration?.ssl_config?.ca_cert_path || ''}
                            onChange={(e) => setCurrentDataSource(prev => ({
                              ...prev,
                              configuration: {
                                ...prev.configuration,
                                ssl_config: {
                                  ...prev.configuration?.ssl_config,
                                  ca_cert_path: e.target.value
                                }
                              }
                            }))}
                            placeholder="/path/to/ca.crt"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
                
                <div className="space-y-2">
                  <Label>Where the list is in the response</Label>
                  <Input
                    value={currentDataSource.configuration?.data_path || ''}
                    onChange={(e) => setCurrentDataSource(prev => ({
                      ...prev,
                      configuration: { ...prev.configuration, data_path: e.target.value }
                    }))}
                    placeholder="data.items"
                  />
                </div>
              </div>
            )}

            {currentDataSource.type && currentDataSource.type !== 'api' && (
              <DataSourceTypeFields
                source={currentDataSource}
                onConfigChange={patchConfig}
                editing={isEditingDataSource}
                capabilities={capabilities}
                capabilitiesError={capabilitiesError}
                pendingFile={pendingFile}
                onPendingFile={(file) => { setPendingFile(file); setDataSourceDirty(true); }}
                onRotateSecret={handleRotateSecret}
                rotating={rotatingSecret}
              />
            )}
          </div>

          <DialogFooter>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setDataSourceDialog(false)}>
                Cancel
              </Button>
              <Button
                variant="outline"
                onClick={handleTestDataSource}
                disabled={testingDataSource || (currentDataSource.type === 'file' && !currentDataSource.id) || (currentDataSource.type === 'webhook' && !currentDataSource.id)}
              >
                {testingDataSource ? (
                  <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <TestTube className="h-4 w-4 mr-2" />
                )}
                {currentDataSource.type === 'file' || currentDataSource.type === 'webhook' ? 'Check options' : 'Test connection'}
              </Button>
              <Button onClick={handleSaveDataSource} disabled={savingDataSource}>
                {savingDataSource && <RefreshCw className="h-4 w-4 mr-2 animate-spin" />}
                {savingDataSource ? 'Saving…' : 'Save data source'}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Webhook signing secret: shown once */}
      <Dialog open={!!revealedSecret} onOpenChange={(open) => { if (!open) setRevealedSecret(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Signing secret for {revealedSecret?.name}</DialogTitle>
            <DialogDescription>Copy it now. For security it is shown only this once; rotate it if you lose it.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="ds-secret">Secret</Label>
              <Input id="ds-secret" readOnly value={revealedSecret?.secret || ''} className="min-h-[44px] font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ds-secret-url">Endpoint</Label>
              <Input id="ds-secret-url" readOnly value={webhookUrl(revealedSecret?.endpoint)} className="min-h-[44px] font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
            </div>
            <Alert>
              <AlertTitle>Sign every push</AlertTitle>
              <AlertDescription>
                Send <span className="font-mono">X-Webhook-Timestamp</span> and <span className="font-mono">X-Webhook-Signature: sha256=HMAC_SHA256(timestamp + "." + body)</span> using this secret.
              </AlertDescription>
            </Alert>
          </div>
          <DialogFooter>
            <Button className="min-h-[44px]" onClick={async () => { try { await navigator.clipboard.writeText(revealedSecret?.secret || ''); toast({ title: 'Secret copied' }); } catch { /* select and copy manually */ } }}>
              Copy secret
            </Button>
            <Button variant="outline" className="min-h-[44px]" onClick={() => setRevealedSecret(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create / edit a field */}
      <CustomFieldDialog
        open={fieldDialog}
        onOpenChange={setFieldDialog}
        field={editingField}
        nextOrder={dynamicFields.length + 1}
        dataSources={dataSources}
        categories={categories}
        onSave={handleSaveField}
        onDirtyChange={setFieldDirty}
      />

      {/* Delete a field: shows what is lost and offers to turn the field off instead */}
      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteUsage === null
                ? 'This removes the field and everything saved in it on tickets. It cannot be undone.'
                : deleteUsage === 0
                  ? 'No ticket has a value for this field. This removes the field and cannot be undone.'
                  : `${deleteUsage} ticket${deleteUsage === 1 ? ' has' : 's have'} a value in this field. Deleting it removes those values for good. To hide the field and keep the values, turn it off instead.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:gap-2">
            <AlertDialogCancel className="min-h-11" disabled={deleting}>Keep field</AlertDialogCancel>
            {deleteTarget?.isActive !== false && (
              <Button variant="outline" className="min-h-11" disabled={deleting} onClick={handleTurnOff}>Turn off instead</Button>
            )}
            <Button variant="destructive" className="min-h-11" disabled={deleting} onClick={handleDeleteField}>
              {deleting ? 'Deleting…' : 'Delete field'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* JSON Import Dialog */}
      <Dialog open={importDialog} onOpenChange={(open) => { setImportDialog(open); if (!open) resetImport(); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Import fields</DialogTitle>
            <DialogDescription>
              Choose a JSON file from Export JSON, or an Excel or CSV sheet with the columns Name, Type, Category, Required, Options and Description (Export Excel gives you the layout). Existing fields are kept unless you choose to update them.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="import-json-file">JSON, Excel or CSV file</Label>
              <Input
                id="import-json-file"
                type="file"
                accept=".json,.xlsx,.xlsm,.csv,application/json"
                className="h-11"
                onChange={(e) => handleImportFile(e.target.files?.[0] || null)}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="import-mode">Fields that already exist</Label>
              <Select value={importMode} onValueChange={(v) => refreshPreview(v as 'skip' | 'update')}>
                <SelectTrigger id="import-mode" className="h-11">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="skip">Keep them as they are</SelectItem>
                  <SelectItem value="update">Update them from the file</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div role="status" aria-live="polite" className="min-h-6 text-sm">
              {importBusy && <span className="text-muted-foreground">Checking {importFileName || 'file'}…</span>}
              {importError && <p className="text-destructive">{importError}</p>}
              {importPreview && !importBusy && (
                <div className="space-y-2">
                  <p>
                    This would create <strong>{importPreview.fieldsCreated}</strong>, update <strong>{importPreview.fieldsUpdated}</strong> and skip{' '}
                    <strong>{importPreview.skipped.length}</strong> field{importPreview.skipped.length === 1 ? '' : 's'}.
                  </p>
                  {importPreview.errors.length > 0 && (
                    <div className="text-destructive">
                      <p className="font-medium">{importPreview.errors.length} field{importPreview.errors.length === 1 ? ' is' : 's are'} invalid and will be left out:</p>
                      <ul className="list-disc pl-5">
                        {importPreview.errors.slice(0, 5).map((message) => (
                          <li key={message}>{message}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" className="min-h-11" onClick={() => setImportDialog(false)}>
              Cancel
            </Button>
            <Button
              className="min-h-11"
              onClick={handleImport}
              disabled={importBusy || !importPreview || importPreview.fieldsCreated + importPreview.fieldsUpdated === 0}
            >
              <Upload className="h-4 w-4 mr-2" />
              Import fields
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <UnsavedChangesDialog
        open={showDataSourcePrompt}
        onConfirm={confirmDataSourceNav}
        onCancel={cancelDataSourceNav}
      />
      <UnsavedChangesDialog
        open={showFieldPrompt}
        onConfirm={confirmFieldNav}
        onCancel={cancelFieldNav}
      />
      {confirmDialog}
    </div>
  );
};

export default EnhancedCustomFieldsManager;
