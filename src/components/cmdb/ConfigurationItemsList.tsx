import { useConfirm } from '@/components/common/ConfirmDialog';
import { useTickets } from '@/contexts/TicketContext';
import React, { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { cmdbService } from "@/services/CMDBService";
import { ImportExportButtons } from '@/components/data-import/ImportExportButtons';
import { ListToolbar, FilterSelect, ListPagination, ListEmptyState, SortableHead, type FilterChip } from '@/components/list';
import { useUrlListState } from '@/hooks/useUrlListState';
import type { ListStateOptions } from '@/lib/list-state';
import { 
  Plus, 
  Search, 
  Filter, 
  Edit, 
  Trash2, 
  Server, 
  Database, 
  Cloud,
  Network,
  Globe,
  Settings,
  RefreshCw
} from 'lucide-react';
import { getErrorMessage } from '@/lib/form-errors';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { isValidEmail, focusFirstInvalidSoon } from '@/lib/validation';

interface ConfigurationItem {
  id: string;
  name: string;
  type: string;
  environment: string;
  lifecycle_status: string;
  owner: string;
  support_contacts: string[];
  azure_resource_id?: string;
  attributes: any;
  created_at: string;
  updated_at: string;
  last_sync_at?: string;
}

const CI_TYPE_LABELS: Record<string, string> = {
  virtual_machine: 'Virtual machine', database: 'Database', web_app: 'Web application', storage_account: 'Storage account',
  network: 'Network', service: 'Service', application: 'Application', server: 'Server', laptop: 'Laptop',
};
const ciTypeLabel = (type: string) => CI_TYPE_LABELS[type] ?? type.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const CI_ENVIRONMENTS = ['production', 'staging', 'development', 'testing', 'qa'].map((value) => ({ value, label: value === 'qa' ? 'QA' : value.charAt(0).toUpperCase() + value.slice(1) }));
const CI_STATUSES = ['active', 'inactive', 'maintenance', 'decommissioned'].map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) }));
// Sits on a page with tabs (?tab=...), so its parameters are prefixed
const LIST_OPTIONS: ListStateOptions = {
  prefix: 'ci',
  filters: { type: {}, env: {}, status: {} },
  sorts: ['name', 'type', 'environment', 'status', 'created_at'],
  defaultSort: 'name',
  defaultDir: 'asc',
  defaultSize: 25,
};

