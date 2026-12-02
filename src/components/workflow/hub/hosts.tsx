import React, { useCallback, useMemo, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import type { Node, Edge } from 'reactflow';
import DndProvider from '../DndProvider';
import SimpleBasicWorkflowBuilder from '../SimpleBasicWorkflowBuilder';
import { BasicWorkflowBuilder } from '../BasicWorkflowBuilder';
import { SimpleWorkflowBuilder } from '../SimpleWorkflowBuilder';
import { EnhancedWorkflowBuilder } from '../EnhancedWorkflowBuilderFixed';
import UnifiedWorkflowBuilder from '../UnifiedWorkflowBuilder';
import { EnterpriseWorkflowCanvas } from '../EnterpriseWorkflowCanvas';
import EnhancedWorkflows from '../EnhancedWorkflows';
import { EnterpriseWorkflowBuilder } from '@/components/enterprise/EnterpriseWorkflowBuilder';
import WorkflowErrorBoundary from '../WorkflowErrorBoundary';
import { buildWorkflowDefinition } from '../canvasDefinition';
import { BuilderActions } from './BuilderActions';
import { RunOnTicketDialog } from './RunDialogs';
import { chainToDefinition, definitionToItems, type ChainStep } from './definitions';
import { WorkflowValidationError, isSavedId, saveWorkflow } from './persist';
import type { ResolvedEditor } from './resolveEditor';
import { getErrorMessage } from '@/lib/form-errors';

/** A workflow as the builders edit it (the stored workflow plus fields the builders read). */
export interface EditableWorkflow {
  id?: string;
  name: string;
  description?: string;
  isActive: boolean;
  triggerType?: string;
  definition?: Record<string, any>;
  [key: string]: any;
}

interface HostProps {
  workflow: EditableWorkflow | null;
  resolved?: ResolvedEditor;
  onSaved: (workflow: EditableWorkflow) => void;
}

const normalize = (saved: any, definition: Record<string, any>, fallback: { name: string; description?: string; active: boolean }): EditableWorkflow => ({
  ...saved,
  id: saved?.id,
  name: saved?.name ?? fallback.name,
  description: saved?.description ?? fallback.description,
  isActive: saved?.is_active ?? (saved?.status ? saved.status === 'active' : fallback.active),
  definition: saved?.definition?.nodes ? saved.definition : definition
});

/** Save through the one persistence path every builder shares; shows what is wrong instead of failing silently. */
function usePersist(onSaved: (w: EditableWorkflow) => void, quiet = false) {
  const { toast } = useToast();
  const [problems, setProblems] = useState<string[]>([]);
  const persist = useCallback(async (input: { id?: string | null; name: string; description?: string; active: boolean; definition: Record<string, any>; tags?: string[] }) => {
    try {
      const saved = await saveWorkflow(input);
      setProblems([]);
      const result = normalize(saved, input.definition, { name: input.name, description: input.description, active: input.active });
      if (!quiet) toast({ title: 'Workflow saved', description: input.name });
      onSaved(result);
      return result;
    } catch (e) {
      if (e instanceof WorkflowValidationError) setProblems(e.problems);
      throw e;
    }
  }, [onSaved, toast]);
  return { persist, problems, clear: () => setProblems([]) };
}

const Problems: React.FC<{ problems: string[] }> = ({ problems }) => problems.length === 0 ? null : (
  <Alert variant="destructive" role="alert">
    <AlertTitle>Before this can be saved</AlertTitle>
    <AlertDescription><ul className="list-disc pl-5">{problems.slice(0, 8).map((p) => <li key={p}>{p}</li>)}</ul></AlertDescription>
  </Alert>
);

const asBuilderWorkflow = (w: EditableWorkflow | null, extra: Record<string, any> = {}) => (w ? {
  id: w.id, name: w.name, description: w.description || '', isActive: w.isActive, triggerType: w.triggerType || w.definition?.triggerType,
  builderState: w.definition?.builderState, definition: w.definition, ...extra
} : null);

// ----------------------------------------------------------------------------------------------- basic

export const BasicRulesHost: React.FC<HostProps> = ({ workflow, onSaved }) => {
  const { persist, problems } = usePersist(onSaved);
  const [draft, setDraft] = useState<{ name: string; triggerType: string; conditions: any[]; actions: any[] } | null>(null);
  const definitionOf = (d: { triggerType: string; conditions: any[]; actions: any[] }) => ({
    ...chainToDefinition({
      triggerType: d.triggerType, conditions: d.conditions,
      steps: d.actions.map((a): ChainStep => ({ actionType: a.type, config: { value: a.value, target: a.target } })),
      builder: 'basic', state: { triggerType: d.triggerType }
    }),
    conditions: d.conditions, actions: d.actions
  });
  const initial = workflow ? asBuilderWorkflow(workflow, { conditions: workflow.definition?.conditions || [], actions: workflow.definition?.actions || [] }) : null;
  const onSave = async (data: any) => {
    await persist({ id: workflow?.id, name: data.name, description: data.description, active: data.isActive, definition: definitionOf(data), tags: ['basic-workflow'] });
  };
  return (
    <div className="space-y-4" data-testid="host-basic-rules">
      <Problems problems={problems} />
      <SimpleBasicWorkflowBuilder initialWorkflow={initial} onSave={onSave} onDraftChange={setDraft} />
      <BuilderActions getDefinition={() => (draft ? definitionOf(draft) : workflow?.definition || {})} workflowId={workflow?.id} workflowName={workflow?.name || draft?.name} />
    </div>
  );
};

export const BasicStepsHost: React.FC<HostProps> = ({ workflow, onSaved }) => {
  const { persist, problems } = usePersist(onSaved);
  const initial = workflow ? asBuilderWorkflow(workflow) : null;
  return (
    <div className="space-y-4" data-testid="host-basic-steps">
      <Problems problems={problems} />
      <DndProvider>
        <BasicWorkflowBuilder
          initialWorkflow={initial}
          onSave={async (w) => { await persist({ id: workflow?.id, name: w.name, description: w.description, active: w.isActive, definition: w.definition, tags: w.tags?.length ? w.tags : undefined }); }}
        />
      </DndProvider>
    </div>
  );
};

// ----------------------------------------------------------------------------------------------- unified

export const UnifiedHost: React.FC<HostProps> = ({ workflow, resolved, onSaved }) => {
  const { persist, problems } = usePersist(onSaved);
  const chain = resolved?.chain;
  const initial = workflow ? asBuilderWorkflow(workflow, chain ? {
    triggerType: chain.triggerType,
    builderState: { ...(workflow.definition?.builderState || {}), triggerType: chain.triggerType, scheduleMinutes: chain.triggerConfig.intervalMinutes, conditions: chain.conditions, steps: chain.steps.map((s) => ({ id: s.id, kind: 'action', actionType: s.actionType, config: s.config })) }
  } : {}) : null;
  return (
    <div className="space-y-4" data-testid="host-unified">
      <Problems problems={problems} />
      <UnifiedWorkflowBuilder
        initialWorkflow={initial}
        onSave={async (d) => { await persist({ id: workflow?.id, name: d.name, description: d.description, active: d.isActive, definition: d.definition, tags: ['unified-workflow'] }); }}
      />
    </div>
  );
};

// ----------------------------------------------------------------------------------------------- advanced (drag and drop)

export const AdvancedHost: React.FC<HostProps & { mode: 'designer' | 'list' }> = ({ workflow, mode, onSaved }) => {
  const { persist, problems } = usePersist(onSaved, mode === 'designer'); // the designer announces its own save
  const items = useMemo(() => (workflow?.definition ? definitionToItems(workflow.definition) : undefined), [workflow?.definition]);
  const initial = workflow ? asBuilderWorkflow(workflow, { items }) : null;
  const save = async (w: any) => persist({ id: workflow?.id, name: w.name, description: w.description, active: w.isActive, definition: w.definition, tags: w.tags?.length ? w.tags : undefined });
  return (
    <div className="space-y-4" data-testid={`host-advanced-${mode}`}>
      <Problems problems={problems} />
      <DndProvider>
        {mode === 'designer'
          ? <EnhancedWorkflowBuilder initialWorkflow={initial} onSave={save} />
          : <SimpleWorkflowBuilder initialWorkflow={initial} onSave={async (w) => { await save(w); }} />}
      </DndProvider>
    </div>
  );
};

// ----------------------------------------------------------------------------------------------- visual canvases

export const EnterpriseCanvasHost: React.FC<HostProps> = ({ workflow, onSaved }) => {
  const { persist, problems } = usePersist(onSaved);
  const [name, setName] = useState(workflow?.name || '');
  const [description, setDescription] = useState(workflow?.description || '');
  const [active, setActive] = useState(workflow?.isActive ?? false);
  const [saving, setSaving] = useState(false);
  const [runOpen, setRunOpen] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [savedId, setSavedId] = useState<string | undefined>(workflow?.id);
  const [live, setLive] = useState<{ nodes: Node[]; edges: Edge[] } | null>(null);
  const { toast } = useToast();

  const definitionFor = (nodes: Node[], edges: Edge[]) => {
    const def = buildWorkflowDefinition(nodes, edges);
    return { ...def, metadata: { ...def.metadata, builderType: 'enterprise-canvas', workflowType: 'enterprise-canvas' }, builderState: { builder: 'enterprise-canvas' } };
  };

  const save = async (nodes: Node[], edges: Edge[]) => {
    setSubmitted(true);
    setSaving(true);
    try {
      const saved = await persist({ id: savedId, name, description, active, definition: definitionFor(nodes, edges), tags: ['visual-workflow'] });
      setSavedId(saved.id);
      return saved;
    } catch (e) {
      toast({ title: 'Could not save the workflow', description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
      return null;
    } finally {
      setSaving(false);
    }
  };

  const nodes = (workflow?.definition?.nodes || []) as Node[];
  const edges = (workflow?.definition?.edges || []) as Edge[];

  return (
    <div className="space-y-4" data-testid="host-enterprise-canvas">
      <Card>
        <CardContent className="grid gap-4 pt-6 md:grid-cols-[1fr_1fr_auto]">
          <div className="space-y-1.5">
            <Label htmlFor="canvas-name">Name</Label>
            <Input id="canvas-name" className="h-11" value={name} onChange={(e) => setName(e.target.value)} placeholder="Route VIP tickets" aria-invalid={submitted && !name.trim()} />
            {submitted && !name.trim() && <p role="alert" className="text-sm text-destructive">Give the workflow a name</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="canvas-description">Description</Label>
            <Input id="canvas-description" className="h-11" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What does it do?" />
          </div>
          <div className="flex min-h-[44px] items-end gap-2">
            <Switch id="canvas-active" checked={active} onCheckedChange={setActive} />
            <Label htmlFor="canvas-active" className="pb-3">Active</Label>
          </div>
        </CardContent>
      </Card>
      <Problems problems={problems} />
      {/* On narrow screens the canvas keeps a workable width and the frame scrolls sideways around it */}
      <div className="h-[720px] overflow-x-auto overflow-y-hidden rounded-lg border">
       <div className="h-full min-w-[640px]">
        <WorkflowErrorBoundary>
          <EnterpriseWorkflowCanvas
            workflowId={savedId}
            initialNodes={nodes}
            initialEdges={edges}
            onSave={(n, e) => { setLive({ nodes: n, edges: e }); void save(n, e); }}
            onExecute={async (n, e) => {
              setLive({ nodes: n, edges: e });
              const saved = await save(n, e);
              if (saved?.id) setRunOpen(true);
            }}
          />
        </WorkflowErrorBoundary>
       </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{saving ? 'Saving' : savedId ? 'Saved. Test runs and runs use the saved workflow.' : 'Not saved yet'}</p>
        <div className="flex gap-2">
          <BuilderActions getDefinition={() => (live ? definitionFor(live.nodes, live.edges) : workflow?.definition || {})} workflowId={savedId} workflowName={name} only={['run', 'history']} />
        </div>
      </div>
      <RunOnTicketDialog open={runOpen} onOpenChange={setRunOpen} workflowId={isSavedId(savedId) ? savedId : null} workflowName={name} />
    </div>
  );
};

export const ProfessionalHost: React.FC<HostProps> = ({ workflow, onSaved }) => (
  <EnhancedWorkflows workflow={workflow ? asBuilderWorkflow(workflow) : undefined} onSaved={(w) => onSaved(normalize(w, w.definition || {}, { name: w.name, description: w.description, active: w.is_active }))} />
);

export const StudioHost: React.FC = () => <EnterpriseWorkflowBuilder />;
