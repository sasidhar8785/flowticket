import { useState, useCallback, useEffect, useMemo } from 'react';
import { useDrag, useDrop } from 'react-dnd';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { X, GripVertical, PlusCircle, AlertTriangle, MessageSquare, Bell, Flag, Save, Zap, Settings, CheckCircle, Shield, Loader2, ChevronUp, ChevronDown } from 'lucide-react';
import { chainToDefinition, engineField, type ChainStep } from './hub/definitions';
import { problemsFor } from './hub/persist';
import { BuilderActions } from './hub/BuilderActions';
import { triggerOptions } from './hub/NodeInspector';
import { getErrorMessage } from '@/lib/form-errors';
import { CustomFieldStepFields, CustomFieldConditionValue } from './CustomFieldStepFields';
import { checkCustomFieldStep, knownCustomFields } from '@/lib/workflowCustomFields';

/**
 * Drag-and-drop step builder (conditions, actions, notifications, escalations, approvals). It is the single
 * implementation behind two palettes: the full one (`variant="full"`) and the compact one of the basic list builder
 * (`variant="basic"`, see BasicWorkflowBuilder). Every setting is stored on the item, validated inline, and saved as
 * a graph the workflow engine runs; Test run uses the real engine.
 */

const ItemTypes = {
  CONDITION: 'condition',
  ACTION: 'action',
  NOTIFICATION: 'notification',
  ESCALATION: 'escalation'
} as const;

interface ComponentOption {
  id: string;
  name: string;
  type: string;
  icon: React.FC<React.SVGProps<SVGSVGElement>>;
  description: string;
  defaults?: Record<string, any>;
  basic?: boolean;
}

const componentOptions: ComponentOption[] = [
  { id: 'condition', name: 'Condition', type: ItemTypes.CONDITION, icon: AlertTriangle, description: 'Continue only when a ticket field matches', basic: true },
  { id: 'action', name: 'Action', type: ItemTypes.ACTION, icon: Flag, description: 'Change the ticket or call something else', basic: true },
  { id: 'notification', name: 'Notification', type: ItemTypes.NOTIFICATION, icon: Bell, description: 'Tell people, a channel or a webhook', basic: true },
  { id: 'message', name: 'Message', type: ItemTypes.NOTIFICATION, icon: MessageSquare, description: 'Send a custom message by email or chat', defaults: { notificationType: 'email' } },
  { id: 'escalation', name: 'Escalation', type: ItemTypes.ESCALATION, icon: Zap, description: 'Raise priority, reassign and notify', basic: true },
  { id: 'approval', name: 'Approval', type: ItemTypes.ACTION, icon: Shield, description: 'Pause until someone approves', defaults: { actionType: 'approval_request' } }
];

interface FieldOption { label: string; value: string; basic?: boolean }
const fieldOptions: FieldOption[] = [
  { label: 'Priority', value: 'priority', basic: true },
  { label: 'Status', value: 'status', basic: true },
  { label: 'Category', value: 'category', basic: true },
  { label: 'Assignee', value: 'assignee', basic: true },
  { label: 'Requester', value: 'requester' },
  { label: 'Title', value: 'title' },
  { label: 'Tags', value: 'tags' },
  { label: 'Department', value: 'department' },
  { label: 'SLA remaining', value: 'sla_remaining', basic: true },
  { label: 'Resolution time', value: 'resolution_time' },
  { label: 'Customer rating', value: 'customer_rating' },
  { label: 'Created date', value: 'created_date', basic: true },
  { label: 'Last updated', value: 'last_updated' },
  { label: 'Custom field', value: 'custom_field', basic: true }
];

const operatorOptions = [
  { label: 'Equals', value: 'equals', basic: true },
  { label: 'Does not equal', value: 'not_equals', basic: true },
  { label: 'Contains', value: 'contains', basic: true },
  { label: 'Does not contain', value: 'not_contains' },
  { label: 'Is greater than', value: 'greater_than', basic: true },
  { label: 'Is less than', value: 'less_than', basic: true },
  { label: 'Is at least', value: 'gte' },
  { label: 'Is at most', value: 'lte' },
  { label: 'Is empty', value: 'is_empty', basic: true },
  { label: 'Is not empty', value: 'is_not_empty', basic: true },
  { label: 'Is one of a list', value: 'in' },
  { label: 'Is not one of a list', value: 'not_in' },
  { label: 'Is between (two values)', value: 'between' }
];

