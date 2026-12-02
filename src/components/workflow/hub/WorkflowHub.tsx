import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { useEffectiveTenant } from '@/hooks/useTenant';
import { useToast } from '@/hooks/use-toast';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { ListToolbar, FilterSelect, type FilterChip } from '@/components/list';
import { useUrlListState } from '@/hooks/useUrlListState';
import type { ListStateOptions } from '@/lib/list-state';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  AlertCircle, Building2, CalendarClock, Edit, History, Layers, Play, Plus, Search, Settings, ShieldCheck, Sparkles, TestTube, Trash2, Workflow as WorkflowIcon, Zap
} from 'lucide-react';
import { workflowService, type Workflow, type WorkflowSchedule } from '@/services/WorkflowService';
import { WorkflowApprovals } from '../WorkflowApprovals';
import { WorkflowExecutionHistory } from '../WorkflowExecutionHistory';
import { TestRunDialog } from '../TestRunDialog';
import { TemplateGallery } from '../WorkflowTemplates';
import { WorkflowIdProvider } from '../WorkflowIdContext';
import { BUILDER_MODES, isHubTab, type HubTab } from './modes';
import { builderOf, validateDefinition, type BuilderKind } from './definitions';
import { resolveEditor, type ResolvedEditor } from './resolveEditor';
import { RunOnTicketDialog, WorkflowRunsDialog } from './RunDialogs';
import { CustomFieldsPanel } from './CustomFieldsPanel';
import { SettingsPanel } from './SettingsPanel';
import {
  AdvancedHost, BasicRulesHost, BasicStepsHost, EnterpriseCanvasHost, ProfessionalHost, StudioHost, UnifiedHost, type EditableWorkflow
} from './hosts';
import { getErrorMessage } from '@/lib/form-errors';

const TABS: Array<{ value: HubTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { value: 'workflows', label: 'Workflows', icon: WorkflowIcon },
  { value: 'templates', label: 'Templates', icon: Sparkles },
  { value: 'basic', label: 'Basic builder', icon: Layers },
  { value: 'visual', label: 'Visual canvas', icon: Building2 },
  { value: 'unified', label: 'Unified builder', icon: Zap },
  { value: 'advanced', label: 'Advanced builder', icon: Layers },
  { value: 'custom-fields', label: 'Custom fields', icon: Layers },
  { value: 'approvals', label: 'Approvals', icon: ShieldCheck },
  { value: 'runs', label: 'Run history', icon: History },
  { value: 'settings', label: 'Settings', icon: Settings }
];

const SUB_MODES: Partial<Record<HubTab, Array<{ value: string; label: string; hint: string }>>> = {
  basic: [
    { value: 'rules', label: 'Rule builder', hint: 'If these conditions match, then do these actions' },
    { value: 'steps', label: 'Step list', hint: 'Drag a short list of conditions, actions and notifications' }
  ],
  visual: [
    { value: 'enterprise', label: 'Enterprise canvas', hint: 'Flow canvas with every node type, branches, loops and delays' },
    { value: 'professional', label: 'Professional canvas', hint: 'Free-form designer with a settings panel' },
    { value: 'studio', label: 'Enterprise studio', hint: 'Library, builder, templates and runs on one page' }
  ],
  advanced: [
    { value: 'designer', label: 'Designer', hint: 'Drag-and-drop canvas with validation, testing and metrics' },
    { value: 'list', label: 'Full step list', hint: 'The complete list builder with every condition, action and notification' }
  ]
};

const TRIGGER_LABEL: Record<string, string> = {
  ticket_created: 'Ticket created', ticket_updated: 'Ticket updated', status_changed: 'Status changed', priority_changed: 'Priority changed',
  user_assigned: 'Ticket assigned', ticket_closed: 'Ticket closed', assignee_changed: 'Assignee changed', comment_added: 'Comment added', customer_tier_changed: 'Customer tier changed', sla_breach: 'SLA breach', escalation_due: 'Escalation due', schedule: 'Schedule', manual: 'Manual', webhook: 'Webhook', api_call: 'API call'
};

