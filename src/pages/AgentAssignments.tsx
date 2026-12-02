import { useConfirm } from '@/components/common/ConfirmDialog';
import React, { useState, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { apiClient } from '@/lib/api-client';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ImportExportButtons } from '@/components/data-import/ImportExportButtons';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import { ScrollArea } from '@/components/ui/scroll-area';
import { toast } from '@/components/common/appToast';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import { 
  MapPin, Users, AlertTriangle, Plus, Trash2, Edit2, 
  Key, History, Upload, Download, RefreshCw, Check, X,
  Building2, Laptop, Globe, Shield, Eye, Clock, 
  ChevronRight, Zap, FileText, Filter
} from 'lucide-react';
import {
  assignmentService,
  conflictService,
  apiKeyService,
  auditLogService,
  targetService,
  bulkImportService,
  type AgentAssignment,
  type AssignmentConflict,
  type AssignmentApiKey,
  type AssignmentAuditLog,
  type AssignmentTarget
} from '@/lib/assignment-service';
import { getErrorMessage } from '@/lib/form-errors';

// Assignment type icons
const typeIcons: Record<string, React.ReactNode> = {
  zone: <MapPin className="h-4 w-4" />,
  region: <Globe className="h-4 w-4" />,
  device: <Laptop className="h-4 w-4" />,
  location: <Building2 className="h-4 w-4" />,
  department: <Users className="h-4 w-4" />
};