interface ActionOption { label: string; value: string; hint: string; basic?: boolean }
const actionOptions: ActionOption[] = [
  { label: 'Update status', value: 'update_status', hint: 'open, in_progress, waiting, resolved, closed', basic: true },
  { label: 'Assign to a person', value: 'assign_user', hint: 'User id or email', basic: true },
  { label: 'Assign to a team', value: 'assign_team', hint: 'Team name or id' },
  { label: 'Change priority', value: 'change_priority', hint: 'low, medium, high, critical', basic: true },
  { label: 'Add tag', value: 'add_tag', hint: 'Tags, comma separated', basic: true },
  { label: 'Remove tag', value: 'remove_tag', hint: 'Tags, comma separated' },
  { label: 'Set due date', value: 'set_due_date', hint: 'A date or an offset such as +48h', basic: true },
  { label: 'Add comment', value: 'add_comment', hint: 'Comment text', basic: true },
  { label: 'Create sub-task', value: 'create_subtask', hint: 'Title of the sub-task' },
  { label: 'Update custom field', value: 'update_custom_field', hint: 'New value' },
  { label: 'Close ticket', value: 'close_ticket', hint: '' , basic: true },
  { label: 'Reopen ticket', value: 'reopen_ticket', hint: '' },
  { label: 'Request approval', value: 'approval_request', hint: 'Approvers (user ids or emails, empty = admins)' }
];
const noValue = new Set(['close_ticket', 'reopen_ticket', 'approval_request']);

const notifyOptions = [
  { label: 'Email', value: 'email', hint: 'user id, email, assignee or reporter', basic: true },
  { label: 'In-app notification', value: 'in_app', hint: 'user id, assignee or reporter', basic: true },
  { label: 'Slack webhook', value: 'slack', hint: 'https://hooks.slack.com/...', basic: true },
  { label: 'Microsoft Teams webhook', value: 'teams', hint: 'https://... webhook address' },
  { label: 'SMS', value: 'sms', hint: '+15551234567', basic: true },
  { label: 'Webhook', value: 'webhook', hint: 'https:// address' },
  { label: 'Push notification', value: 'push', hint: 'user id, assignee or reporter (in-app plus a live pop-up)', basic: true },
  { label: 'All channels', value: 'all', hint: 'people and webhook or phone addresses: every channel that is set up' }
];

const workflowValidationRules = { maxComponents: 50 };

function calculateComplexity(items: any[]): 'low' | 'medium' | 'high' {
  const conditionCount = items.filter((i) => i.type === ItemTypes.CONDITION).length;
  if (items.length <= 5 && conditionCount <= 2) return 'low';
  if (items.length <= 15 && conditionCount <= 5) return 'medium';
  return 'high';
}

function estimateExecutionTime(items: any[]): number {
  const count = (t: string) => items.filter((i) => i.type === t).length;
  return Math.round(2 + count(ItemTypes.CONDITION) * 0.5 + count(ItemTypes.ACTION) + count(ItemTypes.NOTIFICATION) * 2 + count(ItemTypes.ESCALATION) * 2);
}

/** Items (in order) -> the definition the engine runs. */
export function simpleItemsToDefinition(items: any[], triggerType: string, extra: { scheduleMinutes?: number } = {}, builder: 'classic' | 'steps' = 'classic') {
  const steps: ChainStep[] = items.map((item) => {
    switch (item.type) {
      case ItemTypes.CONDITION:
        return { kind: 'condition' as const, label: item.name, config: { field: engineField(item.field, item.customField), operator: item.operator || 'equals', value: item.value ?? '' } };
      case ItemTypes.NOTIFICATION:
        return { kind: 'action' as const, label: item.name, actionType: 'send_notification', config: { channel: item.notificationType || 'email', recipients: item.recipient || '', title: item.title || undefined, message: item.template || '' } };
      case ItemTypes.ESCALATION:
        return { kind: 'action' as const, label: item.name, actionType: 'escalate', config: { escalateTo: item.escalateTo || undefined, reason: item.reason || undefined, raisePriority: true, notify: true } };
      default: {
        const type = item.actionType || 'update_status';
        if (type === 'approval_request') return { kind: 'action' as const, label: item.name, actionType: type, config: { approvers: item.value || undefined, message: item.template || undefined, onReject: 'stop' } };
        if (type === 'update_custom_field') return { kind: 'action' as const, label: item.name, actionType: type, config: { customFieldKey: item.customField || '', value: item.value ?? '' } };
        return { kind: 'action' as const, label: item.name, actionType: type, config: { value: item.value ?? '' } };
      }
    }
  });
  return chainToDefinition({
    triggerType,
    triggerConfig: triggerType === 'schedule' || triggerType === 'time_based' ? { scheduleType: 'interval', intervalMinutes: extra.scheduleMinutes || 60 } : undefined,
    steps,
    builder,
    state: { items, triggerType, ...extra }
  });
}