interface ListItem extends Workflow { triggerLabel: string; nodeCount: number }

export interface WorkflowHubProps {
  /** Tab to show when the address has no ?tab= (the older page addresses use this). */
  defaultTab?: HubTab;
  defaultMode?: string;
}

/**
 * The Workflows area: list, templates, every builder, custom field tools, approvals, run history and settings.
 * Address parameters: ?tab=, ?mode= (builder variant) and ?id= (workflow to edit) make every view linkable.
 */
const WORKFLOW_STATUSES = [
  { value: 'active', label: 'Active' },
  { value: 'paused', label: 'Paused' },
  { value: 'draft', label: 'Draft' },
];
const WORKFLOW_LIST_OPTIONS: ListStateOptions = {
  prefix: 'wf',
  filters: { status: { allowed: ['active', 'paused', 'draft'] }, trigger: {} },
  sorts: ['updated', 'name'],
  defaultSort: 'updated',
  defaultDir: 'desc',
};

export const WorkflowHub: React.FC<WorkflowHubProps> = ({ defaultTab = 'workflows', defaultMode }) => {
  const { toast } = useToast();
  const { confirm: confirmAction, confirmDialog } = useConfirm();
  const { tenantName } = useEffectiveTenant();
  const [params, setParams] = useSearchParams();

  const tab: HubTab = isHubTab(params.get('tab')) ? (params.get('tab') as HubTab) : defaultTab;
  const mode = params.get('mode') || defaultMode || SUB_MODES[tab]?.[0]?.value;
  const idParam = params.get('id');

  const [items, setItems] = useState<ListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The library is loaded whole, so it is searched, filtered and sorted here; the address keeps the view (prefix wf_)
  const wfList = useUrlListState(WORKFLOW_LIST_OPTIONS);
  const query = wfList.state.q;
  const [schedules, setSchedules] = useState<Record<string, WorkflowSchedule>>({});
  const [pending, setPending] = useState(0);

  const [editing, setEditing] = useState<EditableWorkflow | null>(null);
  const [resolved, setResolved] = useState<ResolvedEditor | undefined>();
  const [editorKey, setEditorKey] = useState(0);
  const [editorLoading, setEditorLoading] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);

  const [runTarget, setRunTarget] = useState<Workflow | null>(null);
  const [runsTarget, setRunsTarget] = useState<Workflow | null>(null);
  const [testTarget, setTestTarget] = useState<{ workflow: Workflow; definition: Record<string, any> } | null>(null);
  const [chooserOpen, setChooserOpen] = useState(false);

  const go = useCallback((next: { tab: HubTab; mode?: string; id?: string | null }, replace = false) => {
    const p = new URLSearchParams();
    if (next.tab !== 'workflows') p.set('tab', next.tab);
    if (next.mode) p.set('mode', next.mode);
    if (next.id) p.set('id', next.id);
    setParams(p, { replace });
  }, [setParams]);

  // ------------------------------------------------------------------------------------------------ list

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const rows = await workflowService.getWorkflows();
      setItems(rows.map((w: any) => ({
        ...w,
        triggerLabel: TRIGGER_LABEL[w.definition?.triggerType || w.trigger_type] || String(w.trigger_type || 'Manual').replace(/_/g, ' '),
        nodeCount: Array.isArray(w.definition?.nodes) ? w.definition.nodes.length : Array.isArray(w.actions) ? w.actions.length : 0
      })));
      workflowService.getSchedules().then((r) => setSchedules(Object.fromEntries(r.map((s) => [s.workflowId, s])))).catch(() => setSchedules({}));
      workflowService.getApprovals('pending').then((r) => setPending(r.filter((a) => a.canDecide).length)).catch(() => setPending(0));
    } catch (e) {
      setLoadError(getErrorMessage(e, 'Could not load workflows.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { document.title = 'Workflows | Flow Ticket Verse'; load(); }, [load]);

  // ------------------------------------------------------------------------------------------------ editing

  const openInBuilder = useCallback(async (id: string, replace = false) => {
    setEditorLoading(true);
    setEditorError(null);
    try {
      const full: any = await workflowService.getWorkflow(id);
      if (!full) throw new Error('This workflow no longer exists.');
      const definition = full.definition || {};
      const r = resolveEditor(definition);
      setEditing({ ...full, id: full.id || id, isActive: full.is_active ?? full.status === 'active', triggerType: definition.triggerType || full.trigger_type });
      setResolved(r);
      setEditorKey((k) => k + 1);
      const m = BUILDER_MODES[r.kind];
      go({ tab: m.tab, mode: m.mode, id }, replace);
      if (r.fallback) toast({ title: 'Opened in the visual canvas', description: 'This workflow uses more than the builder it came from can show.' });
    } catch (e) {
      setEditorError(getErrorMessage(e, 'Could not open the workflow.'));
    } finally {
      setEditorLoading(false);
    }
  }, [go, toast]);

  // open the workflow named by ?id= (deep link, reload, back button)
  useEffect(() => {
    if (idParam && editing?.id !== idParam && !editorLoading) openInBuilder(idParam, true);
  }, [idParam]); // eslint-disable-line react-hooks/exhaustive-deps

  const startNew = (tabTarget: HubTab, modeTarget?: string) => {
    setEditing(null);
    setResolved(undefined);
    setEditorError(null);
    setEditorKey((k) => k + 1);
    go({ tab: tabTarget, mode: modeTarget });
    setChooserOpen(false);
  };

  const onSaved = useCallback((w: EditableWorkflow) => {
    setEditing(w);
    if (w.id && idParam !== w.id) go({ tab, mode: mode || undefined, id: w.id }, true);
    load();
  }, [go, idParam, load, tab, mode]);

  const onTemplateCreated = async (w: Workflow, builder: BuilderKind) => {
    await load();
    if (w.id) await openInBuilder(w.id);
    void builder;
  };

  // ------------------------------------------------------------------------------------------------ list actions

  const toggle = async (w: ListItem, active: boolean) => {
    try {
      await workflowService.toggleWorkflowStatus(w.id!);
      setItems((prev) => prev.map((x) => (x.id === w.id ? { ...x, is_active: active } : x)));
      toast({ title: active ? 'Workflow activated' : 'Workflow paused', description: w.name });
    } catch (e) {
      toast({ title: 'Could not update the workflow', description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
    }
  };

  const remove = async (w: ListItem) => {
    if (!(await confirmAction({ title: 'Delete this workflow?', description: 'Its configuration and history will be removed. This cannot be undone.', confirmLabel: 'Delete workflow', destructive: true }))) return;
    try {
      await workflowService.deleteWorkflow(w.id!);
      setItems((prev) => prev.filter((x) => x.id !== w.id));
      if (editing?.id === w.id) startNew('workflows');
      toast({ title: 'Workflow deleted', description: w.name });
    } catch (e) {
      toast({ title: 'Could not delete the workflow', description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
    }
  };

  const testSaved = async (w: ListItem) => {
    try {
      const full: any = await workflowService.getWorkflow(w.id!);
      setTestTarget({ workflow: w, definition: full?.definition || {} });
    } catch (e) {
      toast({ title: 'Could not load the workflow', description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
    }
  };

  const wfStatusOf = (w: ListItem) => (w.is_active ? 'active' : (w as any).status === 'draft' ? 'draft' : 'paused');
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const { status, trigger } = wfList.state.filters;
    const rows = items.filter((w) => (!q || `${w.name} ${w.description || ''} ${w.triggerLabel}`.toLowerCase().includes(q))
      && (!status || wfStatusOf(w) === status) && (!trigger || w.triggerLabel === trigger));
    const sign = wfList.state.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => (wfList.state.sort === 'name'
      ? a.name.localeCompare(b.name)
      : (Date.parse(a.updated_at || '') || 0) - (Date.parse(b.updated_at || '') || 0)) * sign);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, query, wfList.state.filters, wfList.state.sort, wfList.state.dir]);
  const triggerOptions = useMemo(() => [...new Set(items.map((w) => w.triggerLabel).filter(Boolean))].map((value) => ({ value, label: value })), [items]);
  const wfChips = useMemo<FilterChip[]>(() => {
    const out: FilterChip[] = [];
    if (query) out.push({ key: 'q', label: `Search: “${query}”`, onRemove: () => wfList.setQuery('') });
    if (wfList.state.filters.status) out.push({ key: 'status', label: `Status: ${WORKFLOW_STATUSES.find((o) => o.value === wfList.state.filters.status)?.label}`, onRemove: () => wfList.setFilter('status', '') });
    if (wfList.state.filters.trigger) out.push({ key: 'trigger', label: `Trigger: ${wfList.state.filters.trigger}`, onRemove: () => wfList.setFilter('trigger', '') });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, wfList.state.filters]);

  // ------------------------------------------------------------------------------------------------ builder tab bodies

  const subModes = SUB_MODES[tab];
  const builderBanner = (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {editing ? <Badge variant="secondary">Editing: {editing.name || 'Untitled'}</Badge> : <Badge variant="outline">New workflow</Badge>}
        {editing && resolved?.fallback && <Badge variant="outline">Opened in a different builder</Badge>}
      </div>
      {editing && <Button variant="outline" className="min-h-[44px]" onClick={() => startNew(tab, mode || undefined)}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Start a new workflow</Button>}
    </div>
  );

  // Free-form canvases need room for dragging nodes; on small screens they stay usable (pan and scroll) with a hint.
  const canvasHint = (tab === 'visual' || (tab === 'advanced' && mode !== 'list')) && (
    <p className="mb-4 rounded-lg border bg-muted/50 p-3 text-sm text-muted-foreground lg:hidden" data-testid="canvas-size-hint">
      The canvas is easiest to use on a larger screen. You can still view it here: scroll or drag to move around it.
    </p>
  );

  const subModePicker = subModes && (
    <div className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-label="Builder style">
      {subModes.map((m) => (
        <button
          key={m.value}
          type="button"
          role="radio"
          aria-checked={mode === m.value}
          onClick={() => {
            // keep the workflow only when it belongs to the chosen builder; otherwise switch builders on a blank page
            if (editing && editing.id) go({ tab, mode: m.value, id: editing.id });
            else go({ tab, mode: m.value });
            setEditorKey((k) => k + 1);
          }}
          className={`min-h-[44px] rounded-lg border p-3 text-left transition-colors ${mode === m.value ? 'border-primary bg-primary/5' : 'hover:bg-muted/60'}`}
        >
          <span className="block text-sm font-medium">{m.label}</span>
          <span className="block text-sm text-muted-foreground">{m.hint}</span>
        </button>
      ))}
    </div>
  );

  const hostProps = { workflow: editing, resolved, onSaved };

  const builderBody = (() => {
    if (editorLoading) return <Skeleton className="h-96 w-full" />;
    if (editorError) return (
      <Alert variant="destructive"><AlertTitle>Could not open the workflow</AlertTitle>
        <AlertDescription>{editorError}<Button variant="outline" className="mt-3 block min-h-[44px]" onClick={() => idParam && openInBuilder(idParam)}>Try again</Button></AlertDescription></Alert>
    );
    // the workflow was made in another builder: show the builder that fits it, whatever tab was asked for
    const keyBase = `${tab}-${mode}-${editorKey}`;
    switch (tab) {
      case 'basic': return mode === 'steps' ? <BasicStepsHost key={keyBase} {...hostProps} /> : <BasicRulesHost key={keyBase} {...hostProps} />;
      case 'unified': return <UnifiedHost key={keyBase} {...hostProps} />;
      case 'advanced': return <AdvancedHost key={keyBase} {...hostProps} mode={mode === 'list' ? 'list' : 'designer'} />;
      case 'visual':
        if (mode === 'professional') return <ProfessionalHost key={keyBase} {...hostProps} />;
        if (mode === 'studio') return <StudioHost key={keyBase} />;
        return <EnterpriseCanvasHost key={keyBase} {...hostProps} />;
      default: return null;
    }
  })();

  const isBuilderTab = ['basic', 'visual', 'unified', 'advanced'].includes(tab);

  return (
    <div className="page-wide space-y-6 py-2" data-testid="workflow-hub">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="mb-1 flex items-center gap-2"><Building2 className="h-5 w-5 text-muted-foreground" aria-hidden="true" /><span className="text-sm text-muted-foreground">{tenantName}</span></div>
          <h1 className="text-3xl font-semibold tracking-tight">Workflows</h1>
          <p className="max-w-2xl text-muted-foreground">Automate ticket handling. Start from a template, or build with rules, a step list, a unified form or a visual canvas.</p>
        </div>
        <Button className="min-h-[44px]" onClick={() => setChooserOpen(true)}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Create workflow</Button>
      </div>

      {chooserOpen && (
        <Card>
          <CardContent className="space-y-3 pt-6">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">How do you want to build it?</h2>
              <Button variant="ghost" className="min-h-[44px]" onClick={() => setChooserOpen(false)}>Cancel</Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {[
                { t: 'templates' as HubTab, m: undefined, label: 'From a template', hint: 'A working workflow you can adjust' },
                { t: 'basic' as HubTab, m: 'rules', label: 'Basic rule', hint: 'If conditions match, do actions' },
                { t: 'unified' as HubTab, m: undefined, label: 'Unified form', hint: 'One form that grows with your needs' },
                { t: 'visual' as HubTab, m: 'enterprise', label: 'Visual canvas', hint: 'Branches, loops, delays and every action' },
                { t: 'visual' as HubTab, m: 'professional', label: 'Professional canvas', hint: 'Free-form designer' },
                { t: 'advanced' as HubTab, m: 'designer', label: 'Advanced designer', hint: 'Drag-and-drop with testing and metrics' }
              ].map((o) => (
                <button key={o.label} type="button" className="min-h-[44px] rounded-lg border p-4 text-left hover:bg-muted/60" onClick={() => (o.t === 'templates' ? (setChooserOpen(false), go({ tab: 'templates' })) : startNew(o.t, o.m))}>
                  <span className="block font-medium">{o.label}</span>
                  <span className="block text-sm text-muted-foreground">{o.hint}</span>
                </button>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <Tabs value={tab} onValueChange={(v) => { const next = v as HubTab; if (['basic', 'visual', 'unified', 'advanced'].includes(next) && editing?.id) { const m = BUILDER_MODES[resolved?.kind || 'enterprise-canvas']; go(m.tab === next ? { tab: next, mode: m.mode, id: editing.id } : { tab: next, mode: SUB_MODES[next]?.[0]?.value }); } else go({ tab: next, mode: SUB_MODES[next]?.[0]?.value }); }} className="w-full">
        <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1" aria-label="Workflow areas">
          {TABS.map(({ value, label, icon: Icon }) => (
            <TabsTrigger key={value} value={value} className="flex min-h-[44px] items-center gap-2">
              <Icon className="h-4 w-4" aria-hidden="true" />{label}
              {value === 'approvals' && pending > 0 && <Badge className="ml-1 bg-amber-500 text-white">{pending}</Badge>}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="workflows" className="mt-6 space-y-4">
          <ListToolbar
            query={query}
            onQueryChange={wfList.setQuery}
            searchLabel="Search workflows"
            searchPlaceholder="Search workflows"
            chips={wfChips}
            onClearAll={wfList.clearFilters}
            summary={loading ? 'Loading' : `${shown.length} of ${items.length} workflows`}
            actions={
              <Select value={`${wfList.state.sort}:${wfList.state.dir}`} onValueChange={(v) => { const [f, d] = v.split(':'); wfList.setSort(f, d as 'asc' | 'desc'); }}>
                <SelectTrigger className="h-11 w-full sm:w-[13rem]" aria-label="Sort workflows"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="updated:desc">Recently updated</SelectItem>
                  <SelectItem value="updated:asc">Least recently updated</SelectItem>
                  <SelectItem value="name:asc">Name A to Z</SelectItem>
                  <SelectItem value="name:desc">Name Z to A</SelectItem>
                </SelectContent>
              </Select>
            }
          >
            <FilterSelect label="Status" anyLabel="Any status" value={wfList.state.filters.status} onChange={(v) => wfList.setFilter('status', v)} options={WORKFLOW_STATUSES} />
            {triggerOptions.length > 1 && <FilterSelect label="Trigger" anyLabel="Any trigger" value={wfList.state.filters.trigger} onChange={(v) => wfList.setFilter('trigger', v)} options={triggerOptions} />}
          </ListToolbar>

          {loading && [0, 1, 2].map((i) => <Skeleton key={i} className="h-28 w-full" />)}

          {!loading && loadError && (
            <Alert variant="destructive"><AlertCircle className="h-4 w-4" /><AlertTitle>Could not load workflows</AlertTitle>
              <AlertDescription>{loadError}<Button variant="outline" className="mt-3 block min-h-[44px]" onClick={load}>Try again</Button></AlertDescription></Alert>
          )}

          {!loading && !loadError && items.length === 0 && (
            <Card><CardContent className="py-12 text-center">
              <Zap className="mx-auto mb-4 h-12 w-12 text-muted-foreground" aria-hidden="true" />
              <h3 className="mb-1 text-lg font-medium">No workflows yet</h3>
              <p className="mb-4 text-muted-foreground">Automate routine ticket handling. Start from a template or build your own.</p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button className="min-h-[44px]" onClick={() => go({ tab: 'templates' })}><Sparkles className="mr-2 h-4 w-4" aria-hidden="true" />Browse templates</Button>
                <Button variant="outline" className="min-h-[44px]" onClick={() => setChooserOpen(true)}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Build one</Button>
              </div>
            </CardContent></Card>
          )}

          {!loading && !loadError && items.length > 0 && shown.length === 0 && (
            <Card><CardContent className="flex flex-col items-center gap-2 py-8 text-center" role="status">
              <p className="font-medium">No workflows match your filters</p>
              <p className="text-sm text-muted-foreground">Try a different search or remove a filter.</p>
              <Button variant="outline" className="mt-2 h-11" onClick={wfList.clearFilters}>Clear filters</Button>
            </CardContent></Card>
          )}

          <div className="grid gap-4 2xl:grid-cols-2">
            {shown.map((w) => {
              const sched = schedules[w.id!];
              const kind = builderOf((w as any).definition);
              return (
                <Card key={w.id} data-testid={`workflow-${w.id}`}>
                  <CardContent className="space-y-3 pt-6">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="truncate text-lg font-semibold">{w.name}</h3>
                          <Badge variant="outline">{w.triggerLabel}</Badge>
                          <Badge variant={w.is_active ? 'default' : 'secondary'}>{w.is_active ? 'Active' : (w as any).status === 'draft' ? 'Draft' : 'Paused'}</Badge>
                          {(w as any).definition && <Badge variant="outline">{BUILDER_MODES[kind].label}</Badge>}
                        </div>
                        {w.description && <p className="line-clamp-2 text-sm text-muted-foreground">{w.description}</p>}
                        <p className="text-sm text-muted-foreground">
                          {w.nodeCount} {w.nodeCount === 1 ? 'step' : 'steps'}{w.updated_at ? ` · updated ${new Date(w.updated_at).toLocaleString()}` : ''}
                        </p>
                        {sched && (sched.status === 'invalid'
                          ? <p className="flex items-center text-sm text-destructive"><AlertCircle className="mr-1 h-4 w-4" aria-hidden="true" />Schedule is invalid: {sched.lastError}</p>
                          : <p className="flex items-center text-sm text-muted-foreground"><CalendarClock className="mr-1 h-4 w-4" aria-hidden="true" />{sched.nextRunAt ? `Next run ${new Date(sched.nextRunAt).toLocaleString()}` : 'Scheduled'}{sched.lastRunAt ? ` · last ran ${new Date(sched.lastRunAt).toLocaleString()}${sched.lastStatus === 'failed' ? ' (failed)' : ''}` : ''}</p>)}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex min-h-[44px] items-center gap-2 pr-2">
                          <Switch id={`active-${w.id}`} aria-label={`${w.is_active ? 'Pause' : 'Activate'} ${w.name}`} checked={w.is_active} onCheckedChange={(c) => toggle(w, c)} />
                        </div>
                        <Button variant="outline" className="min-h-[44px]" onClick={() => testSaved(w)} aria-label={`Test run ${w.name}`}><TestTube className="mr-2 h-4 w-4" aria-hidden="true" />Test</Button>
                        <Button variant="outline" className="min-h-[44px]" onClick={() => setRunTarget(w)} aria-label={`Run ${w.name}`}><Play className="mr-2 h-4 w-4" aria-hidden="true" />Run</Button>
                        <Button variant="outline" className="min-h-[44px]" onClick={() => setRunsTarget(w)} aria-label={`Runs of ${w.name}`}><History className="mr-2 h-4 w-4" aria-hidden="true" />Runs</Button>
                        <Button variant="outline" className="min-h-[44px]" onClick={() => openInBuilder(w.id!)} aria-label={`Edit ${w.name}`}><Edit className="mr-2 h-4 w-4" aria-hidden="true" />Edit</Button>
                        <Button variant="outline" size="icon" className="h-11 w-11 text-destructive hover:text-destructive" onClick={() => remove(w)} aria-label={`Delete ${w.name}`}><Trash2 className="h-4 w-4" /></Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </TabsContent>

        <TabsContent value="templates" className="mt-6">
          <TemplateGallery includeShared onCreated={onTemplateCreated} />
        </TabsContent>

        {(['basic', 'visual', 'unified', 'advanced'] as HubTab[]).map((t) => (
          <TabsContent key={t} value={t} className="mt-6">
            {isBuilderTab && tab === t && (
              <WorkflowIdProvider workflowId={editing?.id}>
                {!(tab === 'visual' && mode === 'studio') && builderBanner}
                {subModePicker}
                {canvasHint}
                <div className="min-w-0 max-w-full">{builderBody}</div>
              </WorkflowIdProvider>
            )}
          </TabsContent>
        ))}

        <TabsContent value="custom-fields" className="mt-6"><CustomFieldsPanel onStartBuilding={() => go({ tab: 'unified' })} /></TabsContent>
        <TabsContent value="approvals" className="mt-6"><WorkflowApprovals onPendingCount={setPending} /></TabsContent>
        <TabsContent value="runs" className="mt-6"><WorkflowExecutionHistory /></TabsContent>
        <TabsContent value="settings" className="mt-6"><SettingsPanel /></TabsContent>
      </Tabs>

      <RunOnTicketDialog open={Boolean(runTarget)} onOpenChange={(o) => { if (!o) setRunTarget(null); }} workflowId={runTarget?.id || null} workflowName={runTarget?.name} onStarted={() => load()} />
      <WorkflowRunsDialog open={Boolean(runsTarget)} onOpenChange={(o) => { if (!o) setRunsTarget(null); }} workflowId={runsTarget?.id || null} workflowName={runsTarget?.name} />
      <TestRunDialog open={Boolean(testTarget)} onOpenChange={(o) => { if (!o) setTestTarget(null); }} definition={testTarget?.definition || {}} settingsProblems={testTarget ? validateDefinition(testTarget.definition as any) : []} />
      {confirmDialog}
    </div>
  );
};

export default WorkflowHub;
