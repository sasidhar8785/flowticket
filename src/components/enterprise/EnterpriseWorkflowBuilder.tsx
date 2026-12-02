import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import AuthContext from '@/contexts/AuthContext';
import { Download, Edit, GitBranch, History, Play, Plus, RefreshCw, Share2, Upload } from 'lucide-react';
import { workflowService, type Workflow } from '@/services/WorkflowService';
import EnhancedWorkflows from '@/components/workflow/EnhancedWorkflows';
import { WorkflowExecutionHistory } from '@/components/workflow/WorkflowExecutionHistory';
import { RunOnTicketDialog, WorkflowRunsDialog } from '@/components/workflow/hub/RunDialogs';
import { TemplateGallery } from '@/components/workflow/WorkflowTemplates';
import { isSavedId } from '@/components/workflow/hub/persist';
import { getErrorMessage } from '@/lib/form-errors';

/**
 * Enterprise workflow studio: library, canvas builder, templates and run history of the workspace on one page.
 * Everything is stored by the workflow service and run by its engine (the earlier version of this page worked on
 * sample data held in the browser).
 */
export const EnterpriseWorkflowBuilder: React.FC = () => {
  const { toast } = useToast();
  // The page also renders where no auth provider exists (tests, embeds): then there is no role to restrict by.
  const userRole: string | null = useContext(AuthContext)?.user?.role || null;

  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState('library');
  const [editing, setEditing] = useState<any | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [runTarget, setRunTarget] = useState<Workflow | null>(null);
  const [historyTarget, setHistoryTarget] = useState<{ id: string; name: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setWorkflows(await workflowService.getWorkflows());
    } catch (e) {
      setLoadError(getErrorMessage(e, 'Could not load workflows.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const open = async (id: string | null) => {
    if (!id) { setEditing(null); setEditorKey((k) => k + 1); setTab('builder'); return; }
    try {
      const full: any = await workflowService.getWorkflow(id);
      setEditing({ ...full, isActive: full.is_active ?? full.status === 'active' });
      setEditorKey((k) => k + 1);
      setTab('builder');
    } catch (e) {
      toast({ title: 'Could not open the workflow', description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
    }
  };

  const exportCurrent = () => {
    if (!editing?.definition) { toast({ title: 'Nothing to export yet', description: 'Open a saved workflow first.' }); return; }
    const blob = new Blob([JSON.stringify({ name: editing.name, description: editing.description, definition: editing.definition }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${String(editing.name || 'workflow').replace(/[^\w-]+/g, '-').toLowerCase()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('The file is larger than 5 MB, which is too big for a workflow export.');
      const parsed = JSON.parse(await file.text());
      const definition = parsed.definition || parsed;
      if (!Array.isArray(definition.nodes) || !Array.isArray(definition.edges)) throw new Error('The file has no workflow steps (nodes and edges).');
      setEditing({ name: parsed.name ? `${parsed.name} (imported)` : 'Imported workflow', description: parsed.description || '', definition, isActive: false });
      setEditorKey((k) => k + 1);
      setTab('builder');
      toast({ title: 'Workflow imported', description: 'Review it, then save.' });
    } catch (e) {
      toast({ title: 'Could not import the file', description: getErrorMessage(e, 'It is not a workflow export.'), variant: 'destructive' });
    }
  };

  const share = async () => {
    if (!isSavedId(editing?.id)) { toast({ title: 'Save the workflow first', description: 'Only saved workflows have an address.' }); return; }
    const url = `${window.location.origin}/workflows?tab=visual&mode=professional&id=${editing.id}`;
    try { await navigator.clipboard.writeText(url); toast({ title: 'Link copied', description: 'People with access to workflows can open it.' }); }
    catch { toast({ title: 'Copy this address', description: url }); }
  };

  if (userRole === 'viewer') {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="text-center">
          <GitBranch className="mx-auto mb-4 h-12 w-12 text-muted-foreground" aria-hidden="true" />
          <h3 className="text-lg font-semibold">Access restricted</h3>
          <p className="text-muted-foreground">You need editor privileges to use the workflow builder.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="builder-enterprise-studio">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">Enterprise workflow studio</h2>
          <p className="text-muted-foreground">Create, run and review the automated workflows of your organization.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" className="min-h-[44px]" onClick={load} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />Refresh
          </Button>
          <Button className="min-h-[44px]" onClick={() => open(null)}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />New workflow</Button>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-6">
        <TabsList className="flex h-auto flex-wrap justify-start gap-1">
          <TabsTrigger value="library" className="min-h-[44px]">My workflows</TabsTrigger>
          <TabsTrigger value="builder" className="min-h-[44px]">Builder</TabsTrigger>
          <TabsTrigger value="templates" className="min-h-[44px]">Templates</TabsTrigger>
          <TabsTrigger value="executions" className="min-h-[44px]">Run history</TabsTrigger>
        </TabsList>

        <TabsContent value="library">
          <Card>
            <CardHeader>
              <CardTitle>Workflow library</CardTitle>
              <CardDescription>Open, run or review the workflows of this workspace.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {loading && [0, 1, 2].map((i) => <Skeleton key={i} className="h-20 w-full" />)}
              {!loading && loadError && (
                <Alert variant="destructive"><AlertTitle>Could not load workflows</AlertTitle><AlertDescription>{loadError}</AlertDescription>
                  <Button variant="outline" className="mt-3 min-h-[44px]" onClick={load}>Try again</Button></Alert>
              )}
              {!loading && !loadError && workflows.length === 0 && (
                <div className="py-10 text-center">
                  <GitBranch className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden="true" />
                  <p className="font-medium">No workflows yet</p>
                  <p className="mb-4 text-sm text-muted-foreground">Start from a template or build one from scratch.</p>
                  <div className="flex justify-center gap-2">
                    <Button className="min-h-[44px]" onClick={() => open(null)}>Build one</Button>
                    <Button variant="outline" className="min-h-[44px]" onClick={() => setTab('templates')}>Browse templates</Button>
                  </div>
                </div>
              )}
              {!loading && workflows.map((w) => (
                <div key={w.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="truncate font-semibold">{w.name}</h4>
                      <Badge variant={w.is_active ? 'default' : 'secondary'}>{w.is_active ? 'Active' : 'Paused'}</Badge>
                    </div>
                    {w.description && <p className="truncate text-sm text-muted-foreground">{w.description}</p>}
                    {w.updated_at && <p className="mt-1 text-sm text-muted-foreground">Updated {new Date(w.updated_at).toLocaleDateString()}</p>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" className="min-h-[44px]" onClick={() => setRunTarget(w)}><Play className="mr-1 h-4 w-4" aria-hidden="true" />Run</Button>
                    <Button size="sm" variant="outline" className="min-h-[44px]" onClick={() => w.id && open(w.id)}><Edit className="mr-1 h-4 w-4" aria-hidden="true" />Edit</Button>
                    <Button size="sm" variant="outline" className="min-h-[44px]" onClick={() => w.id && setHistoryTarget({ id: w.id, name: w.name })}><History className="mr-1 h-4 w-4" aria-hidden="true" />Runs</Button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="builder" className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <input ref={fileInput} type="file" accept="application/json,.json" className="sr-only" aria-label="Import a workflow file" onChange={(e) => { importFile(e.target.files?.[0]); e.target.value = ''; }} />
            <Button variant="outline" className="min-h-[44px]" onClick={() => fileInput.current?.click()}><Upload className="mr-2 h-4 w-4" aria-hidden="true" />Import</Button>
            <Button variant="outline" className="min-h-[44px]" onClick={exportCurrent}><Download className="mr-2 h-4 w-4" aria-hidden="true" />Export</Button>
            <Button variant="outline" className="min-h-[44px]" onClick={share}><Share2 className="mr-2 h-4 w-4" aria-hidden="true" />Share link</Button>
            {editing && <Badge variant="secondary">Editing: {editing.name || 'Untitled'}</Badge>}
          </div>
          <EnhancedWorkflows key={editorKey} workflow={editing || undefined} onSaved={(saved) => { setEditing((cur: any) => ({ ...(cur || {}), ...saved, isActive: saved.is_active ?? saved.status === 'active' })); load(); }} />
        </TabsContent>

        <TabsContent value="templates">
          <TemplateGallery onCreated={(w) => { load(); open(w.id || null); }} />
        </TabsContent>

        <TabsContent value="executions"><WorkflowExecutionHistory /></TabsContent>
      </Tabs>

      <RunOnTicketDialog open={Boolean(runTarget)} onOpenChange={(o) => { if (!o) setRunTarget(null); }} workflowId={runTarget?.id || null} workflowName={runTarget?.name} onStarted={() => load()} />
      <WorkflowRunsDialog open={Boolean(historyTarget)} onOpenChange={(o) => { if (!o) setHistoryTarget(null); }} workflowId={historyTarget?.id || null} workflowName={historyTarget?.name} />
    </div>
  );
};

export default EnterpriseWorkflowBuilder;