interface DraggableComponentProps { item: ComponentOption; onAdd: () => void }

const DraggableComponent = ({ item, onAdd }: DraggableComponentProps) => {
  const [{ isDragging }, drag] = useDrag(() => ({
    type: item.type,
    item: { id: item.id },
    collect: (monitor) => ({ isDragging: !!monitor.isDragging() })
  }));
  const Icon = item.icon;
  return (
    <div ref={drag} className={`mb-2 flex flex-col rounded-lg border bg-card p-3 transition-all hover:shadow-md ${isDragging ? 'opacity-50' : ''}`}>
      <div className="mb-1 flex items-center gap-2">
        <Icon className="h-4 w-4" aria-hidden="true" />
        <span className="text-sm font-medium">{item.name}</span>
      </div>
      <p className="text-sm text-muted-foreground">{item.description}</p>
      <Button type="button" variant="outline" size="sm" className="mt-2 min-h-[44px]" onClick={onAdd} aria-label={`Add ${item.name}`}>
        <PlusCircle className="mr-2 h-4 w-4" aria-hidden="true" />Add
      </Button>
    </div>
  );
};

interface WorkflowItemProps {
  item: any;
  index: number;
  total: number;
  variant: 'full' | 'basic';
  moveItem: (dragIndex: number, hoverIndex: number) => void;
  removeItem: (index: number) => void;
  updateItem: (index: number, patch: Record<string, any>) => void;
  errors: string[];
}

