import React, { useEffect, useMemo, useState } from 'react';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Loader2, Save } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import ProfessionalWorkflowCanvas, { type WorkflowNode, type WorkflowConnection } from './ProfessionalWorkflowCanvas';
import { WorkflowCanvas, type WorkflowItem } from './WorkflowCanvas';
import { NodeInspector } from './hub/NodeInspector';
import { BuilderActions } from './hub/BuilderActions';
import { RunOnTicketDialog } from './hub/RunDialogs';
import { definitionToItems, definitionToPro, itemsToDefinition, proToDefinition } from './hub/definitions';
import { WorkflowValidationError, isSavedId, problemsFor, saveWorkflow } from './hub/persist';
import { readActionConfig, summarizeAction } from './actionCatalog';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import { getErrorMessage } from '@/lib/form-errors';

interface EnhancedWorkflowsProps {
  /** A stored workflow (as returned by the workflow service) to edit; omit to start a new one. */
  workflow?: any;
  /** Called after every successful save with the stored workflow. */
  onSaved?: (workflow: any) => void;
  /** Start in the older drag-and-drop canvas instead of the professional one. */
  legacy?: boolean;
}

const NEW_NODES: WorkflowNode[] = [
  { id: 'trigger-1', type: 'trigger', name: 'Ticket created', position: { x: 80, y: 120 }, size: { width: 200, height: 100 }, data: { config: { triggerType: 'ticket_created' } } }
];

/**
 * The professional (draw.io style) designer and the legacy drag-and-drop canvas on one page. Both save the graph
 * the workflow engine runs; select a step to edit its settings; Test run, Run and Run history use the real engine.
 */