// Status badges
const statusBadges: Record<string, { color: string; label: string }> = {
  pending: { color: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10', label: 'Pending' },
  approved: { color: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10', label: 'Approved' },
  rejected: { color: 'border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/10', label: 'Rejected' },
  auto_resolved: { color: 'border-primary/30 bg-primary/10 text-primary hover:bg-primary/10', label: 'Auto-resolved' }
};

// Simple user type for agent selection
interface UserOption {
  id: string;
  name: string;
  email: string;
  role: string;
}

export default function AgentAssignments() {
  const { confirm: confirmAction, confirmDialog } = useConfirm();
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState('assignments');
  const [isLoading, setIsLoading] = useState(true);
  
  // Data states
  const [assignments, setAssignments] = useState<AgentAssignment[]>([]);
  const [conflicts, setConflicts] = useState<AssignmentConflict[]>([]);
  const [apiKeys, setApiKeys] = useState<AssignmentApiKey[]>([]);
  const [auditLogs, setAuditLogs] = useState<AssignmentAuditLog[]>([]);
  const [targets, setTargets] = useState<AssignmentTarget[]>([]);
  const [pendingConflictCount, setPendingConflictCount] = useState(0);
  const [users, setUsers] = useState<UserOption[]>([]);
  
  // Dialog states
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [showConflictDialog, setShowConflictDialog] = useState(false);
  const [selectedAuditLog, setSelectedAuditLog] = useState<AssignmentAuditLog | null>(null);
  const [showApiKeyDialog, setShowApiKeyDialog] = useState(false);
  const [showBulkImportDialog, setShowBulkImportDialog] = useState(false);
  const [selectedConflict, setSelectedConflict] = useState<AssignmentConflict | null>(null);
  const [newApiKey, setNewApiKey] = useState<string | null>(null);
  const [editingAssignment, setEditingAssignment] = useState<AgentAssignment | null>(null);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [editDialogDirty, setEditDialogDirty] = useState(false);
  const [showAddTargetDialog, setShowAddTargetDialog] = useState(false);
  const [bulkImportText, setBulkImportText] = useState('');
  const [bulkImportLoading, setBulkImportLoading] = useState(false);

  // Unsaved changes protection for edit dialog
  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({
    when: editDialogDirty && showEditDialog,
  });
  
  // Form states
  const [newAssignment, setNewAssignment] = useState({
    agent_id: '',
    assignment_type: 'zone' as const,
    target_ids: [] as string[],  // Changed to array for multi-select
    priority: 1,
    is_primary: false,
    notes: ''
  });
  
  const [newApiKeyData, setNewApiKeyData] = useState({
    key_name: '',
    description: '',
    permissions: ['read', 'write'],
    rate_limit_per_minute: 100,
    expires_in_days: 365
  });
  
  // New target form state
  const [newTarget, setNewTarget] = useState({
    target_type: 'zone',
    target_id: '',
    target_name: '',
    description: ''
  });
  
  // Filter states
  const [assignmentQuery, setAssignmentQuery] = useState('');
  const [assignmentFilter, setAssignmentFilter] = useState({
    assignment_type: '',
    is_active: 'true'
  });
  const [targetSourceFilter, setTargetSourceFilter] = useState('all');

  // Load data
  useEffect(() => {
    loadData();
    loadUsers();
  }, []);

  const loadData = async () => {
    setIsLoading(true);
    try {
      const [assignmentsRes, conflictsRes, targetsRes] = await Promise.all([
        assignmentService.getAssignments({ is_active: 'true' }),
        conflictService.getConflicts({ status: 'pending' }),
        targetService.getTargets()
      ]);
      
      setAssignments(assignmentsRes.data || []);
      setConflicts(conflictsRes.data || []);
      setPendingConflictCount(conflictsRes.data?.length || 0);
      setTargets(targetsRes.data || []);
    } catch (error) {
      console.error('Failed to load data:', error);
      toast.error('Failed to load assignment data');
    } finally {
      setIsLoading(false);
    }
  };

  const loadApiKeys = async () => {
    try {
      const res = await apiKeyService.getApiKeys();
      setApiKeys(res.data || []);
    } catch (error) {
      console.error('Failed to load API keys:', error);
      toast.error('Failed to load API keys');
    }
  };

  const loadAuditLogs = async () => {
    try {
      const res = await auditLogService.getAuditLogs({ limit: 100 });
      setAuditLogs(res.data || []);
    } catch (error) {
      console.error('Failed to load audit logs:', error);
      toast.error('Failed to load audit logs');
    }
  };

  const loadUsers = async () => {
    try {
      // Fetch users from user-service to populate agent selector
      const response = await apiClient.get('/api/users');
      const result = response.data || response;
      const userList = Array.isArray(result) ? result : (result.data || result.users || []);
      setUsers(userList.filter((u: UserOption) => u.role === 'agent' || u.role === 'tenant_admin' || u.role === 'global_admin'));
    } catch (error) {
      console.error('Failed to load users for agent selection:', error);
      // Don't show toast - this is a secondary feature
    }
  };

  // Handle assignment creation - supports multiple targets
  const handleCreateAssignment = async () => {
    if (!newAssignment.agent_id || newAssignment.target_ids.length === 0) {
      toast.error('Please select an agent and at least one target');
      return;
    }

    try {
      let successCount = 0;
      let conflictCount = 0;
      let errorCount = 0;

      // Create assignment for each selected target
      for (const targetId of newAssignment.target_ids) {
        const target = targets.find(t => t.target_id === targetId);
        const assignmentData = {
          agent_id: newAssignment.agent_id,
          assignment_type: target?.target_type || newAssignment.assignment_type,
          target_id: targetId,
          target_name: target?.target_name || targetId,
          priority: newAssignment.priority,
          is_primary: newAssignment.is_primary,
          notes: newAssignment.notes
        };

        try {
          const result = await assignmentService.createAssignment(assignmentData);
          
          if (result.conflicts && result.conflicts.length > 0) {
            conflictCount++;
          } else if (result.data) {
            successCount++;
          } else {
            errorCount++;
          }
        } catch {
          errorCount++;
        }
      }

      // Show summary
      if (successCount > 0) {
        toast.success(`${successCount} assignment(s) created successfully`);
      }
      if (conflictCount > 0) {
        toast.warning(`${conflictCount} conflict(s) detected. Review required.`);
        setActiveTab('conflicts');
      }
      if (errorCount > 0) {
        toast.error(`${errorCount} assignment(s) failed`);
      }

      setShowCreateDialog(false);
      setNewAssignment({
        agent_id: '',
        assignment_type: 'zone',
        target_ids: [],
        priority: 1,
        is_primary: false,
        notes: ''
      });
      await loadData();
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to create assignments'));
    }
  };

  // Handle conflict resolution
  const handleResolveConflict = async (conflict: AssignmentConflict, action: 'approve_remap' | 'reject' | 'keep_both') => {
    try {
      await conflictService.resolveConflict(conflict.id, action, `Resolved by ${user?.email}`);
      toast.success(`Conflict ${action === 'approve_remap' ? 'approved - remapped' : action === 'reject' ? 'rejected' : 'kept both'}`);
      setShowConflictDialog(false);
      setSelectedConflict(null);
      await loadData();
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to resolve conflict'));
    }
  };

  // Handle bulk conflict resolution
  const handleBulkResolveConflicts = async (action: 'approve_remap' | 'reject') => {
    const pendingIds = conflicts.filter(c => c.status === 'pending').map(c => c.id);
    if (pendingIds.length === 0) {
      toast.info('No pending conflicts to resolve');
      return;
    }

    const ok = await confirmAction({
      title: action === 'reject'
        ? `Reject ${pendingIds.length} ${pendingIds.length === 1 ? 'conflict' : 'conflicts'}?`
        : `Approve ${pendingIds.length} ${pendingIds.length === 1 ? 'remap' : 'remaps'}?`,
      description: action === 'reject'
        ? 'Existing assignments stay as they are and the new assignments are declined.'
        : 'Each target moves to the new agent.',
      confirmLabel: action === 'reject' ? 'Reject all' : 'Approve all',
      destructive: action === 'reject',
    });
    if (!ok) return;

    try {
      const result = await conflictService.bulkResolveConflicts(pendingIds, action, `Bulk resolved by ${user?.email}`);
      if (result.success && result.results) {
        toast.success(`Resolved ${result.results.resolved.length} conflicts`);
        if (result.results.failed.length > 0) {
          toast.warning(`${result.results.failed.length} conflicts failed to resolve`);
        }
      } else {
        toast.error(result.message || 'Failed to bulk resolve');
      }
      await loadData();
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to bulk resolve conflicts'));
    }
  };

  const handleExportAuditLogs = () => {
    const cell = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const header = ['time', 'action', 'actor', 'actor_ip', 'target_type', 'target_id', 'source'];
    const rows = auditLogs.map((log) =>
      [
        new Date(log.created_at).toISOString(),
        log.action,
        log.actor_name || log.actor_email || 'System',
        log.actor_ip_address,
        log.target_type,
        log.target_id,
        log.source,
      ].map(cell).join(',')
    );
    const blob = new Blob([[header.join(','), ...rows].join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `assignment-audit-log-${new Date().toISOString().split('T')[0]}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    toast.success('Export ready', `${auditLogs.length} entries saved as CSV.`);
  };

  // Handle API key creation
  const handleCreateApiKey = async () => {
    if (!newApiKeyData.key_name) {
      toast.error('Please provide a key name');
      return;
    }

    try {
      const result = await apiKeyService.createApiKey(newApiKeyData);
      if (result.success && result.data?.api_key) {
        setNewApiKey(result.data.api_key);
        toast.success('API key created successfully');
        await loadApiKeys();
      } else {
        toast.error(result.error || 'Failed to create API key');
      }
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to create API key'));
    }
  };

  // Handle API key revocation
  const handleRevokeApiKey = async (id: string, name?: string) => {
    const ok = await confirmAction({
      title: name ? `Revoke "${name}"?` : 'Revoke this API key?',
      description: 'Systems using this key stop working immediately. This can\'t be undone.',
      confirmLabel: 'Revoke key',
      destructive: true,
    });
    if (!ok) return;
    try {
      await apiKeyService.revokeApiKey(id);
      toast.success('API key revoked');
      await loadApiKeys();
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to revoke API key'));
    }
  };

  // Delete assignment
  const handleDeleteAssignment = async (id: string) => {
    if (!(await confirmAction({ title: 'Remove this assignment?', description: 'The agent will no longer be assigned to this zone.', confirmLabel: 'Remove', destructive: true }))) return;
    
    try {
      await assignmentService.deleteAssignment(id);
      toast.success('Assignment removed');
      await loadData();
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to remove assignment'));
    }
  };

  // Edit assignment
  const handleEditAssignment = (assignment: AgentAssignment) => {
    setEditingAssignment(assignment);
    setEditDialogDirty(false); // Reset dirty state when opening
    setShowEditDialog(true);
  };

  const handleSaveEditAssignment = async () => {
    if (!editingAssignment) return;
    
    try {
      const result = await assignmentService.updateAssignment(editingAssignment.id, {
        priority: editingAssignment.priority,
        is_primary: editingAssignment.is_primary,
        notes: editingAssignment.notes,
        valid_until: editingAssignment.valid_until
      });
      
      if (result.data) {
        toast.success('Assignment updated successfully');
        setEditDialogDirty(false); // Clear dirty state after save
        setShowEditDialog(false);
        setEditingAssignment(null);
        await loadData();
      } else {
        toast.error('Failed to update assignment');
      }
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to update assignment'));
    }
  };

  const handleCloseEditDialog = async () => {
    if (editDialogDirty) {
      const confirmed = await confirmAction({
        title: 'Discard your changes?',
        description: 'The assignment has unsaved changes.',
        confirmLabel: 'Discard',
        cancelLabel: 'Keep editing',
        destructive: true,
      });
      if (!confirmed) return;
    }
    setShowEditDialog(false);
    setEditDialogDirty(false);
    setEditingAssignment(null);
  };

  // Bulk import
  const handleBulkImport = async () => {
    if (!bulkImportText.trim()) {
      toast.error('Please enter assignment data');
      return;
    }

    setBulkImportLoading(true);
    try {
      // Parse CSV/JSON input
      let assignments: Array<{
        agent_id: string;
        assignment_type: string;
        target_id: string;
        target_name?: string;
        priority?: number;
        is_primary?: boolean;
      }> = [];

      // Try JSON first
      try {
        const parsed = JSON.parse(bulkImportText);
        assignments = Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        // Try CSV format: agent_id,assignment_type,target_id,target_name,priority
        const lines = bulkImportText.trim().split('\n');
        const hasHeader = lines[0].toLowerCase().includes('agent_id');
        const dataLines = hasHeader ? lines.slice(1) : lines;
        
        assignments = dataLines.map(line => {
          const parts = line.split(',').map(p => p.trim());
          return {
            agent_id: parts[0],
            assignment_type: parts[1] || 'zone',
            target_id: parts[2],
            target_name: parts[3],
            priority: parts[4] ? parseInt(parts[4]) : 1,
            is_primary: parts[5] === 'true'
          };
        }).filter(a => a.agent_id && a.target_id);
      }

      if (assignments.length === 0) {
        toast.error('No valid assignments found in input');
        return;
      }

      // Create assignments one by one (since bulk import requires API key auth)
      let successful = 0;
      let failed = 0;
      let conflicts = 0;

      for (const assignment of assignments) {
        try {
          const result = await assignmentService.createAssignment(assignment);
          if (result.conflicts && result.conflicts.length > 0) {
            conflicts++;
          } else if (result.data) {
            successful++;
          } else {
            failed++;
          }
        } catch {
          failed++;
        }
      }

      toast.success(`Import complete: ${successful} created, ${conflicts} conflicts, ${failed} failed`);
      setShowBulkImportDialog(false);
      setBulkImportText('');
      await loadData();
      
      if (conflicts > 0) {
        setActiveTab('conflicts');
      }
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to import assignments'));
    } finally {
      setBulkImportLoading(false);
    }
  };

  // Add target
  const handleAddTarget = async () => {
    if (!newTarget.target_id || !newTarget.target_name) {
      toast.error('Please fill in required fields');
      return;
    }

    try {
      const result = await targetService.createTarget(newTarget);
      if (result.success) {
        toast.success('Target created successfully');
        setShowAddTargetDialog(false);
        setNewTarget({
          target_type: 'zone',
          target_id: '',
          target_name: '',
          description: ''
        });
        await loadData();
      } else {
        toast.error(result.error || 'Failed to create target');
      }
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to create target'));
    }
  };

  // Sync targets from CMDB and custom fields
  const handleSyncTargets = async () => {
    try {
      const response = await apiClient.post('/api/agent-assignments/targets/sync', {
        sources: ['cmdb', 'custom_fields']
      });
      const result = response.data || response;
      if (result.success) {
        toast.success(`Synced ${result.synced?.cmdb || 0} CMDB items and ${result.synced?.custom_fields || 0} custom field options`);
        await loadData();
      } else {
        toast.error(result.error || 'Failed to sync targets');
      }
    } catch (error: any) {
      toast.error(getErrorMessage(error, 'Failed to sync targets'));
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap justify-between items-center gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Agent assignments</h1>
          <p className="text-muted-foreground mt-1">
            Assign agents to zones, regions, devices and locations. Overlapping assignments are flagged as conflicts.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className="min-h-[44px]" onClick={loadData} disabled={isLoading}>
            <RefreshCw className={`h-4 w-4 mr-2 ${isLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </Button>
          <Button className="min-h-[44px]" onClick={() => setShowCreateDialog(true)}>
            <Plus className="h-4 w-4 mr-2" aria-hidden="true" />
            New assignment
          </Button>
        </div>
      </div>

      {/* Alert for pending conflicts */}
      {pendingConflictCount > 0 && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Conflicts need review</AlertTitle>
          <AlertDescription>
            {pendingConflictCount} assignment {pendingConflictCount === 1 ? 'conflict is' : 'conflicts are'} waiting for a decision.
            <Button variant="link" className="p-0 ml-2 min-h-[44px]" onClick={() => setActiveTab('conflicts')}>
              Review conflicts <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Assignments</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{assignments.length}</div>
            <p className="text-xs text-muted-foreground">Currently active</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Pending conflicts</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold text-amber-600 dark:text-amber-400">{pendingConflictCount}</div>
            <p className="text-xs text-muted-foreground">Require review</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Targets</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{targets.length}</div>
            <p className="text-xs text-muted-foreground">Zones, regions, devices and locations</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">API keys</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{apiKeys.filter(k => k.is_active).length}</div>
            <p className="text-xs text-muted-foreground">Active</p>
          </CardContent>
        </Card>
      </div>

      {/* Main Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="assignments" className="flex min-h-[44px] items-center gap-2">
            <MapPin className="h-4 w-4" />
            Assignments
          </TabsTrigger>
          <TabsTrigger value="conflicts" className="flex min-h-[44px] items-center gap-2">
            <AlertTriangle className="h-4 w-4" />
            Conflicts
            {pendingConflictCount > 0 && (
              <Badge variant="destructive" className="ml-1">{pendingConflictCount}</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="targets" className="flex min-h-[44px] items-center gap-2">
            <Building2 className="h-4 w-4" />
            Targets
          </TabsTrigger>
          <TabsTrigger value="api-keys" className="flex min-h-[44px] items-center gap-2" onClick={loadApiKeys}>
            <Key className="h-4 w-4" />
            API keys
          </TabsTrigger>
          <TabsTrigger value="audit" className="flex min-h-[44px] items-center gap-2" onClick={loadAuditLogs}>
            <History className="h-4 w-4" />
            Audit log
          </TabsTrigger>
        </TabsList>

        {/* Assignments Tab */}
        <TabsContent value="assignments" className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap justify-between items-center gap-3">
                <div>
                  <CardTitle>Assignments</CardTitle>
                  <CardDescription>
                    Which agents cover which zones, regions or devices
                  </CardDescription>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Input
                    type="search"
                    aria-label="Search assignments by agent or target"
                    placeholder="Search by agent or target"
                    className="h-11 w-56"
                    value={assignmentQuery}
                    onChange={(e) => setAssignmentQuery(e.target.value)}
                  />
                  <Select 
                    value={assignmentFilter.assignment_type || 'all'} 
                    onValueChange={(v) => setAssignmentFilter(prev => ({ ...prev, assignment_type: v === 'all' ? '' : v }))}
                  >
                    <SelectTrigger className="h-11 w-40" aria-label="Filter by assignment type">
                      <SelectValue placeholder="All Types" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Types</SelectItem>
                      <SelectItem value="zone">Zone</SelectItem>
                      <SelectItem value="region">Region</SelectItem>
                      <SelectItem value="device">Device</SelectItem>
                      <SelectItem value="location">Location</SelectItem>
                      <SelectItem value="department">Department</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button variant="outline" className="min-h-[44px]" onClick={() => setShowBulkImportDialog(true)}>
                    <Upload className="h-4 w-4 mr-2" aria-hidden="true" />
                    Bulk import
                  </Button>
                  <ImportExportButtons entityId="agent_assignments" onImported={() => loadData()} />
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <div role="status" className="flex justify-center py-8 text-sm text-muted-foreground">Loading assignments…</div>
              ) : assignments.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  No assignments yet. Create one to get started.
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Agent</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Target</TableHead>
                      <TableHead>Priority</TableHead>
                      <TableHead>Source</TableHead>
                      <TableHead>Valid until</TableHead>
                      <TableHead><span className="sr-only">Actions</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {assignments
                      .filter(a => !assignmentFilter.assignment_type || a.assignment_type === assignmentFilter.assignment_type)
                      .filter(a => !assignmentQuery.trim() || `${a.agent_name ?? ''} ${a.agent_email ?? ''} ${a.target_name ?? ''} ${a.target_id ?? ''}`.toLowerCase().includes(assignmentQuery.trim().toLowerCase()))
                      .map((assignment) => (
                        <TableRow key={assignment.id}>
                          <TableCell>
                            <div>
                              <div className="font-medium">{assignment.agent_name || 'Unknown'}</div>
                              <div className="text-xs text-muted-foreground">{assignment.agent_email}</div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="flex items-center gap-1 w-fit">
                              {typeIcons[assignment.assignment_type]}
                              {assignment.assignment_type}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <div>
                              <div className="font-medium">{assignment.target_name || assignment.target_id}</div>
                              <div className="text-xs text-muted-foreground">{assignment.target_id}</div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge variant={assignment.is_primary ? 'default' : 'secondary'}>
                              P{assignment.priority}
                              {assignment.is_primary && ' (Primary)'}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline">{assignment.source}</Badge>
                          </TableCell>
                          <TableCell>
                            {assignment.valid_until ? (
                              <span className="text-sm">{new Date(assignment.valid_until).toLocaleDateString()}</span>
                            ) : (
                              <span className="text-muted-foreground">No expiry</span>
                            )}
                          </TableCell>
                          <TableCell>
                            <div className="flex gap-2">
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-11 w-11"
                                aria-label={`Edit assignment for ${assignment.agent_name || 'agent'}`}
                                onClick={() => handleEditAssignment(assignment)}
                              >
                                <Edit2 className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-11 w-11"
                                aria-label={`Remove assignment for ${assignment.agent_name || 'agent'}`}
                                onClick={() => handleDeleteAssignment(assignment.id)}
                              >
                                <Trash2 className="h-4 w-4 text-destructive" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                  </TableBody>
                </Table>
              )}
              {assignments.length > 0 && !assignments.some(a => (!assignmentFilter.assignment_type || a.assignment_type === assignmentFilter.assignment_type) && (!assignmentQuery.trim() || `${a.agent_name ?? ''} ${a.agent_email ?? ''} ${a.target_name ?? ''} ${a.target_id ?? ''}`.toLowerCase().includes(assignmentQuery.trim().toLowerCase()))) && (
                <div className="flex flex-col items-center gap-2 py-8 text-center" role="status">
                  <p className="font-medium">No assignments match your filters</p>
                  <Button variant="outline" className="h-11" onClick={() => { setAssignmentQuery(''); setAssignmentFilter(prev => ({ ...prev, assignment_type: '' })); }}>Clear filters</Button>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Conflicts Tab */}
        <TabsContent value="conflicts" className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap justify-between items-center gap-3">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                    Assignment conflicts
                  </CardTitle>
                  <CardDescription>
                    Decide what happens when a target is assigned to more than one agent.
                  </CardDescription>
                </div>
                {conflicts.filter(c => c.status === 'pending').length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      className="min-h-[44px]"
                      onClick={() => handleBulkResolveConflicts('reject')}
                    >
                      <X className="h-4 w-4 mr-2" aria-hidden="true" />
                      Reject all
                    </Button>
                    <Button className="min-h-[44px]" onClick={() => handleBulkResolveConflicts('approve_remap')}>
                      <Check className="h-4 w-4 mr-2" aria-hidden="true" />
                      Approve all remaps
                    </Button>
                  </div>
                )}
              </div>
            </CardHeader>
            <CardContent>
              {conflicts.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Check className="h-10 w-10 mx-auto mb-2 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  No conflicts. Every target has a clear assignment.
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Target</TableHead>
                      <TableHead>New agent</TableHead>
                      <TableHead>Existing agent</TableHead>
                      <TableHead>Recommendation</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead><span className="sr-only">Actions</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {conflicts.map((conflict) => (
                      <TableRow key={conflict.id}>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            {typeIcons[conflict.assignment_type]}
                            <div>
                              <div className="font-medium">{conflict.target_name || conflict.target_id}</div>
                              <div className="text-xs text-muted-foreground">{conflict.assignment_type}</div>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div>
                            <div className="font-medium">{conflict.new_agent_name}</div>
                            <div className="text-xs text-muted-foreground">{conflict.new_agent_email}</div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div>
                            <div className="font-medium">{conflict.existing_agent_name}</div>
                            <div className="text-xs text-muted-foreground">{conflict.existing_agent_email}</div>
                          </div>
                        </TableCell>
                        <TableCell>
                          {conflict.priority_comparison && (
                            <Badge variant={conflict.priority_comparison.recommendation === 'approve_remap' ? 'default' : 'secondary'}>
                              {conflict.priority_comparison.recommendation === 'approve_remap' 
                                ? 'Approve remap'
                                : 'Needs review'}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge className={statusBadges[conflict.status]?.color}>
                            {statusBadges[conflict.status]?.label}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {conflict.status === 'pending' && (
                            <div className="flex gap-2">
                              <Button
                                size="icon"
                                variant="outline"
                                className="h-11 w-11"
                                aria-label={`Reject conflict for ${conflict.target_name || conflict.target_id}`}
                                onClick={() => handleResolveConflict(conflict, 'reject')}
                              >
                                <X className="h-4 w-4" />
                              </Button>
                              <Button
                                size="icon"
                                className="h-11 w-11"
                                aria-label={`Approve remap for ${conflict.target_name || conflict.target_id}`}
                                onClick={() => handleResolveConflict(conflict, 'approve_remap')}
                              >
                                <Check className="h-4 w-4" />
                              </Button>
                              <Button
                                size="icon"
                                variant="secondary"
                                className="h-11 w-11"
                                aria-label={`View conflict for ${conflict.target_name || conflict.target_id}`}
                                onClick={() => {
                                  setSelectedConflict(conflict);
                                  setShowConflictDialog(true);
                                }}
                              >
                                <Eye className="h-4 w-4" />
                              </Button>
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Targets Tab */}
        <TabsContent value="targets" className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap justify-between items-center gap-3">
                <div>
                  <CardTitle>Targets</CardTitle>
                  <CardDescription>
                    Zones, regions, devices and locations from assets, custom fields and manual entries.
                  </CardDescription>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Select 
                    value={targetSourceFilter}
                    onValueChange={setTargetSourceFilter}
                  >
                    <SelectTrigger aria-label="Filter by source" className="min-h-[44px] w-[150px]">
                      <SelectValue placeholder="All sources" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All sources</SelectItem>
                      <SelectItem value="manual">Manual</SelectItem>
                      <SelectItem value="cmdb">CMDB</SelectItem>
                      <SelectItem value="custom_field">Custom Fields</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button variant="outline" className="min-h-[44px]" onClick={handleSyncTargets}>
                    <RefreshCw className="h-4 w-4 mr-2" aria-hidden="true" />
                    Sync sources
                  </Button>
                  <Button className="min-h-[44px]" onClick={() => setShowAddTargetDialog(true)}>
                    <Plus className="h-4 w-4 mr-2" aria-hidden="true" />
                    Add target
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {targets.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  No targets yet. Add zones, regions or devices to get started.
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Type</TableHead>
                      <TableHead>ID</TableHead>
                      <TableHead>Name</TableHead>
                      <TableHead>Source</TableHead>
                      <TableHead>Description</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {targets
                      .filter(t => targetSourceFilter === 'all' || t.source === targetSourceFilter)
                      .map((target) => (
                        <TableRow key={target.id}>
                          <TableCell>
                            <Badge variant="outline" className="flex items-center gap-1 w-fit">
                              {typeIcons[target.target_type]}
                              {target.target_type}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-mono text-sm">{target.target_id}</TableCell>
                          <TableCell>{target.target_name}</TableCell>
                          <TableCell>
                            <Badge variant={
                              target.source === 'cmdb' ? 'default' :
                              target.source === 'custom_field' ? 'secondary' : 'outline'
                            }>
                              {target.source === 'cmdb' ? 'CMDB' :
                               target.source === 'custom_field' ? 'Custom field' : 'Manual'}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-muted-foreground text-sm max-w-[200px] truncate">
                            {target.description || '-'}
                          </TableCell>
                          <TableCell>
                            <Badge variant={target.is_active ? 'default' : 'secondary'}>
                              {target.is_active ? 'Active' : 'Inactive'}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* API Keys Tab */}
        <TabsContent value="api-keys" className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap justify-between items-center gap-3">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Key className="h-5 w-5" />
                    API keys
                  </CardTitle>
                  <CardDescription>
                    Keys that let external systems send assignment data
                  </CardDescription>
                </div>
                <Button className="min-h-[44px]" onClick={() => setShowApiKeyDialog(true)}>
                  <Plus className="h-4 w-4 mr-2" aria-hidden="true" />
                  Generate API key
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {apiKeys.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  No API keys yet. Generate one to let an external system send assignments.
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Key prefix</TableHead>
                      <TableHead>Permissions</TableHead>
                      <TableHead>Rate limit</TableHead>
                      <TableHead>Last used</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead><span className="sr-only">Actions</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {apiKeys.map((key) => (
                      <TableRow key={key.id}>
                        <TableCell>
                          <div>
                            <div className="font-medium">{key.key_name}</div>
                            <div className="text-xs text-muted-foreground">{key.description}</div>
                          </div>
                        </TableCell>
                        <TableCell className="font-mono">{key.key_prefix}...</TableCell>
                        <TableCell>
                          <div className="flex gap-1">
                            {key.permissions.map(p => (
                              <Badge key={p} variant="outline" className="text-xs">{p}</Badge>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell>{key.rate_limit_per_minute}/min</TableCell>
                        <TableCell>
                          {key.last_used_at ? (
                            <span className="text-sm">{new Date(key.last_used_at).toLocaleDateString()}</span>
                          ) : (
                            <span className="text-muted-foreground">Never</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant={key.is_active ? 'default' : 'destructive'}>
                            {key.is_active ? 'Active' : 'Revoked'}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {key.is_active && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-11 w-11"
                              aria-label={`Revoke API key ${key.key_name}`}
                              onClick={() => handleRevokeApiKey(key.id, key.key_name)}
                            >
                              <X className="h-4 w-4 text-destructive" />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Audit Log Tab */}
        <TabsContent value="audit" className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap justify-between items-center gap-3">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <History className="h-5 w-5" />
                    Audit log
                  </CardTitle>
                  <CardDescription>
                    Every change to assignments, targets and API keys
                  </CardDescription>
                </div>
                <Button variant="outline" className="min-h-[44px]" onClick={handleExportAuditLogs} disabled={auditLogs.length === 0}>
                  <Download className="h-4 w-4 mr-2" aria-hidden="true" />
                  Export CSV
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {auditLogs.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  No audit entries yet. Changes are recorded here.
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Time</TableHead>
                      <TableHead>Action</TableHead>
                      <TableHead>Actor</TableHead>
                      <TableHead>Target</TableHead>
                      <TableHead>Source</TableHead>
                      <TableHead>Details</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {auditLogs.map((log) => (
                      <TableRow key={log.id}>
                        <TableCell className="text-sm">
                          {new Date(log.created_at).toLocaleString()}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{log.action.replace(/_/g, ' ')}</Badge>
                        </TableCell>
                        <TableCell>
                          <div>
                            <div className="text-sm">{log.actor_name || log.actor_email || 'System'}</div>
                            <div className="text-xs text-muted-foreground">{log.actor_ip_address}</div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <span className="text-xs text-muted-foreground">
                            {log.target_type}/{log.target_id?.substring(0, 8)}...
                          </span>
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary">{log.source}</Badge>
                        </TableCell>
                        <TableCell>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-11 w-11"
                            aria-label={`View details for ${log.action.replace(/_/g, ' ')}`}
                            onClick={() => setSelectedAuditLog(log)}
                          >
                            <Eye className="h-4 w-4" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Create Assignment Dialog */}
      <Dialog open={showCreateDialog} onOpenChange={setShowCreateDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>New assignment</DialogTitle>
            <DialogDescription>
              Assign an agent to one or more zones, regions, devices or locations.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Agent</Label>
              {users.length > 0 ? (
                <Select 
                  value={newAssignment.agent_id}
                  onValueChange={(v) => setNewAssignment(prev => ({ ...prev, agent_id: v }))}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Choose an agent" />
                  </SelectTrigger>
                  <SelectContent>
                    {users.map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {u.name || u.email} ({u.role})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input 
                  placeholder="Enter agent user ID (UUID)"
                  value={newAssignment.agent_id}
                  onChange={(e) => setNewAssignment(prev => ({ ...prev, agent_id: e.target.value }))}
                />
              )}
            </div>
            <div className="space-y-2">
              <Label>Assignment Type *</Label>
              <Select 
                value={newAssignment.assignment_type}
                onValueChange={(v: any) => setNewAssignment(prev => ({ ...prev, assignment_type: v }))}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="zone">Zone</SelectItem>
                  <SelectItem value="region">Region</SelectItem>
                  <SelectItem value="device">Device</SelectItem>
                  <SelectItem value="location">Location</SelectItem>
                  <SelectItem value="department">Department</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Select Targets * ({newAssignment.target_ids.length} selected)</Label>
              {targets.length > 0 ? (
                <ScrollArea className="h-48 rounded-md border p-2">
                  <div className="space-y-2">
                    {targets
                      .filter(t => !newAssignment.assignment_type || t.target_type === newAssignment.assignment_type)
                      .map((t) => (
                        <div key={t.target_id} className="flex items-center space-x-2 p-2 hover:bg-muted rounded">
                          <Checkbox 
                            id={`target-${t.target_id}`}
                            checked={newAssignment.target_ids.includes(t.target_id)}
                            onCheckedChange={(checked) => {
                              setNewAssignment(prev => ({
                                ...prev,
                                target_ids: checked 
                                  ? [...prev.target_ids, t.target_id]
                                  : prev.target_ids.filter(id => id !== t.target_id)
                              }));
                            }}
                          />
                          <label 
                            htmlFor={`target-${t.target_id}`}
                            className="flex-1 text-sm cursor-pointer flex items-center justify-between"
                          >
                            <span>{t.target_name}</span>
                            <Badge variant="outline" className="text-xs">
                              {t.target_type}
                            </Badge>
                          </label>
                        </div>
                      ))}
                    {targets.filter(t => !newAssignment.assignment_type || t.target_type === newAssignment.assignment_type).length === 0 && (
                      <div className="text-center text-muted-foreground py-4">
                        No targets found for this type
                      </div>
                    )}
                  </div>
                </ScrollArea>
              ) : (
                <div className="text-center text-muted-foreground p-4 border rounded">
                  No targets available. Add targets in the Targets tab first.
                </div>
              )}
              {newAssignment.target_ids.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-2">
                  {newAssignment.target_ids.map(id => {
                    const target = targets.find(t => t.target_id === id);
                    return (
                      <Badge key={id} variant="secondary" className="text-xs">
                        {target?.target_name || id}
                        <button
                          type="button"
                          aria-label={`Remove ${target?.target_name || id}`}
                          className="ml-1 inline-flex h-5 w-5 items-center justify-center rounded-full hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => setNewAssignment(prev => ({
                            ...prev,
                            target_ids: prev.target_ids.filter(tid => tid !== id)
                          }))}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </Badge>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Priority</Label>
                <Input 
                  type="number"
                  min={1}
                  max={10}
                  value={newAssignment.priority}
                  onChange={(e) => setNewAssignment(prev => ({ ...prev, priority: parseInt(e.target.value) || 1 }))}
                />
              </div>
              <div className="space-y-2">
                <Label>Primary assignment</Label>
                <Select 
                  value={newAssignment.is_primary ? 'yes' : 'no'}
                  onValueChange={(v) => setNewAssignment(prev => ({ ...prev, is_primary: v === 'yes' }))}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="no">No</SelectItem>
                    <SelectItem value="yes">Yes</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label>Notes</Label>
              <Textarea 
                placeholder="Optional notes about this assignment"
                value={newAssignment.notes}
                onChange={(e) => setNewAssignment(prev => ({ ...prev, notes: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" className="min-h-[44px]" onClick={() => setShowCreateDialog(false)}>Cancel</Button>
            <Button className="min-h-[44px]" onClick={handleCreateAssignment}>Create assignment</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Conflict Detail Dialog */}
      <Dialog open={showConflictDialog} onOpenChange={setShowConflictDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              Assignment conflict
            </DialogTitle>
            <DialogDescription>
              Choose which agent keeps this target.
            </DialogDescription>
          </DialogHeader>
          {selectedConflict && (
            <div className="space-y-4">
              <div className="p-4 bg-muted rounded-lg">
                <div className="text-sm text-muted-foreground mb-1">Target</div>
                <div className="font-medium flex items-center gap-2">
                  {typeIcons[selectedConflict.assignment_type]}
                  {selectedConflict.target_name || selectedConflict.target_id}
                </div>
              </div>
              
              <div className="grid grid-cols-2 gap-4">
                <div className="p-4 border rounded-lg border-primary/30 bg-primary/10">
                  <div className="text-sm text-primary mb-1">New agent</div>
                  <div className="font-medium">{selectedConflict.new_agent_name}</div>
                  <div className="text-sm text-muted-foreground">{selectedConflict.new_agent_email}</div>
                </div>
                <div className="p-4 border rounded-lg border-amber-500/30 bg-amber-500/10">
                  <div className="text-sm text-amber-700 dark:text-amber-400 mb-1">Existing agent</div>
                  <div className="font-medium">{selectedConflict.existing_agent_name}</div>
                  <div className="text-sm text-muted-foreground">{selectedConflict.existing_agent_email}</div>
                </div>
              </div>

              {selectedConflict.priority_comparison && (
                <Alert>
                  <Zap className="h-4 w-4" />
                  <AlertTitle>Suggestion</AlertTitle>
                  <AlertDescription>
                    {selectedConflict.priority_comparison.recommendation === 'approve_remap' 
                      ? 'The new agent has higher priority, so approving the remap is suggested.'
                      : 'Priorities are equal, or the existing agent has higher priority. Review before deciding.'}
                  </AlertDescription>
                </Alert>
              )}
            </div>
          )}
          <DialogFooter className="flex gap-2">
            <Button variant="outline" className="min-h-[44px]" onClick={() => setShowConflictDialog(false)}>Cancel</Button>
            <Button
              variant="destructive"
              className="min-h-[44px]"
              onClick={() => selectedConflict && handleResolveConflict(selectedConflict, 'reject')}
            >
              <X className="h-4 w-4 mr-2" />
              Reject
            </Button>
            <Button
              className="min-h-[44px]"
              onClick={() => selectedConflict && handleResolveConflict(selectedConflict, 'approve_remap')}
            >
              <Check className="h-4 w-4 mr-2" />
              Approve remap
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Generate API Key Dialog */}
      <Dialog open={showApiKeyDialog} onOpenChange={(open) => {
        setShowApiKeyDialog(open);
        if (!open) setNewApiKey(null);
      }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Generate API Key</DialogTitle>
            <DialogDescription>
              Create an API key for external systems to push assignment data
            </DialogDescription>
          </DialogHeader>
          {newApiKey ? (
            <div className="space-y-4">
              <Alert variant="destructive">
                <Shield className="h-4 w-4" />
                <AlertTitle>Save This Key Now!</AlertTitle>
                <AlertDescription>
                  This is the only time you'll see this key. Store it securely.
                </AlertDescription>
              </Alert>
              <div className="p-4 bg-muted rounded-lg font-mono text-sm break-all">
                {newApiKey}
              </div>
              <Button 
                className="w-full"
                onClick={() => {
                  navigator.clipboard.writeText(newApiKey);
                  toast.success('API key copied to clipboard');
                }}
              >
                Copy to Clipboard
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Key Name *</Label>
                <Input 
                  placeholder="e.g., Production Integration"
                  value={newApiKeyData.key_name}
                  onChange={(e) => setNewApiKeyData(prev => ({ ...prev, key_name: e.target.value }))}
                />
              </div>
              <div className="space-y-2">
                <Label>Description</Label>
                <Textarea 
                  placeholder="What is this key used for?"
                  value={newApiKeyData.description}
                  onChange={(e) => setNewApiKeyData(prev => ({ ...prev, description: e.target.value }))}
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Rate Limit (per minute)</Label>
                  <Input 
                    type="number"
                    value={newApiKeyData.rate_limit_per_minute}
                    onChange={(e) => setNewApiKeyData(prev => ({ ...prev, rate_limit_per_minute: parseInt(e.target.value) || 100 }))}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Expires In (days)</Label>
                  <Input 
                    type="number"
                    value={newApiKeyData.expires_in_days}
                    onChange={(e) => setNewApiKeyData(prev => ({ ...prev, expires_in_days: parseInt(e.target.value) || 365 }))}
                  />
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            {!newApiKey && (
              <>
                <Button variant="outline" className="min-h-[44px]" onClick={() => setShowApiKeyDialog(false)}>Cancel</Button>
                <Button className="min-h-[44px]" onClick={handleCreateApiKey}>Generate key</Button>
              </>
            )}
            {newApiKey && (
              <Button onClick={() => {
                setShowApiKeyDialog(false);
                setNewApiKey(null);
              }}>Done</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Assignment Dialog */}
      <Dialog open={showEditDialog} onOpenChange={(open) => {
        if (!open) handleCloseEditDialog();
      }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit Assignment</DialogTitle>
            <DialogDescription>
              Update assignment properties
            </DialogDescription>
          </DialogHeader>
          {editingAssignment && (
            <div className="space-y-4">
              <div className="p-4 bg-muted rounded-lg">
                <div className="text-sm text-muted-foreground">Agent</div>
                <div className="font-medium">{editingAssignment.agent_name || editingAssignment.agent_email}</div>
                <div className="text-sm text-muted-foreground mt-2">Target</div>
                <div className="font-medium flex items-center gap-2">
                  {typeIcons[editingAssignment.assignment_type]}
                  {editingAssignment.target_name || editingAssignment.target_id}
                </div>
              </div>
              
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Priority</Label>
                  <Input 
                    type="number"
                    min={1}
                    max={10}
                    value={editingAssignment.priority}
                    onChange={(e) => {
                      setEditingAssignment(prev => prev ? { ...prev, priority: parseInt(e.target.value) || 1 } : null);
                      setEditDialogDirty(true);
                    }}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Primary assignment</Label>
                  <Select 
                    value={editingAssignment.is_primary ? 'yes' : 'no'}
                    onValueChange={(v) => {
                      setEditingAssignment(prev => prev ? { ...prev, is_primary: v === 'yes' } : null);
                      setEditDialogDirty(true);
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="no">No</SelectItem>
                      <SelectItem value="yes">Yes</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              
              <div className="space-y-2">
                <Label>Valid Until</Label>
                <Input 
                  type="date"
                  value={editingAssignment.valid_until ? new Date(editingAssignment.valid_until).toISOString().split('T')[0] : ''}
                  onChange={(e) => {
                    setEditingAssignment(prev => prev ? { ...prev, valid_until: e.target.value || undefined } : null);
                    setEditDialogDirty(true);
                  }}
                />
              </div>
              
              <div className="space-y-2">
                <Label>Notes</Label>
                <Textarea 
                  placeholder="Optional notes"
                  value={editingAssignment.notes || ''}
                  onChange={(e) => {
                    setEditingAssignment(prev => prev ? { ...prev, notes: e.target.value } : null);
                    setEditDialogDirty(true);
                  }}
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" className="min-h-[44px]" onClick={handleCloseEditDialog}>Cancel</Button>
            <Button className="min-h-[44px]" onClick={handleSaveEditAssignment}>Save changes</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Import Dialog */}
      <Dialog open={showBulkImportDialog} onOpenChange={setShowBulkImportDialog}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Upload className="h-5 w-5" />
              Bulk Import Assignments
            </DialogTitle>
            <DialogDescription>
              Import multiple assignments at once using CSV or JSON format
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <Alert>
              <FileText className="h-4 w-4" />
              <AlertTitle>Format Options</AlertTitle>
              <AlertDescription className="mt-2">
                <div className="text-sm space-y-2">
                  <p><strong>CSV format:</strong> agent_id,assignment_type,target_id,target_name,priority,is_primary</p>
                  <p><strong>JSON format:</strong> Array of objects with: agent_id, assignment_type, target_id, target_name (optional), priority (optional), is_primary (optional)</p>
                </div>
              </AlertDescription>
            </Alert>
            
            <div className="space-y-2">
              <Label>Assignment Data</Label>
              <Textarea 
                placeholder={`Enter assignments in CSV or JSON format...

CSV Example:
agent_id,assignment_type,target_id,target_name,priority,is_primary
user-uuid-1,zone,zone-001,Zone 1,1,true
user-uuid-2,region,region-west,West Region,2,false

JSON Example:
[
  {"agent_id": "user-uuid-1", "assignment_type": "zone", "target_id": "zone-001"}
]`}
                className="min-h-[200px] font-mono text-sm"
                value={bulkImportText}
                onChange={(e) => setBulkImportText(e.target.value)}
              />
            </div>
            
            <div className="flex gap-2">
              <Button 
                variant="outline" 
                onClick={() => {
                  const sampleCSV = `agent_id,assignment_type,target_id,target_name,priority,is_primary
${users[0]?.id || 'user-uuid'},zone,zone-new,New Zone,1,true`;
                  setBulkImportText(sampleCSV);
                }}
              >
                Load CSV Template
              </Button>
              <Button 
                variant="outline"
                onClick={() => {
                  const sampleJSON = JSON.stringify([
                    { agent_id: users[0]?.id || 'user-uuid', assignment_type: 'zone', target_id: 'zone-new', target_name: 'New Zone', priority: 1 }
                  ], null, 2);
                  setBulkImportText(sampleJSON);
                }}
              >
                Load JSON Template
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" className="min-h-[44px]" onClick={() => setShowBulkImportDialog(false)}>Cancel</Button>
            <Button className="min-h-[44px]" onClick={handleBulkImport} disabled={bulkImportLoading}>
              {bulkImportLoading ? 'Importing...' : 'Import Assignments'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Target Dialog */}
      <Dialog open={showAddTargetDialog} onOpenChange={setShowAddTargetDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add New Target</DialogTitle>
            <DialogDescription>
              Create a new zone, region, device, or location that can be assigned to agents
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Target Type *</Label>
              <Select 
                value={newTarget.target_type}
                onValueChange={(v) => setNewTarget(prev => ({ ...prev, target_type: v }))}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="zone">Zone</SelectItem>
                  <SelectItem value="region">Region</SelectItem>
                  <SelectItem value="device">Device</SelectItem>
                  <SelectItem value="location">Location</SelectItem>
                  <SelectItem value="department">Department</SelectItem>
                </SelectContent>
              </Select>
            </div>
            
            <div className="space-y-2">
              <Label>Target ID *</Label>
              <Input 
                placeholder="e.g., zone-001, region-west"
                value={newTarget.target_id}
                onChange={(e) => setNewTarget(prev => ({ ...prev, target_id: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground">Unique identifier for this target</p>
            </div>
            
            <div className="space-y-2">
              <Label>Target Name *</Label>
              <Input 
                placeholder="e.g., Downtown Zone, West Region"
                value={newTarget.target_name}
                onChange={(e) => setNewTarget(prev => ({ ...prev, target_name: e.target.value }))}
              />
            </div>
            
            <div className="space-y-2">
              <Label>Description</Label>
              <Textarea 
                placeholder="Optional description of this target"
                value={newTarget.description}
                onChange={(e) => setNewTarget(prev => ({ ...prev, description: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" className="min-h-[44px]" onClick={() => setShowAddTargetDialog(false)}>Cancel</Button>
            <Button className="min-h-[44px]" onClick={handleAddTarget}>Create target</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Audit log details */}
      <Dialog open={!!selectedAuditLog} onOpenChange={(open) => { if (!open) setSelectedAuditLog(null); }}>
        <DialogContent className="max-h-[80vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{selectedAuditLog ? selectedAuditLog.action.replace(/_/g, ' ') : 'Audit entry'}</DialogTitle>
            <DialogDescription>{selectedAuditLog && new Date(selectedAuditLog.created_at).toLocaleString()}</DialogDescription>
          </DialogHeader>
          {selectedAuditLog && (
            <div className="space-y-4 text-sm">
              {selectedAuditLog.action_description && <p>{selectedAuditLog.action_description}</p>}
              <dl className="grid grid-cols-2 gap-3">
                <div><dt className="text-muted-foreground">Actor</dt><dd>{selectedAuditLog.actor_name || selectedAuditLog.actor_email || 'System'}</dd></div>
                <div><dt className="text-muted-foreground">Source</dt><dd>{selectedAuditLog.source || '—'}</dd></div>
                <div><dt className="text-muted-foreground">Target</dt><dd className="break-all">{selectedAuditLog.target_type}/{selectedAuditLog.target_id}</dd></div>
                <div><dt className="text-muted-foreground">IP address</dt><dd className="font-mono">{selectedAuditLog.actor_ip_address || '—'}</dd></div>
              </dl>
              {(selectedAuditLog.changes || selectedAuditLog.new_state) && (
                <div>
                  <div className="mb-1 text-muted-foreground">Changes</div>
                  <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">
                    {JSON.stringify(selectedAuditLog.changes ?? selectedAuditLog.new_state, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Unsaved Changes Dialog */}
      <UnsavedChangesDialog
        open={showPrompt}
        onConfirm={confirmNavigation}
        onCancel={cancelNavigation}
      />
      {confirmDialog}
    </div>
  );
}