const WorkflowItem = ({ item, index, total, variant, moveItem, removeItem, updateItem, errors }: WorkflowItemProps) => {
  const [{ isDragging }, drag] = useDrag({ type: 'WORKFLOW_ITEM', item: () => ({ index }), collect: (m) => ({ isDragging: !!m.isDragging() }) });
  const [, drop] = useDrop({
    accept: 'WORKFLOW_ITEM',
    hover: (dragged: { index: number }) => {
      if (dragged.index !== index) { moveItem(dragged.index, index); dragged.index = index; }
    }
  });
  const basic = variant === 'basic';
  const fields = basic ? fieldOptions.filter((f) => f.basic) : fieldOptions;
  const operators = basic ? operatorOptions.filter((o) => o.basic) : operatorOptions;
  const actions = basic ? actionOptions.filter((a) => a.basic) : actionOptions;
  const notifies = basic ? notifyOptions.filter((n) => n.basic) : notifyOptions;
  const p = `item-${item.id}`;
  const set = (patch: Record<string, any>) => updateItem(index, patch);

  const content = () => {
    switch (item.type) {
      case ItemTypes.CONDITION:
        return (
          <div className="grid gap-3 md:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor={`${p}-field`}>Field</Label>
              <Select value={item.field || ''} onValueChange={(v) => set({ field: v })}>
                <SelectTrigger id={`${p}-field`} className="h-11"><SelectValue placeholder="Choose a field" /></SelectTrigger>
                <SelectContent>{fields.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${p}-op`}>Check</Label>
              <Select value={item.operator || 'equals'} onValueChange={(v) => set({ operator: v })}>
                <SelectTrigger id={`${p}-op`} className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>{operators.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {!['is_empty', 'is_not_empty'].includes(item.operator) && (
              <div className="space-y-1.5">
                <Label htmlFor={`${p}-value`}>Value</Label>
                {item.field === 'custom_field'
                  ? <CustomFieldConditionValue idPrefix={p} fieldKey={item.customField} operator={item.operator || 'equals'} value={item.value} onChange={(v) => set({ value: v })} />
                  : <Input id={`${p}-value`} className="h-11" value={item.value ?? ''} onChange={(e) => set({ value: e.target.value })} />}
              </div>
            )}
            {item.field === 'custom_field' && (
              <div className="md:col-span-3">
                <CustomFieldStepFields idPrefix={`${p}-cf`} part="field" fieldKey={item.customField} value={item.value} onFieldChange={(name) => set({ customField: name, value: '' })} onValueChange={() => undefined} />
              </div>
            )}
          </div>
        );
      case ItemTypes.ACTION: {
        const current = actions.find((a) => a.value === (item.actionType || 'update_status'));
        return (
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${p}-action`}>Action</Label>
              <Select value={item.actionType || 'update_status'} onValueChange={(v) => set({ actionType: v })}>
                <SelectTrigger id={`${p}-action`} className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>{actions.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {item.actionType === 'update_custom_field' && (
              <>
                <CustomFieldStepFields idPrefix={`${p}-cf`} part="field" fieldKey={item.customField} value={item.value} onFieldChange={(name) => set({ customField: name })} onValueChange={(v) => set({ value: v })} />
                <CustomFieldStepFields idPrefix={`${p}-cf`} part="value" fieldKey={item.customField} value={item.value} onFieldChange={(name) => set({ customField: name })} onValueChange={(v) => set({ value: v })} />
              </>
            )}
            {item.actionType !== 'update_custom_field' && (!noValue.has(item.actionType || 'update_status') || item.actionType === 'approval_request') ? (
              <div className="space-y-1.5">
                <Label htmlFor={`${p}-value`}>{item.actionType === 'approval_request' ? 'Approvers' : 'Value'}</Label>
                <Input id={`${p}-value`} className="h-11" value={item.value ?? ''} placeholder={current?.hint} onChange={(e) => set({ value: e.target.value })} />
              </div>
            ) : null}
            {item.actionType === 'approval_request' && (
              <div className="space-y-1.5 md:col-span-2">
                <Label htmlFor={`${p}-msg`}>What is being approved</Label>
                <Textarea id={`${p}-msg`} rows={2} value={item.template ?? ''} onChange={(e) => set({ template: e.target.value })} />
              </div>
            )}
          </div>
        );
      }
      case ItemTypes.NOTIFICATION: {
        const current = notifies.find((n) => n.value === (item.notificationType || 'email'));
        return (
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${p}-type`}>Send by</Label>
              <Select value={item.notificationType || 'email'} onValueChange={(v) => set({ notificationType: v })}>
                <SelectTrigger id={`${p}-type`} className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>{notifies.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${p}-rcpt`}>Recipients</Label>
              <Input id={`${p}-rcpt`} className="h-11" value={item.recipient ?? ''} placeholder={current?.hint} onChange={(e) => set({ recipient: e.target.value })} />
            </div>
            <div className="space-y-1.5 md:col-span-2">
              <Label htmlFor={`${p}-tpl`}>Message</Label>
              <Textarea id={`${p}-tpl`} rows={2} value={item.template ?? ''} placeholder="Ticket {{ticket.id}} is now {{ticket.status}}" onChange={(e) => set({ template: e.target.value })} />
            </div>
          </div>
        );
      }
      case ItemTypes.ESCALATION:
        return (
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${p}-to`}>Escalate to</Label>
              <Input id={`${p}-to`} className="h-11" value={item.escalateTo ?? ''} placeholder="user id, email or manager (empty = only raise priority)" onChange={(e) => set({ escalateTo: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${p}-why`}>Reason</Label>
              <Input id={`${p}-why`} className="h-11" value={item.reason ?? ''} onChange={(e) => set({ reason: e.target.value })} />
            </div>
          </div>
        );
      default:
        return <p className="text-sm text-muted-foreground">This step has no settings.</p>;
    }
  };

  const ItemIcon = componentOptions.find((o) => o.type === item.type)?.icon || AlertTriangle;
  return (
    <div ref={(node) => drag(drop(node))} className={`mb-3 transition-opacity ${isDragging ? 'opacity-50' : ''}`} data-testid="workflow-item">
      <div className={`rounded-lg border bg-card p-4 ${errors.length ? 'border-destructive/60' : ''}`}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GripVertical className="h-4 w-4 cursor-grab text-muted-foreground" aria-hidden="true" />
            <ItemIcon className="h-4 w-4" aria-hidden="true" />
            <Badge variant="secondary">{index + 1}. {item.name}</Badge>
          </div>
          <div className="flex items-center">
            <Button type="button" variant="ghost" size="icon" className="h-11 w-11" disabled={index === 0} onClick={() => moveItem(index, index - 1)} aria-label={`Move ${item.name} up`}><ChevronUp className="h-4 w-4" /></Button>
            <Button type="button" variant="ghost" size="icon" className="h-11 w-11" disabled={index === total - 1} onClick={() => moveItem(index, index + 1)} aria-label={`Move ${item.name} down`}><ChevronDown className="h-4 w-4" /></Button>
            <Button type="button" variant="ghost" size="icon" className="h-11 w-11" onClick={() => removeItem(index)} aria-label={`Remove ${item.name}`}><X className="h-4 w-4" /></Button>
          </div>
        </div>
        {content()}
        {errors.map((e) => <p key={e} role="alert" className="mt-2 text-sm text-destructive">{e}</p>)}
      </div>
    </div>
  );
};