export const EnhancedWorkflows: React.FC<EnhancedWorkflowsProps> = ({ workflow, onSaved, legacy = false }) => {
  const { toast } = useToast();
  const def = workflow?.definition;
  const [useProfessional, setUseProfessional] = useState(!legacy);
  const [name, setName] = useState(workflow?.name || '');
  const [description, setDescription] = useState(workflow?.description || '');
  const [active, setActive] = useState(workflow ? (workflow.isActive ?? workflow.status === 'active') : true);
  const [nodes, setNodes] = useState<WorkflowNode[]>(() => (def?.nodes?.length ? definitionToPro(def).nodes : NEW_NODES));
  const [connections, setConnections] = useState<WorkflowConnection[]>(() => (def?.nodes?.length ? definitionToPro(def).connections : []));
  const [items, setItems] = useState<WorkflowItem[]>(() => (def?.nodes?.length ? definitionToItems(def) : []));
  const [selected, setSelected] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [savedId, setSavedId] = useState<string | null>(isSavedId(workflow?.id) ? workflow.id : null);
  const [runOpen, setRunOpen] = useState(false);
  const snapshot = (n: string, d: string, a: boolean, df: unknown) => JSON.stringify({ n, d, a, df });
  const [baseline, setBaseline] = useState<string | null>(null);

  useEffect(() => {
    if (!workflow?.id) return;
    setName(workflow.name || '');
    setDescription(workflow.description || '');
    setActive(workflow.isActive ?? workflow.status === 'active');
    if (isSavedId(workflow.id)) setSavedId(workflow.id);
    if (workflow.definition?.nodes?.length) {
      const pro = definitionToPro(workflow.definition);
      setNodes(pro.nodes); setConnections(pro.connections); setItems(definitionToItems(workflow.definition));
    }
  }, [workflow?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const getDefinition = () => (useProfessional ? proToDefinition(nodes, connections) : itemsToDefinition(items, 'classic'));
  const definition = useMemo(getDefinition, [useProfessional, nodes, connections, items]); // eslint-disable-line react-hooks/exhaustive-deps

  // nodes shown on the canvas carry a one line summary of what they do
  const shownNodes = useMemo(() => nodes.map((n) => {
    const cfg = n.data?.config || {};
    const summary = n.type === 'action' ? (() => { const r = readActionConfig(cfg); return summarizeAction(r.actionType, r.values); })()
      : n.type === 'trigger' ? String(cfg.triggerType || '').replace(/_/g, ' ')
      : n.type === 'condition' ? [cfg.field, cfg.operator, cfg.value].filter(Boolean).join(' ') : '';
    return { ...n, data: { ...n.data, summary } };
  }), [nodes]);

  // unsaved-changes protection: the first render after load/save is the baseline
  const current = snapshot(name, description, active, definition);
  useEffect(() => { if (baseline === null) setBaseline(current); }, [baseline, current]);
  useEffect(() => { setBaseline(null); }, [workflow?.id]);
  const dirty = baseline !== null && baseline !== current;
  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({ when: dirty });

  const selectedNode = selected.length === 1 ? nodes.find((n) => n.id === selected[0]) : undefined;

  const switchCanvas = (professional: boolean) => {
    if (professional === useProfessional) return;
    if (professional) {
      const pro = definitionToPro(itemsToDefinition(items, 'classic'));
      if (pro.nodes.length) { setNodes(pro.nodes); setConnections(pro.connections); }
    } else {
      setItems(definitionToItems(proToDefinition(nodes, connections)));
    }
    setSelected([]);
    setUseProfessional(professional);
  };

  const handleSave = async () => {
    setShowErrors(true);
    const found = problemsFor({ name, definition });
    setProblems(found);
    if (found.length) {
      toast({ title: 'Fix these before saving', description: found[0], variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      const saved = await saveWorkflow({ id: savedId, name, description, active, definition: { ...definition, metadata: { ...definition.metadata, builderType: useProfessional ? 'professional' : 'classic' }, builderState: { ...definition.builderState, builder: useProfessional ? 'professional' : 'classic' } } });
      setSavedId(saved.id || null);
      setBaseline(current);
      toast({ title: 'Workflow saved', description: name });
      onSaved?.({ ...saved, definition });
    } catch (e) {
      if (e instanceof WorkflowValidationError) setProblems(e.problems);
      toast({ title: 'Could not save the workflow', description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const updateNode = (patch: { label?: string; config?: Record<string, any> }) => {
    if (!selectedNode) return;
    setNodes((prev) => prev.map((n) => (n.id === selectedNode.id ? { ...n, name: patch.label ?? n.name, data: { ...n.data, config: patch.config ?? n.data?.config } } : n)));
  };

  return (
    <DndProvider backend={HTML5Backend}>
      <div className="space-y-4" data-testid="builder-professional">
        <Card>
          <CardContent className="grid gap-4 pt-6 md:grid-cols-[1fr_1fr_auto]">
            <div className="space-y-1.5">
              <Label htmlFor="designer-name">Name</Label>
              <Input id="designer-name" className="h-11" value={name} onChange={(e) => setName(e.target.value)} placeholder="Escalate overdue tickets" aria-invalid={showErrors && !name.trim()} />
              {showErrors && !name.trim() && <p role="alert" className="text-sm text-destructive">Give the workflow a name</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="designer-description">Description</Label>
              <Input id="designer-description" className="h-11" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What does it do?" />
            </div>
            <div className="flex flex-wrap items-end gap-4">
              <div className="flex min-h-[44px] items-center gap-2">
                <Switch id="designer-active" checked={active} onCheckedChange={setActive} />
                <Label htmlFor="designer-active">Active</Label>
              </div>
              <div className="flex min-h-[44px] items-center gap-2">
                <Label htmlFor="canvas-mode">Legacy canvas</Label>
                <Switch id="canvas-mode" checked={useProfessional} onCheckedChange={switchCanvas} aria-label="Use the professional canvas" />
                <Label htmlFor="canvas-mode">Professional canvas</Label>
              </div>
            </div>
          </CardContent>
        </Card>

        <div className={useProfessional ? 'grid gap-4 lg:grid-cols-[1fr_340px]' : ''}>
          <div className="h-[640px] overflow-x-auto overflow-y-hidden rounded-lg border bg-card">
           <div className="h-full min-w-[640px]">
            {useProfessional ? (
              <ProfessionalWorkflowCanvas
                nodes={shownNodes}
                connections={connections}
                onNodesChange={(next) => setNodes((prev) => (typeof next === 'function' ? next(prev) : next))}
                onConnectionsChange={setConnections}
                onSave={handleSave}
                onExecute={() => { if (savedId) setRunOpen(true); else toast({ title: 'Save first', description: 'Save the workflow, then run it.' }); }}
                onSelectionChange={setSelected}
              />
            ) : (
              <div className="h-full overflow-auto">
                <WorkflowCanvas
                  workflowItems={items}
                  setWorkflowItems={setItems}
                  onSave={handleSave}
                  onExecute={() => { if (savedId) setRunOpen(true); else toast({ title: 'Save first', description: 'Save the workflow, then run it.' }); }}
                />
              </div>
            )}
           </div>
          </div>

          {useProfessional && (
            <Card className="max-h-[640px] overflow-y-auto">
              <CardHeader><CardTitle className="text-base">{selectedNode ? 'Step settings' : 'Settings'}</CardTitle></CardHeader>
              <CardContent>
                {selectedNode ? (
                  <NodeInspector
                    key={selectedNode.id}
                    node={{ id: selectedNode.id, type: selectedNode.type, label: selectedNode.name, config: selectedNode.data?.config || {} }}
                    onChange={updateNode}
                    showErrors
                    onDelete={() => {
                      setNodes((prev) => prev.filter((n) => n.id !== selectedNode.id));
                      setConnections((prev) => prev.filter((c) => c.from !== selectedNode.id && c.to !== selectedNode.id));
                      setSelected([]);
                    }}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">Select a step on the canvas to edit it. Drag from a green dot to a blue dot to connect steps. A condition has a true and a false output.</p>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        {showErrors && problems.length > 0 && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>
              <p className="mb-1 font-medium">Before this can be saved</p>
              <ul className="list-disc pl-5">{problems.slice(0, 6).map((p) => <li key={p}>{p}</li>)}</ul>
            </AlertDescription>
          </Alert>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-sm text-muted-foreground">
            <Badge variant="outline">{useProfessional ? nodes.length : items.length} steps</Badge>
            <Badge variant="outline">{useProfessional ? connections.length : items.reduce((n, i) => n + (i.connections?.length || 0), 0)} connections</Badge>
            <span>{dirty ? 'Unsaved changes' : savedId ? 'Saved' : 'Not saved yet'}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <BuilderActions getDefinition={getDefinition} workflowId={savedId} workflowName={name} />
            <Button type="button" className="min-h-[44px]" onClick={handleSave} disabled={saving}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="mr-2 h-4 w-4" aria-hidden="true" />}
              {saving ? 'Saving' : 'Save workflow'}
            </Button>
          </div>
        </div>
        <RunOnTicketDialog open={runOpen} onOpenChange={setRunOpen} workflowId={savedId} workflowName={name} />
        <UnsavedChangesDialog open={showPrompt} onConfirm={confirmNavigation} onCancel={cancelNavigation} />
      </div>
    </DndProvider>
  );
};

export default EnhancedWorkflows;