export const ConfigurationItemsList: React.FC = () => {
  const { confirm: confirmAction, confirmDialog } = useConfirm();
  const { getUsers } = useTickets();
  const people = getUsers();
  // Items from imports and seeds store the owner as a user id: show the person's name, never the id
  const ownerLabel = (value: string) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value || '')) return value;
    return people.find((u) => u.id === value)?.name || 'Unknown person';
  };
  const { toast } = useToast();
  const { user, tenantId } = useAuth();
  const [cis, setCis] = useState<ConfigurationItem[]>([]);
  
    // State change monitoring
  useEffect(() => {
    // Silent monitoring for production
  }, [cis]);
  const [loading, setLoading] = useState(true);
  const list = useUrlListState(LIST_OPTIONS);
  const { state } = list;
  const [total, setTotal] = useState(0);
  const [knownTypes, setKnownTypes] = useState<string[]>([]);
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [editingCI, setEditingCI] = useState<ConfigurationItem | null>(null);
  const [creatingCI, setCreatingCI] = useState(false);
  const [ciProblems, setCiProblems] = useState<{ name?: string; attributes?: string; support_contacts?: string; owner?: string }>({});
  const [ciError, setCiError] = useState<string | null>(null);

  const [newCI, setNewCI] = useState({
    name: '',
    type: 'virtual_machine',
    environment: 'development',
    lifecycle_status: 'active',
    owner: '',
    support_contacts: '',
    attributes: '{}'
  });
  const [forceUpdate, setForceUpdate] = useState(0);

  useEffect(() => {
    if (user && tenantId) {
      loadConfigurationItems();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, tenantId, state.q, state.filters.type, state.filters.env, state.filters.status, state.sort, state.dir, state.page, state.size]);

  // The type menu lists the types this tenant really has
  useEffect(() => {
    if (!user || !tenantId) return;
    cmdbService.getCITypes().then((rows: any) => setKnownTypes((Array.isArray(rows) ? rows : []).map((r: any) => String(r.type)))).catch(() => setKnownTypes([]));
  }, [user, tenantId]);

  const loadConfigurationItems = async () => {
    try {
      setLoading(true);
      
      const response = await cmdbService.getConfigurationItems({
        type: state.filters.type || undefined,
        environment: state.filters.env || undefined,
        status: state.filters.status || undefined,
        search: state.q || undefined,
        page: state.page,
        limit: state.size,
        sort_by: state.sort,
        sort_order: state.dir === 'asc' ? 'ASC' : 'DESC',
      });
      setTotal(Number(response.pagination?.total ?? (response.data || []).length));
      
      
      // Handle the correct response structure: { data: [...], pagination: {...} }
      const items = response.data || [];
      
      // Map to expected format if needed
      const configItems: ConfigurationItem[] = items.map((item: any) => ({
        id: item.id,
        name: item.name,
        type: item.type,
        environment: item.environment || '',
        lifecycle_status: item.status || item.lifecycle_status || 'active',
        owner: item.owner || item.properties?.owner || '',
        support_contacts: item.support_contacts || item.properties?.support_contacts || [],
        azure_resource_id: item.azure_resource_id,
        attributes: item.properties || item.attributes || {},
        created_at: item.created_at,
        updated_at: item.updated_at,
        last_sync_at: item.discovered_at || item.last_sync_at || item.updated_at
      }));
      
      setCis(configItems);
    } catch (err) {
      console.error('Failed to load configuration items:', err);
      toast({
        title: "Error",
        description: "Failed to load configuration items",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const emptyCI = {
    name: '',
    type: 'virtual_machine',
    environment: 'development',
    lifecycle_status: 'active',
    owner: '',
    support_contacts: '',
    attributes: '{}'
  };

  const closeAddDialog = (open: boolean) => {
    setIsAddDialogOpen(open);
    if (!open) {
      setCiProblems({});
      setCiError(null);
    }
  };

  const handleCreateCI = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (creatingCI) return; // a second click or Enter while the first request is running
    setCiError(null);

    const problems: { name?: string; attributes?: string; support_contacts?: string; owner?: string } = {};
    if (!newCI.name.trim()) problems.name = 'Enter a name for the configuration item.';
    let properties: Record<string, unknown> = {};
    const rawAttributes = newCI.attributes.trim();
    if (rawAttributes) {
      try {
        const parsed = JSON.parse(rawAttributes);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) properties = parsed;
        else problems.attributes = 'Attributes must be a JSON object, like {"cpu": "4 cores"}.';
      } catch {
        problems.attributes = 'Attributes are not valid JSON. Check the brackets, quotes and commas, for example {"cpu": "4 cores"}.';
      }
    }
    const contacts = newCI.support_contacts.split(/[,;\s]+/).filter(Boolean);
    const badContact = contacts.find((c) => !isValidEmail(c));
    if (badContact) problems.support_contacts = `"${badContact}" is not a valid email address. Separate several with commas.`;
    setCiProblems(problems);
    if (Object.keys(problems).length > 0) {
      focusFirstInvalidSoon();
      return;
    }

    setCreatingCI(true);
    try {
      // One request. Owner and contacts are kept with the item's properties so they are not silently dropped.
      await cmdbService.createConfigurationItem({
        name: newCI.name.trim(),
        type: newCI.type,
        environment: newCI.environment,
        status: newCI.lifecycle_status,
        properties: {
          ...properties,
          ...(newCI.owner.trim() ? { owner: newCI.owner.trim() } : {}),
          ...(contacts.length ? { support_contacts: contacts } : {}),
        },
      });

      toast({
        title: "Configuration item created",
        description: `${newCI.name.trim()} was added.`,
      });

      closeAddDialog(false);
      setNewCI(emptyCI);
      await loadConfigurationItems();
    } catch (error) {
      console.error('Error creating CI:', error);
      // Shown in the dialog, next to the button, with the typed values kept
      setCiError(getErrorMessage(error, 'We could not create the configuration item. What you entered is still here. Try again.'));
    } finally {
      setCreatingCI(false);
    }
  };

  const handleDeleteCI = async (id: string) => {
    try {
      if (!user) {
        toast({
          title: "Authentication Required",
          description: "Please log in to delete configuration items",
          variant: "destructive",
        });
        return;
      }

      if (!(await confirmAction({ title: 'Delete this configuration item?', description: 'This can\'t be undone.', confirmLabel: 'Delete item', destructive: true }))) {
        return;
      }

      // Items in this list come from /api/configuration-items, so they are deleted there (the asset endpoint answers 404 for them)
      await cmdbService.deleteConfigurationItem(id);

      toast({
        title: "Success",
        description: "Configuration item deleted successfully",
      });

      loadConfigurationItems(); // Reload the list
      
    } catch (error) {
      console.error('Error deleting CI:', error);
      toast({
        title: "Error Deleting Configuration Item",
        description: getErrorMessage(error, "Failed to delete configuration item"),
        variant: "destructive",
      });
    }
  };

  const getTypeIcon = (type: string) => {
    switch (type) {
      case 'virtual_machine':
        return <Server className="h-4 w-4" />;
      case 'database':
        return <Database className="h-4 w-4" />;
      case 'web_app':
        return <Globe className="h-4 w-4" />;
      case 'storage_account':
        return <Cloud className="h-4 w-4" />;
      case 'network':
        return <Network className="h-4 w-4" />;
      default:
        return <Settings className="h-4 w-4" />;
    }
  };

  const getEnvironmentColor = (environment: string) => {
    switch (environment) {
      case 'production':
        return 'bg-red-100 text-red-800';
      case 'staging':
        return 'bg-yellow-100 text-yellow-800';
      case 'development':
        return 'bg-green-100 text-green-800';
      case 'testing':
        return 'bg-blue-100 text-blue-800';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'active':
        return 'bg-green-100 text-green-800';
      case 'inactive':
        return 'bg-gray-100 text-gray-800';
      case 'deprecated':
        return 'bg-yellow-100 text-yellow-800';
      case 'retired':
        return 'bg-red-100 text-red-800';
      default:
        return 'bg-blue-100 text-blue-800';
    }
  };

  // The server already searched, filtered, sorted and paged
  const filteredCIs = cis;

  const typeOptions = useMemo(() => {
    const values = [...new Set([...Object.keys(CI_TYPE_LABELS), ...knownTypes])];
    return values.map((value) => ({ value, label: ciTypeLabel(value) })).sort((x, y) => x.label.localeCompare(y.label));
  }, [knownTypes]);

  const chips = useMemo<FilterChip[]>(() => {
    const out: FilterChip[] = [];
    if (state.q) out.push({ key: 'q', label: `Search: “${state.q}”`, onRemove: () => list.setQuery('') });
    if (state.filters.type) out.push({ key: 'type', label: `Type: ${ciTypeLabel(state.filters.type)}`, onRemove: () => list.setFilter('type', '') });
    if (state.filters.env) out.push({ key: 'env', label: `Environment: ${CI_ENVIRONMENTS.find((e) => e.value === state.filters.env)?.label ?? state.filters.env}`, onRemove: () => list.setFilter('env', '') });
    if (state.filters.status) out.push({ key: 'status', label: `Status: ${CI_STATUSES.find((e) => e.value === state.filters.status)?.label ?? state.filters.status}`, onRemove: () => list.setFilter('status', '') });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.q, state.filters.type, state.filters.env, state.filters.status]);

  if (loading && cis.length === 0 && chips.length === 0) {
    return (
      <div className="flex items-center justify-center h-64">
        <RefreshCw className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h3 className="text-lg font-semibold">Configuration Items</h3>
          <p className="text-muted-foreground">
            Manage your IT infrastructure components
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button 
            variant="outline" 
            onClick={() => {
              loadConfigurationItems();
            }}
          >
            <RefreshCw className="h-4 w-4 mr-2" />
            Refresh
          </Button>
          <ImportExportButtons entityId="cmdb" onImported={() => loadConfigurationItems()} />
          {/* Developer helpers (replace the list with empty or fake rows, nothing is saved): development builds only */}
          {import.meta.env.DEV && (
            <>
          <Button 
            variant="outline" 
            onClick={() => {
              setCis([]);
              setForceUpdate(prev => prev + 1);
            }}
          >
            Clear
          </Button>
          <Button 
            variant="outline" 
            onClick={() => {
              const testData = [
                {
                  id: 'test-1',
                  name: 'Test Server',
                  type: 'server',
                  environment: 'production',
                  lifecycle_status: 'active',
                  owner: 'Test Owner',
                  support_contacts: [],
                  azure_resource_id: '',
                  attributes: {},
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                  last_sync_at: new Date().toISOString()
                }
              ];
              setCis(testData);
              setForceUpdate(prev => prev + 1);
            }}
          >
            Test Data
          </Button>
            </>
          )}
          <Dialog open={isAddDialogOpen} onOpenChange={closeAddDialog}>
            <DialogTrigger asChild>
              <Button>
                <Plus className="h-4 w-4 mr-2" />
                Add Configuration Item
              </Button>
            </DialogTrigger>
          <DialogContent className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>Add New Configuration Item</DialogTitle>
              <DialogDescription>
                Create a new configuration item to track in your CMDB
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleCreateCI} noValidate>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField label="Name" id="name" required error={ciProblems.name}>
                {(f) => (
                  <Input
                    {...f}
                    value={newCI.name}
                    maxLength={255}
                    autoComplete="off"
                    onChange={(e) => { setNewCI({ ...newCI, name: e.target.value }); setCiProblems((p) => ({ ...p, name: undefined })); }}
                    placeholder="Enter CI name"
                  />
                )}
              </FormField>
              <div className="space-y-2">
                <Label htmlFor="type">Type</Label>
                <Select value={newCI.type} onValueChange={(value) => setNewCI({ ...newCI, type: value })}>
                  <SelectTrigger id="type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="virtual_machine">Virtual Machine</SelectItem>
                    <SelectItem value="database">Database</SelectItem>
                    <SelectItem value="web_app">Web Application</SelectItem>
                    <SelectItem value="storage_account">Storage Account</SelectItem>
                    <SelectItem value="network">Network</SelectItem>
                    <SelectItem value="service">Service</SelectItem>
                    <SelectItem value="application">Application</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="environment">Environment</Label>
                <Select value={newCI.environment} onValueChange={(value) => setNewCI({ ...newCI, environment: value })}>
                  <SelectTrigger id="environment">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="production">Production</SelectItem>
                    <SelectItem value="staging">Staging</SelectItem>
                    <SelectItem value="development">Development</SelectItem>
                    <SelectItem value="testing">Testing</SelectItem>
                    <SelectItem value="qa">QA</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <FormField label="Owner" id="owner" error={ciProblems.owner}>
                {(f) => (
                  <Input
                    {...f}
                    value={newCI.owner}
                    maxLength={255}
                    autoComplete="off"
                    onChange={(e) => setNewCI({ ...newCI, owner: e.target.value })}
                    placeholder="Enter owner name/email"
                  />
                )}
              </FormField>
              <FormField label="Support Contacts" id="support_contacts" error={ciProblems.support_contacts} className="sm:col-span-2" hint="Email addresses, separated by commas.">
                {(f) => (
                  <Input
                    {...f}
                    type="text"
                    inputMode="email"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={newCI.support_contacts}
                    maxLength={1000}
                    onChange={(e) => { setNewCI({ ...newCI, support_contacts: e.target.value }); setCiProblems((p) => ({ ...p, support_contacts: undefined })); }}
                    placeholder="oncall@example.com, lead@example.com"
                  />
                )}
              </FormField>
              <FormField label="Attributes (JSON)" id="attributes" error={ciProblems.attributes} className="sm:col-span-2">
                {(f) => (
                  <Textarea
                    {...f}
                    value={newCI.attributes}
                    maxLength={20000}
                    spellCheck={false}
                    className="font-mono text-sm"
                    onChange={(e) => { setNewCI({ ...newCI, attributes: e.target.value }); setCiProblems((p) => ({ ...p, attributes: undefined })); }}
                    placeholder='{"cpu": "4 cores", "memory": "8GB", "disk": "100GB"}'
                    rows={3}
                  />
                )}
              </FormField>
            </div>
            <FormAlert message={ciError} className="mt-4" />
            <div className="flex justify-end space-x-2 pt-4">
              <Button type="button" variant="outline" onClick={() => closeAddDialog(false)} disabled={creatingCI}>
                Cancel
              </Button>
              <Button type="submit" disabled={creatingCI}>
                {creatingCI ? 'Creating…' : 'Create Configuration Item'}
              </Button>
            </div>
            </form>
          </DialogContent>
        </Dialog>
        </div>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4">
          <ListToolbar
            query={state.q}
            onQueryChange={list.setQuery}
            searchLabel="Search configuration items"
            searchPlaceholder="Search by name or type"
            chips={chips}
            onClearAll={list.clearFilters}
          >
            <FilterSelect label="Type" anyLabel="All types" value={state.filters.type} onChange={(v) => list.setFilter('type', v)} options={typeOptions} />
            <FilterSelect label="Environment" anyLabel="All environments" value={state.filters.env} onChange={(v) => list.setFilter('env', v)} options={CI_ENVIRONMENTS} />
            <FilterSelect label="Status" anyLabel="Any status" value={state.filters.status} onChange={(v) => list.setFilter('status', v)} options={CI_STATUSES} />
          </ListToolbar>
        </CardContent>
      </Card>

      {/* Configuration Items Table */}
      <Card>
        <CardHeader>
          <CardTitle>Configuration Items ({total})</CardTitle>
        </CardHeader>
        <CardContent>
          {filteredCIs.length === 0 ? (
            <ListEmptyState
              filtered={chips.length > 0}
              onClear={list.clearFilters}
              icon={<Server className="h-10 w-10" aria-hidden="true" />}
              title="No configuration items yet"
              hint="Add an item, import a file, or connect a cloud account to discover them."
              noun="configuration items"
            />
          ) : (
            <Table>
            <TableHeader>
              <TableRow>
                <SortableHead label="Name" field="name" sort={state.sort} dir={state.dir} onSort={(f) => list.setSort(f)} />
                <SortableHead label="Type" field="type" sort={state.sort} dir={state.dir} onSort={(f) => list.setSort(f)} />
                <SortableHead label="Environment" field="environment" sort={state.sort} dir={state.dir} onSort={(f) => list.setSort(f)} />
                <SortableHead label="Status" field="status" sort={state.sort} dir={state.dir} onSort={(f) => list.setSort(f)} />
                <TableHead>Owner</TableHead>
                <TableHead>Last Updated</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredCIs.map((ci) => (
                <TableRow key={ci.id}>
                  <TableCell>
                    <div className="flex items-center space-x-2">
                      {getTypeIcon(ci.type)}
                      <div>
                        <div className="font-medium">{ci.name}</div>
                        {ci.azure_resource_id && (
                          <div className="text-xs text-muted-foreground">
                            Azure: {ci.azure_resource_id}
                          </div>
                        )}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <span>{ciTypeLabel(ci.type)}</span>
                  </TableCell>
                  <TableCell>
                    <Badge className={getEnvironmentColor(ci.environment)}>
                      {ci.environment}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge className={getStatusColor(ci.lifecycle_status)}>
                      {ci.lifecycle_status}
                    </Badge>
                  </TableCell>
                  <TableCell>{ownerLabel(ci.owner)}</TableCell>
                  <TableCell>
                    {new Date(ci.updated_at).toLocaleDateString()}
                  </TableCell>
                  <TableCell>
                    <div className="flex space-x-2">
                      <Button asChild variant="outline" size="sm" className="h-11 w-11 p-0" title="Impact analysis">
                        <Link to={`/impact-analysis?q=${encodeURIComponent(ci.name)}`} aria-label={`Impact analysis for ${ci.name}`}>
                          <Network className="h-4 w-4" aria-hidden="true" />
                        </Link>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setEditingCI(ci)}
                      >
                        <Edit className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleDeleteCI(ci.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          )}
          <ListPagination page={state.page} size={state.size} total={total} onPageChange={list.setPage} onSizeChange={list.setSize} noun="configuration items" className="mt-4" />
        </CardContent>
      </Card>
      {confirmDialog}
    </div>
  );
};