interface WorkflowDropZoneProps {
  workflowItems: any[];
  setWorkflowItems: React.Dispatch<React.SetStateAction<any[]>>;
  variant: 'full' | 'basic';
  itemErrors: Record<string, string[]>;
  addComponent: (id: string) => void;
}

const WorkflowDropZone = ({ workflowItems, setWorkflowItems, variant, itemErrors, addComponent }: WorkflowDropZoneProps) => {
  const [, drop] = useDrop({
    accept: [ItemTypes.CONDITION, ItemTypes.ACTION, ItemTypes.NOTIFICATION, ItemTypes.ESCALATION],
    drop: (dragged: any) => { addComponent(dragged.id); return undefined; }
  });
  const moveItem = (from: number, to: number) => setWorkflowItems((prev) => {
    if (to < 0 || to >= prev.length) return prev;
    const next = [...prev];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    return next;
  });
  const removeItem = (index: number) => setWorkflowItems((prev) => prev.filter((_, i) => i !== index));
  const updateItem = (index: number, patch: Record<string, any>) => setWorkflowItems((prev) => prev.map((it, i) => (i === index ? { ...it, ...patch } : it)));

  return (
    <div ref={drop} className="min-h-[300px] w-full rounded-lg bg-muted/20 p-4" data-testid="drop-zone">
      {workflowItems.length === 0 ? (
        <div className="flex h-full flex-col items-center justify-center rounded-lg border-2 border-dashed p-8 text-muted-foreground">
          <PlusCircle className="mb-4 h-12 w-12" aria-hidden="true" />
          <p className="text-center">Drag steps here, or use Add on a component</p>
          <p className="mt-2 text-center text-sm">Steps run top to bottom. A condition that does not match ends the run.</p>
        </div>
      ) : (
        workflowItems.map((item, index) => (
          <WorkflowItem key={item.id} item={item} index={index} total={workflowItems.length} variant={variant} moveItem={moveItem} removeItem={removeItem} updateItem={updateItem} errors={itemErrors[item.id] || []} />
        ))
      )}
    </div>
  );
};

interface SimpleWorkflowBuilderProps {
  initialWorkflow?: any;
  /** Called with the workflow including its engine `definition`. Rejecting shows an error toast. */
  onSave: (workflow: any) => void | Promise<void>;
  variant?: 'full' | 'basic';
}

