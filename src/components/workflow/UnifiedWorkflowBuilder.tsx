import React, { useEffect, useMemo, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { Plus, X, Save, Settings, Zap, Eye, EyeOff, Loader2, AlertTriangle, Flag } from 'lucide-react';
import { customFieldsService, type CustomField } from '@/services/CustomFieldsService';
import { ACTION_CATALOG, ACTION_CATEGORIES, defaultActionConfig, fromEngineConfig, getActionDefinition, toEngineConfig, validateActionConfig, type ActionConfigValues } from './actionCatalog';
import { ActionConfigFields } from './ActionConfigFields';
import { chainToDefinition, conditionToConfig, toEngineAction, type ChainCondition, type ChainStep } from './hub/definitions';
import { problemsFor } from './hub/persist';
import { BuilderActions } from './hub/BuilderActions';
import { triggerOptions } from './hub/NodeInspector';
import { getErrorMessage } from '@/lib/form-errors';

interface UnifiedWorkflowBuilderProps {
  initialWorkflow?: any;
  /** Called with the workflow including its engine `definition`. Rejecting shows an error toast. */
  onSave: (workflowData: any) => void | Promise<void>;
}

interface Condition extends ChainCondition {
  id: string;
  ticketCategory?: string;
}

/** One ordered step: an engine action (with its catalog settings), a branch check, or a wait. */
interface Step {
  id: string;
  kind: 'action' | 'branch';
  actionType?: string;
  config: ActionConfigValues;
  /** branch: field / operator / value */
  field?: string;
  operator?: string;
  value?: string;
  customField?: string;
}

const COMPLEXITY: Record<string, string> = {
  simple: 'Simple automation with basic conditions and actions',
  intermediate: 'Moderate complexity with custom fields and multiple steps',
  advanced: 'Advanced workflow with API calls, scripts or approvals'
};

const allTicketFields = [
  { value: 'priority', label: 'Priority', category: 'basic' },
  { value: 'status', label: 'Status', category: 'basic' },
  { value: 'category', label: 'Category', category: 'basic' },
  { value: 'assignee', label: 'Assignee', category: 'basic' },
  { value: 'requester', label: 'Requester', category: 'basic' },
  { value: 'tags', label: 'Tags', category: 'basic' },
  { value: 'subject', label: 'Subject', category: 'basic' },
  { value: 'custom_field', label: 'Custom field', category: 'intermediate' },
  { value: 'sla_deadline', label: 'SLA deadline', category: 'intermediate' },
  { value: 'last_update', label: 'Last update time', category: 'intermediate' },
  { value: 'api_data', label: 'API data (address returns true/false)', category: 'advanced' },
  { value: 'workflow_state', label: 'Workflow variable', category: 'advanced' }
];

const operators = [
  { value: 'equals', label: 'Equals' },
  { value: 'not_equals', label: 'Does not equal' },
  { value: 'contains', label: 'Contains' },
  { value: 'greater_than', label: 'Is greater than' },
  { value: 'less_than', label: 'Is less than' },
  { value: 'starts_with', label: 'Starts with' },
  { value: 'ends_with', label: 'Ends with' },
  { value: 'is_empty', label: 'Is empty' },
  { value: 'is_not_empty', label: 'Is not empty' }
];

/** Actions grouped as the builder always did: everyday ones first, the rest behind "Show advanced". */
const ADVANCED_ACTIONS = new Set(['webhook', 'api_call', 'custom_script', 'data_transform', 'approval_request', 'create_channel', 'archive_channel', 'cmdb_update', 'update_metrics', 'create_document', 'send_sms', 'send_teams', 'send_slack', 'set_sla', 'schedule_task', 'assign_team']);
const BRANCH = '__branch';

const newId = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

/** Steps saved by older versions of this builder ({type, target, value}) open as full catalog actions. */
function stepFromLegacy(a: any): Step {
  if (a?.type === 'conditional_branch') return { id: a.id || newId('step'), kind: 'branch', field: 'priority', operator: 'equals', value: a.value || '', config: {} };
  const e = toEngineAction(a?.type, { value: a?.value, target: a?.target });
  return { id: a?.id || newId('step'), kind: 'action', actionType: e.actionType, config: fromEngineConfig(e.actionType, e.config) };
}

/**
 * UNIFIED PROGRESSIVE WORKFLOW BUILDER
 * One builder that grows with the workflow: everyday fields and actions first, advanced ones (API data, scripts,
 * approvals, channels, integrations) behind a switch. Every action uses the same settings forms as the visual
 * canvas, so what you save is what the engine runs. Steps run top to bottom; conditions are all required.
 */
const UnifiedWorkflowBuilder: React.FC<UnifiedWorkflowBuilderProps> = ({ initialWorkflow, onSave }) => {
  const { toast } = useToast();
  const st = initialWorkflow?.builderState || initialWorkflow?.definition?.builderState;

  const [workflowName, setWorkflowName] = useState(initialWorkflow?.name || '');
  const [workflowDescription, setWorkflowDescription] = useState(initialWorkflow?.description || '');
  const [isActive, setIsActive] = useState(initialWorkflow?.isActive ?? true);
  const [ticketCategory, setTicketCategory] = useState(st?.ticketCategory || 'Support');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [triggerType, setTriggerType] = useState<string>(initialWorkflow?.triggerType || st?.triggerType || 'ticket_created');
  const [scheduleMinutes, setScheduleMinutes] = useState<number>(st?.scheduleMinutes || 60);
  const [conditions, setConditions] = useState<Condition[]>(initialWorkflow?.conditions || st?.conditions || []);
  const [steps, setSteps] = useState<Step[]>(() => st?.steps || (initialWorkflow?.actions || []).map(stepFromLegacy));
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (!initialWorkflow?.id) return;
    const s = initialWorkflow.builderState || initialWorkflow.definition?.builderState;
    setWorkflowName(initialWorkflow.name || '');
    setWorkflowDescription(initialWorkflow.description || '');
    setIsActive(initialWorkflow.isActive ?? true);
    if (initialWorkflow.triggerType || s?.triggerType) setTriggerType(initialWorkflow.triggerType || s.triggerType);
    if (s?.scheduleMinutes) setScheduleMinutes(s.scheduleMinutes);
    if (s?.conditions || initialWorkflow.conditions) setConditions(s?.conditions || initialWorkflow.conditions);
    if (s?.steps) setSteps(s.steps);
    else if (initialWorkflow.actions) setSteps(initialWorkflow.actions.map(stepFromLegacy));
  }, [initialWorkflow?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let cancelled = false;
    customFieldsService.getCustomFieldsByCategory(ticketCategory)
      .then((f) => { if (!cancelled) setCustomFields(f); })
      .catch(() => { if (!cancelled) setCustomFields([]); });
    return () => { cancelled = true; };
  }, [ticketCategory]);

  const complexity = useMemo(() => {
    const advancedCondition = conditions.some((c) => allTicketFields.find((f) => f.value === c.field)?.category === 'advanced');
    const advancedStep = steps.some((s) => s.kind === 'branch' || ADVANCED_ACTIONS.has(s.actionType || ''));
    if (advancedCondition || advancedStep) return 'advanced';
    if (conditions.length > 2 || steps.length > 3) return 'intermediate';
    return 'simple';
  }, [conditions, steps]);

  const chainSteps: ChainStep[] = useMemo(() => steps.map((s) => (
    s.kind === 'branch'
      ? { id: s.id, kind: 'condition' as const, label: 'Only continue when', config: conditionToConfig({ field: s.field || '', operator: s.operator || 'equals', value: s.value, customField: s.customField }) }
      : { id: s.id, kind: 'action' as const, actionType: s.actionType, config: toEngineConfig(s.actionType || '', s.config) }
  )), [steps]);

  const definition = useMemo(() => chainToDefinition({
    triggerType,
    triggerConfig: triggerType === 'schedule' ? { scheduleType: 'interval', intervalMinutes: scheduleMinutes } : undefined,
    conditions,
    steps: chainSteps,
    builder: 'unified',
    state: { triggerType, scheduleMinutes, conditions, steps, ticketCategory }
  }), [triggerType, scheduleMinutes, conditions, chainSteps, steps, ticketCategory]);

  const problems = useMemo(() => {
    const out: string[] = [];
    conditions.forEach((c, i) => {
      if (!c.field) out.push(`Condition ${i + 1}: choose a field`);
      else if (c.field === 'custom_field' && !c.customField) out.push(`Condition ${i + 1}: choose the custom field`);
      else if (['api_data', 'workflow_state'].includes(c.field) && !String(c.field === 'api_data' ? c.value : c.customField || '').trim()) out.push(`Condition ${i + 1}: ${c.field === 'api_data' ? 'enter the address to call' : 'enter the variable name'}`);
      else if (!['is_empty', 'is_not_empty'].includes(c.operator) && c.field !== 'api_data' && String(c.value ?? '').trim() === '') out.push(`Condition ${i + 1}: enter a value`);
    });
    steps.forEach((s, i) => {
      if (s.kind === 'branch') {
        if (!s.field) out.push(`Step ${i + 1}: choose the field to check`);
        return;
      }
      if (!s.actionType) { out.push(`Step ${i + 1}: choose an action`); return; }
      for (const msg of Object.values(validateActionConfig(s.actionType, s.config))) out.push(`Step ${i + 1} (${getActionDefinition(s.actionType)?.label}): ${msg}`);
    });
    if (steps.length === 0) out.push('Add at least one action');
    if (!workflowName.trim()) out.unshift('Give the workflow a name');
    if (out.length === 0) out.push(...problemsFor({ name: workflowName, definition }));
    return out;
  }, [conditions, steps, workflowName, definition]);

  const addCondition = () => setConditions([...conditions, { id: newId('condition'), field: '', operator: 'equals', value: '', ticketCategory }]);
  const updateCondition = (id: string, patch: Partial<Condition>) => setConditions(conditions.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const addStep = () => setSteps([...steps, { id: newId('step'), kind: 'action', actionType: 'add_comment', config: defaultActionConfig('add_comment') }]);
  const updateStep = (id: string, patch: Partial<Step>) => setSteps(steps.map((s) => (s.id === id ? { ...s, ...patch } : s)));

  const handleSave = async () => {
    setShowErrors(true);
    if (problems.length > 0) {
      toast({ title: 'Fix the highlighted fields first', description: problems[0], variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      await onSave({
        id: initialWorkflow?.id, name: workflowName.trim(), description: workflowDescription, isActive, triggerType, conditions,
        actions: chainSteps, complexity, ticketCategory, definition
      });
    } catch (e) {
      toast({ title: 'Could not save the workflow', description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const fields = showAdvanced ? allTicketFields : allTicketFields.filter((f) => f.category !== 'advanced');
  const triggerChoices = triggerOptions();
  const categories = ACTION_CATEGORIES.filter((c) => ACTION_CATALOG.some((a) => a.category === c && (showAdvanced || !ADVANCED_ACTIONS.has(a.value))));

  return (
    <div className="space-y-6" data-testid="builder-unified">
      <Card className="border-l-4 border-l-primary">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
          <div className="flex items-center gap-3">
            <Zap className="h-5 w-5" aria-hidden="true" />
            <div>
              <h3 className="font-medium capitalize">Complexity: {complexity}</h3>
              <p className="text-sm text-muted-foreground">{COMPLEXITY[complexity]}</p>
            </div>
          </div>
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setShowAdvanced(!showAdvanced)}>
            {showAdvanced ? <EyeOff className="mr-2 h-4 w-4" aria-hidden="true" /> : <Eye className="mr-2 h-4 w-4" aria-hidden="true" />}
            {showAdvanced ? 'Hide advanced options' : 'Show advanced options'}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2 text-lg"><Settings className="h-5 w-5" aria-hidden="true" />Workflow settings</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="unified-name">Name</Label>
              <Input id="unified-name" className="h-11" value={workflowName} onChange={(e) => setWorkflowName(e.target.value)} placeholder="Route VIP tickets" aria-invalid={showErrors && !workflowName.trim()} />
              {showErrors && !workflowName.trim() && <p role="alert" className="text-sm text-destructive">Give the workflow a name</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="unified-category">Custom fields from category</Label>
              <Select value={ticketCategory} onValueChange={setTicketCategory}>
                <SelectTrigger id="unified-category" className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {['Support', 'Technical', 'Sales', 'General'].map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="unified-description">Description</Label>
            <Textarea id="unified-description" value={workflowDescription} onChange={(e) => setWorkflowDescription(e.target.value)} placeholder="What does this workflow do?" rows={2} />
          </div>
          <div className="flex min-h-[44px] items-center gap-3">
            <Switch id="unified-active" checked={isActive} onCheckedChange={setIsActive} />
            <Label htmlFor="unified-active">Active (runs automatically)</Label>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-lg">When should it run?</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <Select value={triggerType} onValueChange={setTriggerType}>
            <SelectTrigger aria-label="Trigger" className="h-11"><SelectValue placeholder="Choose a trigger" /></SelectTrigger>
            <SelectContent>{triggerChoices.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
          </Select>
          {triggerType === 'schedule' && (
            <div className="space-y-1.5">
              <Label htmlFor="unified-minutes">Run every (minutes)</Label>
              <Input id="unified-minutes" className="h-11" type="number" min={1} max={10080} value={scheduleMinutes} onChange={(e) => setScheduleMinutes(Number(e.target.value))} />
            </div>
          )}
          {triggerType === 'webhook' && <p className="text-sm text-muted-foreground">Save the workflow, then copy its signed address from the Settings tab.</p>}
          {triggerType === 'api_call' && <p className="text-sm text-muted-foreground">Call POST /api/workflows/{'{id}'}/trigger with an API key that has the workflows:run scope.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between gap-2 text-lg">
            <span className="flex items-center gap-2"><AlertTriangle className="h-5 w-5" aria-hidden="true" />Conditions (all must match)</span>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={addCondition}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Add condition</Button>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {conditions.length === 0 && <p className="py-3 text-center text-sm text-muted-foreground">No conditions: the actions run every time the trigger fires.</p>}
          {conditions.map((c, i) => (
            <div key={c.id} className="rounded-lg border p-4" data-testid="unified-condition">
              <div className="mb-3 flex items-center justify-between">
                <Badge variant="outline">Condition {i + 1}</Badge>
                <Button type="button" variant="ghost" size="icon" className="h-11 w-11" onClick={() => setConditions(conditions.filter((x) => x.id !== c.id))} aria-label={`Remove condition ${i + 1}`}><X className="h-4 w-4" /></Button>
              </div>
              <div className="grid gap-3 md:grid-cols-4">
                <ConditionFields c={c} fields={fields} customFields={customFields} onChange={(patch) => updateCondition(c.id, patch)} idPrefix={`c-${c.id}`} />
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between gap-2 text-lg">
            <span className="flex items-center gap-2"><Flag className="h-5 w-5" aria-hidden="true" />Actions (run in order)</span>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={addStep}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Add action</Button>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {steps.length === 0 && <p className="py-3 text-center text-sm text-muted-foreground">No actions yet. Add the first one.</p>}
          {steps.map((s, i) => {
            const def = s.kind === 'action' ? getActionDefinition(s.actionType) : undefined;
            const errors = s.kind === 'action' && s.actionType ? validateActionConfig(s.actionType, s.config) : {};
            return (
              <div key={s.id} className="rounded-lg border p-4" data-testid="unified-step">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <Badge variant="outline">Step {i + 1}</Badge>
                  <Button type="button" variant="ghost" size="icon" className="h-11 w-11" onClick={() => setSteps(steps.filter((x) => x.id !== s.id))} aria-label={`Remove step ${i + 1}`}><X className="h-4 w-4" /></Button>
                </div>
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label htmlFor={`step-${s.id}-type`}>Action</Label>
                    <Select
                      value={s.kind === 'branch' ? BRANCH : s.actionType || ''}
                      onValueChange={(v) => {
                        if (v === BRANCH) updateStep(s.id, { kind: 'branch', actionType: undefined, field: 'priority', operator: 'equals', value: '', config: {} });
                        else updateStep(s.id, { kind: 'action', actionType: v, config: defaultActionConfig(v) });
                      }}
                    >
                      <SelectTrigger id={`step-${s.id}-type`} className="h-11"><SelectValue placeholder="Choose an action" /></SelectTrigger>
                      <SelectContent>
                        {showAdvanced && <SelectGroup><SelectLabel>Flow</SelectLabel><SelectItem value={BRANCH}>Conditional branch (only continue when...)</SelectItem></SelectGroup>}
                        {s.kind === 'branch' && !showAdvanced && <SelectItem value={BRANCH}>Conditional branch (only continue when...)</SelectItem>}
                        {categories.map((cat) => (
                          <SelectGroup key={cat}>
                            <SelectLabel>{cat}</SelectLabel>
                            {ACTION_CATALOG.filter((a) => a.category === cat && (showAdvanced || !ADVANCED_ACTIONS.has(a.value) || a.value === s.actionType)).map((a) => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}
                          </SelectGroup>
                        ))}
                        {s.actionType && !getActionDefinition(s.actionType) ? <SelectItem value={s.actionType}>{s.actionType}</SelectItem> : null}
                      </SelectContent>
                    </Select>
                    {def && <p className="text-sm text-muted-foreground">{def.description}</p>}
                  </div>
                  {s.kind === 'branch' ? (
                    <div className="grid gap-3 md:grid-cols-4">
                      <ConditionFields
                        c={{ id: s.id, field: s.field || '', operator: s.operator || 'equals', value: s.value, customField: s.customField }}
                        fields={fields} customFields={customFields} idPrefix={`b-${s.id}`}
                        onChange={(patch) => updateStep(s.id, patch as Partial<Step>)}
                      />
                    </div>
                  ) : def ? (
                    <ActionConfigFields definition={def} values={s.config} errors={errors} showErrors={showErrors} idPrefix={`step-${s.id}`} onChange={(k, v) => updateStep(s.id, { config: { ...s.config, [k]: v } })} />
                  ) : null}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      {showErrors && problems.length > 0 && (
        <div role="alert" className="rounded-lg border border-destructive/50 bg-destructive/5 p-4 text-sm text-destructive">
          <p className="mb-1 font-medium">Before saving</p>
          <ul className="list-disc pl-5">{problems.slice(0, 6).map((p) => <li key={p}>{p}</li>)}</ul>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <BuilderActions getDefinition={() => definition} workflowId={initialWorkflow?.id} workflowName={workflowName} />
        <Button onClick={handleSave} disabled={saving} className="min-h-[44px]">
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="mr-2 h-4 w-4" aria-hidden="true" />}
          {saving ? 'Saving' : 'Save workflow'}
        </Button>
      </div>
    </div>
  );
};

/** Field, (custom field / variable name), operator and value inputs shared by conditions and branch steps. */
const ConditionFields: React.FC<{
  c: { id: string; field: string; operator: string; value?: string; customField?: string };
  fields: Array<{ value: string; label: string }>;
  customFields: CustomField[];
  onChange: (patch: Record<string, any>) => void;
  idPrefix: string;
}> = ({ c, fields, customFields, onChange, idPrefix }) => (
  <>
    <div className="space-y-1.5">
      <Label htmlFor={`${idPrefix}-field`}>Field</Label>
      <Select value={c.field} onValueChange={(v) => onChange({ field: v })}>
        <SelectTrigger id={`${idPrefix}-field`} className="h-11"><SelectValue placeholder="Choose a field" /></SelectTrigger>
        <SelectContent>
          {fields.map((f) => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}
          {c.field && !fields.some((f) => f.value === c.field) && <SelectItem value={c.field}>{c.field}</SelectItem>}
        </SelectContent>
      </Select>
    </div>
    {c.field === 'custom_field' && (
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-cf`}>Custom field</Label>
        {customFields.length > 0 ? (
          <Select value={c.customField || ''} onValueChange={(v) => onChange({ customField: v })}>
            <SelectTrigger id={`${idPrefix}-cf`} className="h-11"><SelectValue placeholder="Choose a custom field" /></SelectTrigger>
            <SelectContent>{customFields.map((f) => <SelectItem key={f.field_key} value={f.field_key}>{f.name}</SelectItem>)}</SelectContent>
          </Select>
        ) : (
          <Input id={`${idPrefix}-cf`} className="h-11" placeholder="Field key" value={c.customField || ''} onChange={(e) => onChange({ customField: e.target.value })} />
        )}
      </div>
    )}
    {c.field === 'workflow_state' && (
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-var`}>Variable name</Label>
        <Input id={`${idPrefix}-var`} className="h-11" placeholder="ai_classify.category" value={c.customField || ''} onChange={(e) => onChange({ customField: e.target.value })} />
      </div>
    )}
    {c.field === 'api_data' ? (
      <>
        <div className="space-y-1.5 md:col-span-2">
          <Label htmlFor={`${idPrefix}-url`}>Address to call (GET)</Label>
          <Input id={`${idPrefix}-url`} className="h-11" placeholder="https://api.example.com/check?ticket={{ticket.id}}" value={c.value || ''} onChange={(e) => onChange({ value: e.target.value })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-resp`}>Response field</Label>
          <Input id={`${idPrefix}-resp`} className="h-11" placeholder="result" value={c.customField || ''} onChange={(e) => onChange({ customField: e.target.value })} />
        </div>
      </>
    ) : (
      <>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-op`}>Check</Label>
          <Select value={c.operator} onValueChange={(v) => onChange({ operator: v })}>
            <SelectTrigger id={`${idPrefix}-op`} className="h-11"><SelectValue /></SelectTrigger>
            <SelectContent>{operators.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {!['is_empty', 'is_not_empty'].includes(c.operator) && (
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-value`}>Value</Label>
            <Input id={`${idPrefix}-value`} className="h-11" value={c.value ?? ''} onChange={(e) => onChange({ value: e.target.value })} />
          </div>
        )}
      </>
    )}
  </>
);

export default UnifiedWorkflowBuilder;