export const SimpleWorkflowBuilder = ({ initialWorkflow = null, onSave, variant = 'full' }: SimpleWorkflowBuilderProps) => {
  const { toast } = useToast();
  const builder = variant === 'basic' ? 'steps' : 'classic';
  const initialState = initialWorkflow?.builderState || initialWorkflow?.definition?.builderState;
  const [workflowName, setWorkflowName] = useState(initialWorkflow?.name || '');
  const [workflowDescription, setWorkflowDescription] = useState(initialWorkflow?.description || '');
  const [workflowItems, setWorkflowItems] = useState<any[]>(initialWorkflow?.items || initialState?.items || []);
  const [isActive, setIsActive] = useState(initialWorkflow?.isActive ?? true);
  const rawTrigger = initialWorkflow?.triggerType || initialState?.triggerType || 'ticket_created';
  const [triggerType, setTriggerType] = useState(rawTrigger === 'time_based' ? 'schedule' : rawTrigger);
  const [scheduleMinutes, setScheduleMinutes] = useState<number>(initialState?.scheduleMinutes || 60);
  const [priority, setPriority] = useState(initialWorkflow?.priority || 'medium');
  const [tags, setTags] = useState<string[]>(initialWorkflow?.tags || []);
  const [currentTag, setCurrentTag] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);

  // adopt a workflow loaded after the first render (the hub loads asynchronously)
  useEffect(() => {
    if (!initialWorkflow?.id) return;
    const st = initialWorkflow.builderState || initialWorkflow.definition?.builderState;
    setWorkflowName(initialWorkflow.name || '');
    setWorkflowDescription(initialWorkflow.description || '');
    setIsActive(initialWorkflow.isActive ?? true);
    if (Array.isArray(initialWorkflow.items || st?.items)) setWorkflowItems(initialWorkflow.items || st.items);
    const t = initialWorkflow.triggerType || st?.triggerType;
    if (t) setTriggerType(t === 'time_based' ? 'schedule' : t);
    if (st?.scheduleMinutes) setScheduleMinutes(st.scheduleMinutes);
  }, [initialWorkflow?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const components = variant === 'basic' ? componentOptions.filter((c) => c.basic) : componentOptions;
  const definition = useMemo(() => simpleItemsToDefinition(workflowItems, triggerType, { scheduleMinutes }, builder), [workflowItems, triggerType, scheduleMinutes, builder]);

  const addComponent = useCallback((id: string) => {
    const option = componentOptions.find((o) => o.id === id);
    if (!option) return;
    setWorkflowItems((prev) => [...prev, {
      id: `${id}-${Date.now()}-${prev.length}`, name: option.name, type: option.type,
      ...(option.type === ItemTypes.CONDITION ? { field: 'priority', operator: 'equals', value: '' } : {}),
      ...(option.type === ItemTypes.ACTION ? { actionType: 'update_status', value: '' } : {}),
      ...(option.type === ItemTypes.NOTIFICATION ? { notificationType: 'email', recipient: '', template: '' } : {}),
      ...(option.defaults || {})
    }]);
  }, []);

  // Problems per item (from the engine-facing validation) and overall
  const { itemErrors, validationErrors } = useMemo(() => {
    const overall: string[] = [];
    const perItem: Record<string, string[]> = {};
    if (!workflowName.trim()) overall.push('Give the workflow a name');
    if (workflowName.length > 100) overall.push('The name can be at most 100 characters');
    if (workflowItems.length === 0) overall.push('Add at least one step');
    if (workflowItems.length > workflowValidationRules.maxComponents) overall.push(`At most ${workflowValidationRules.maxComponents} steps are allowed`);
    workflowItems.forEach((item, i) => {
      const errs: string[] = [];
      if (item.type === ItemTypes.CONDITION) {
        if (!item.field) errs.push('Choose a field');
        if (item.field === 'custom_field' && !String(item.customField || '').trim()) errs.push('Enter the custom field name');
        if (!['is_empty', 'is_not_empty'].includes(item.operator) && String(item.value ?? '').trim() === '') errs.push('Enter a value to compare with');
      }
      if (item.type === ItemTypes.NOTIFICATION) {
        if (!String(item.recipient || '').trim()) errs.push('Enter who should receive it');
        if (!String(item.template || '').trim()) errs.push('Write the message');
      }
      if (item.type === ItemTypes.ACTION && item.actionType === 'update_custom_field') {
        // the field must be one of the organization's fields and the value one the field accepts (same rules as the ticket form)
        const problem = checkCustomFieldStep(knownCustomFields(), item.customField, item.value);
        if (problem) errs.push(problem);
      } else if (item.type === ItemTypes.ACTION && !noValue.has(item.actionType || 'update_status') && String(item.value ?? '').trim() === '') errs.push('Enter a value');
      if (errs.length) { perItem[item.id] = errs; overall.push(`Step ${i + 1} (${item.name}): ${errs[0]}`); }
    });
    // engine-side settings checks (valid values, URLs, numbers) on top of the form checks
    if (workflowItems.length > 0 && Object.keys(perItem).length === 0) {
      const engine = problemsFor({ name: workflowName || 'x', definition }).filter((m) => !overall.includes(m));
      overall.push(...engine);
      // attach engine problems to their item where the message starts with its label
      workflowItems.forEach((item) => {
        const own = engine.filter((m) => m.startsWith(`${item.name}:`));
        if (own.length) perItem[item.id] = own.map((m) => m.slice(item.name.length + 1).trim());
      });
    }
    return { itemErrors: perItem, validationErrors: overall };
  }, [workflowName, workflowItems, definition]);

  const buildWorkflow = () => ({
    id: initialWorkflow?.id,
    name: workflowName.trim(),
    description: workflowDescription,
    isActive,
    triggerType,
    priority,
    tags,
    items: workflowItems,
    definition,
    version: (initialWorkflow?.version || 0) + 1,
    metadata: { complexity: calculateComplexity(workflowItems), estimatedExecutionTime: estimateExecutionTime(workflowItems), componentCount: workflowItems.length }
  });

  const handleSave = async () => {
    setShowErrors(true);
    if (validationErrors.length > 0) {
      toast({ title: 'Fix the highlighted steps first', description: validationErrors[0], variant: 'destructive' });
      return;
    }
    setIsSaving(true);
    try {
      await onSave(buildWorkflow());
    } catch (e) {
      toast({ title: 'Could not save the workflow', description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
    } finally {
      setIsSaving(false);
    }
  };

  const addTag = () => {
    const t = currentTag.trim();
    if (t && !tags.includes(t)) { setTags([...tags, t]); setCurrentTag(''); }
  };

  const triggerChoices = triggerOptions();

  return (
    <div className="space-y-6" data-testid={`builder-${builder}`}>
      <Tabs defaultValue="configuration" className="w-full">
        <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1">
          <TabsTrigger value="configuration" className="min-h-[44px]">Configuration</TabsTrigger>
          <TabsTrigger value="components" className="min-h-[44px]">Steps</TabsTrigger>
          <TabsTrigger value="validation" className="min-h-[44px]">Checks{validationErrors.length > 0 ? ` (${validationErrors.length})` : ''}</TabsTrigger>
          <TabsTrigger value="testing" className="min-h-[44px]">Test and run</TabsTrigger>
        </TabsList>

        <TabsContent value="configuration" className="space-y-4">
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2 text-lg"><Settings className="h-5 w-5" aria-hidden="true" />Workflow settings</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="workflow-name">Name</Label>
                  <Input id="workflow-name" className="h-11" value={workflowName} onChange={(e) => setWorkflowName(e.target.value)} placeholder="Escalate critical tickets" maxLength={100} aria-invalid={showErrors && !workflowName.trim()} />
                  {showErrors && !workflowName.trim() && <p role="alert" className="text-sm text-destructive">Give the workflow a name</p>}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="trigger-type">Starts when</Label>
                  <Select value={triggerType} onValueChange={setTriggerType}>
                    <SelectTrigger id="trigger-type" className="h-11"><SelectValue placeholder="Choose a trigger" /></SelectTrigger>
                    <SelectContent>{triggerChoices.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              {triggerType === 'schedule' && (
                <div className="space-y-1.5">
                  <Label htmlFor="schedule-minutes">Run every (minutes)</Label>
                  <Input id="schedule-minutes" className="h-11" type="number" min={1} max={10080} value={scheduleMinutes} onChange={(e) => setScheduleMinutes(Number(e.target.value))} />
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="workflow-description">Description</Label>
                <Textarea id="workflow-description" value={workflowDescription} onChange={(e) => setWorkflowDescription(e.target.value)} placeholder="What does this workflow do?" rows={3} maxLength={500} />
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="priority">Importance</Label>
                  <Select value={priority} onValueChange={setPriority}>
                    <SelectTrigger id="priority" className="h-11"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="low">Low</SelectItem><SelectItem value="medium">Medium</SelectItem><SelectItem value="high">High</SelectItem><SelectItem value="critical">Critical</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex min-h-[44px] items-center gap-3 self-end">
                  <Switch id="workflow-active" checked={isActive} onCheckedChange={setIsActive} />
                  <Label htmlFor="workflow-active">Active (runs automatically)</Label>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tag-input">Tags</Label>
                <div className="flex gap-2">
                  <Input id="tag-input" className="h-11" value={currentTag} onChange={(e) => setCurrentTag(e.target.value)} placeholder="Add a tag" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }} />
                  <Button type="button" variant="outline" className="min-h-[44px]" onClick={addTag}>Add</Button>
                </div>
                <div className="flex flex-wrap gap-1">
                  {tags.map((tag) => (
                    <Badge key={tag} variant="secondary" className="gap-1">
                      {tag}
                      <button type="button" className="inline-flex h-5 w-5 items-center justify-center" onClick={() => setTags(tags.filter((t) => t !== tag))} aria-label={`Remove tag ${tag}`}><X className="h-3 w-3" /></button>
                    </Badge>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="components" className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-12">
            <div className="lg:col-span-3">
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">Components</CardTitle></CardHeader>
                <CardContent>{components.map((item) => <DraggableComponent key={item.id} item={item} onAdd={() => addComponent(item.id)} />)}</CardContent>
              </Card>
            </div>
            <div className="lg:col-span-9">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center justify-between text-base">
                    <span>Steps</span>
                    <Badge variant={workflowItems.length > 0 ? 'default' : 'outline'}>{workflowItems.length} {workflowItems.length === 1 ? 'step' : 'steps'}</Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <WorkflowDropZone workflowItems={workflowItems} setWorkflowItems={setWorkflowItems} variant={variant} itemErrors={showErrors ? itemErrors : {}} addComponent={addComponent} />
                  <div className="mt-4 flex justify-end">
                    <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setWorkflowItems([])} disabled={workflowItems.length === 0}>Clear all steps</Button>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="validation" className="space-y-4">
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2 text-lg"><Shield className="h-5 w-5" aria-hidden="true" />Checks</CardTitle></CardHeader>
            <CardContent>
              {validationErrors.length === 0 ? (
                <div className="flex items-center gap-2 text-green-700 dark:text-green-400"><CheckCircle className="h-5 w-5" aria-hidden="true" /><span>Everything the engine needs is filled in.</span></div>
              ) : (
                <ul className="space-y-2">
                  {validationErrors.map((error) => (
                    <li key={error} className="flex items-start gap-2 text-destructive"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span className="text-sm">{error}</span></li>
                  ))}
                </ul>
              )}
              <dl className="mt-4 grid grid-cols-2 gap-4 border-t pt-4 text-sm">
                <div><dt className="text-muted-foreground">Steps</dt><dd>{workflowItems.length} of {workflowValidationRules.maxComponents}</dd></div>
                <div><dt className="text-muted-foreground">Complexity</dt><dd className="capitalize">{calculateComplexity(workflowItems)}</dd></div>
                <div><dt className="text-muted-foreground">Estimated run time</dt><dd>{estimateExecutionTime(workflowItems)} s</dd></div>
                <div><dt className="text-muted-foreground">Starts when</dt><dd>{triggerChoices.find((t) => t.value === triggerType)?.label || triggerType}</dd></div>
              </dl>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="testing" className="space-y-4">
          <Card>
            <CardHeader><CardTitle className="text-lg">Test and run</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-muted-foreground">A test run walks the workflow on the real engine against a sample or real ticket and reports what each step would do. Nothing is changed or sent. Save the workflow to run it for real.</p>
              <BuilderActions getDefinition={() => definition} workflowId={initialWorkflow?.id} workflowName={workflowName} />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <div className="flex justify-end gap-2 border-t pt-4">
        <Button onClick={handleSave} disabled={isSaving} className="min-h-[44px]">
          {isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="mr-2 h-4 w-4" aria-hidden="true" />}
          {isSaving ? 'Saving' : 'Save workflow'}
        </Button>
      </div>
    </div>
  );
};

export default SimpleWorkflowBuilder;
