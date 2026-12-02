import React, { useMemo } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Trash2 } from 'lucide-react';
import { ACTION_CATALOG, ACTION_CATEGORIES, defaultActionConfig, fromEngineConfig, getActionDefinition, readActionConfig, toEngineConfig, validateActionConfig } from '../actionCatalog';
import { ActionConfigFields } from '../ActionConfigFields';
import { SUPPORTED_TRIGGER_TYPES, validateConditionConfig, validateDelayConfig, validateTriggerConfig } from '../nodeValidation';

export interface InspectorNode {
  id: string;
  type: string;
  label: string;
  config: Record<string, any>;
}

interface NodeInspectorProps {
  node: InspectorNode;
  onChange: (patch: { label?: string; config?: Record<string, any> }) => void;
  onDelete?: () => void;
  showErrors?: boolean;
}

const FIELD_OPTIONS = [
  ['priority', 'Priority'], ['status', 'Status'], ['category', 'Category'], ['assigned_to', 'Assignee'], ['created_by', 'Requester'],
  ['tags', 'Tags'], ['title', 'Title'], ['description', 'Description'], ['due_date', 'Due date']
];
const OPERATOR_OPTIONS = [
  ['equals', 'Equals'], ['not_equals', 'Does not equal'], ['contains', 'Contains'], ['starts_with', 'Starts with'], ['ends_with', 'Ends with'],
  ['greater_than', 'Is greater than'], ['less_than', 'Is less than'], ['is_empty', 'Is empty'], ['is_not_empty', 'Is not empty']
];
const UNIT_OPTIONS = [['seconds', 'Seconds'], ['minutes', 'Minutes'], ['hours', 'Hours'], ['days', 'Days']];

/** Same trigger list as the trigger node (plus the inbound ones the engine accepts). */
const INBOUND_TRIGGERS = [{ value: 'webhook', label: 'Incoming webhook' }, { value: 'api_call', label: 'API call' }];
export const triggerOptions = () => [...SUPPORTED_TRIGGER_TYPES, ...INBOUND_TRIGGERS.filter((t) => !SUPPORTED_TRIGGER_TYPES.some((s) => s.value === t.value))];

const triggerHint: Record<string, string> = {
  webhook: 'Starts the workflow when a signed request arrives. Save the workflow, then copy its address and signing secret from Settings.',
  api_call: 'Starts the workflow from POST /api/workflows/{id}/trigger with an API key that has the workflows:run scope.',
  manual: 'Starts when someone runs the workflow, or from the API.',
  schedule: 'Runs on a timer, without a ticket unless you add a ticket filter.'
};

/**
 * One settings form for every node kind of the canvas-style builders (professional canvas, step board).
 * Values are stored exactly as the workflow engine reads them, so nothing needs translating on save.
 */
export const NodeInspector: React.FC<NodeInspectorProps> = ({ node, onChange, onDelete, showErrors = true }) => {
  const prefix = `insp-${node.id}`;
  const setConfig = (patch: Record<string, any>) => onChange({ config: { ...node.config, ...patch } });

  const action = useMemo(() => (node.type === 'action' ? readActionConfig(node.config) : null), [node]);
  const actionDef = action ? getActionDefinition(action.actionType) : undefined;
  const actionValues = action ? fromEngineConfig(action.actionType, action.values) : {};
  const actionErrors = action ? validateActionConfig(action.actionType, actionValues) : {};

  const setAction = (type: string) => {
    onChange({ config: { actionType: type, config: toEngineConfig(type, { ...defaultActionConfig(type) }) }, label: getActionDefinition(type)?.label });
  };
  const setActionValue = (key: string, value: any) => {
    if (!action) return;
    const next = { ...actionValues, [key]: value };
    onChange({ config: { actionType: action.actionType, config: toEngineConfig(action.actionType, next) } });
  };

  const error = node.type === 'trigger' ? validateTriggerConfig(node.config)
    : node.type === 'condition' ? validateConditionConfig(node.config)
    : node.type === 'delay' ? validateDelayConfig(node.config)
    : null;

  return (
    <div className="space-y-4" data-testid="node-inspector">
      <div className="space-y-1.5">
        <Label htmlFor={`${prefix}-label`}>Step name</Label>
        <Input id={`${prefix}-label`} className="h-11" value={node.label} onChange={(e) => onChange({ label: e.target.value })} />
      </div>

      {node.type === 'trigger' && (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${prefix}-trigger`}>Starts when</Label>
            <Select value={node.config.triggerType || 'ticket_created'} onValueChange={(v) => setConfig({ triggerType: v })}>
              <SelectTrigger id={`${prefix}-trigger`} className="h-11"><SelectValue /></SelectTrigger>
              <SelectContent>{triggerOptions().map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
            </Select>
            {triggerHint[node.config.triggerType] && <p className="text-sm text-muted-foreground">{triggerHint[node.config.triggerType]}</p>}
          </div>
          {node.config.triggerType === 'schedule' && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor={`${prefix}-sched`}>Repeat</Label>
                <Select value={node.config.scheduleType || 'interval'} onValueChange={(v) => setConfig({ scheduleType: v })}>
                  <SelectTrigger id={`${prefix}-sched`} className="h-11"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="interval">Every N minutes</SelectItem>
                    <SelectItem value="daily">Every day at a time</SelectItem>
                    <SelectItem value="cron">Cron expression</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {(node.config.scheduleType || 'interval') === 'interval' && (
                <div className="space-y-1.5">
                  <Label htmlFor={`${prefix}-every`}>Minutes between runs</Label>
                  <Input id={`${prefix}-every`} className="h-11" type="number" min={1} max={10080} value={node.config.intervalMinutes ?? ''} onChange={(e) => setConfig({ intervalMinutes: e.target.value === '' ? '' : Number(e.target.value) })} />
                </div>
              )}
              {node.config.scheduleType === 'daily' && (
                <div className="space-y-1.5">
                  <Label htmlFor={`${prefix}-time`}>Time of day</Label>
                  <Input id={`${prefix}-time`} className="h-11" type="time" value={node.config.dailyTime || ''} onChange={(e) => setConfig({ dailyTime: e.target.value })} />
                </div>
              )}
              {node.config.scheduleType === 'cron' && (
                <div className="space-y-1.5">
                  <Label htmlFor={`${prefix}-cron`}>Cron expression</Label>
                  <Input id={`${prefix}-cron`} className="h-11" placeholder="0 9 * * 1-5" value={node.config.cronExpression || ''} onChange={(e) => setConfig({ cronExpression: e.target.value })} />
                </div>
              )}
              {node.config.scheduleType !== 'interval' && (
                <div className="space-y-1.5">
                  <Label htmlFor={`${prefix}-tz`}>Time zone</Label>
                  <Input id={`${prefix}-tz`} className="h-11" placeholder="UTC" value={node.config.timezone || ''} onChange={(e) => setConfig({ timezone: e.target.value })} />
                </div>
              )}
            </>
          )}
        </div>
      )}

      {node.type === 'condition' && (
        (node.config.conditionType && node.config.conditionType !== 'field_comparison' && node.config.conditionType !== 'simple') ? (
          <Alert><AlertDescription>This check ({String(node.config.conditionType).replace(/_/g, ' ')}) is edited in the visual canvas. It keeps running as configured.</AlertDescription></Alert>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor={`${prefix}-field`}>Field</Label>
              <Select value={node.config.field || ''} onValueChange={(v) => setConfig({ conditionType: 'field_comparison', field: v })}>
                <SelectTrigger id={`${prefix}-field`} className="h-11"><SelectValue placeholder="Choose a field" /></SelectTrigger>
                <SelectContent>
                  <SelectGroup><SelectLabel>Ticket</SelectLabel>{FIELD_OPTIONS.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectGroup>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${prefix}-op`}>Check</Label>
              <Select value={node.config.operator || 'equals'} onValueChange={(v) => setConfig({ conditionType: 'field_comparison', operator: v })}>
                <SelectTrigger id={`${prefix}-op`} className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>{OPERATOR_OPTIONS.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {!['is_empty', 'is_not_empty'].includes(node.config.operator) && (
              <div className="space-y-1.5">
                <Label htmlFor={`${prefix}-value`}>Value</Label>
                <Input id={`${prefix}-value`} className="h-11" value={node.config.value ?? ''} onChange={(e) => setConfig({ conditionType: 'field_comparison', value: e.target.value })} />
              </div>
            )}
          </div>
        )
      )}

      {node.type === 'delay' && (
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${prefix}-dur`}>Wait for</Label>
            <Input id={`${prefix}-dur`} className="h-11" type="number" min={0} value={node.config.duration ?? ''} onChange={(e) => setConfig({ duration: e.target.value === '' ? '' : Number(e.target.value) })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${prefix}-unit`}>Unit</Label>
            <Select value={node.config.unit || 'minutes'} onValueChange={(v) => setConfig({ unit: v })}>
              <SelectTrigger id={`${prefix}-unit`} className="h-11"><SelectValue /></SelectTrigger>
              <SelectContent>{UNIT_OPTIONS.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
      )}

      {node.type === 'action' && action && (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor={`${prefix}-action`}>Action</Label>
            <Select value={action.actionType} onValueChange={setAction}>
              <SelectTrigger id={`${prefix}-action`} className="h-11"><SelectValue placeholder="Choose an action" /></SelectTrigger>
              <SelectContent>
                {ACTION_CATEGORIES.map((cat) => {
                  const items = ACTION_CATALOG.filter((a) => a.category === cat);
                  return items.length ? (
                    <SelectGroup key={cat}>
                      <SelectLabel>{cat}</SelectLabel>
                      {items.map((a) => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}
                    </SelectGroup>
                  ) : null;
                })}
              </SelectContent>
            </Select>
            {actionDef && <p className="text-sm text-muted-foreground">{actionDef.description}</p>}
          </div>
          {actionDef ? (
            <>
              <ActionConfigFields definition={actionDef} values={actionValues} errors={actionErrors} showErrors={showErrors} onChange={setActionValue} idPrefix={prefix} />
              {showErrors && actionErrors._form && <p role="alert" className="text-sm text-destructive">{actionErrors._form}</p>}
            </>
          ) : (
            <Alert variant="destructive"><AlertDescription>{actionErrors._form || 'Choose an action'}</AlertDescription></Alert>
          )}
        </div>
      )}

      {node.type === 'end' && <p className="text-sm text-muted-foreground">Ends this branch of the workflow. Nothing to configure.</p>}

      {showErrors && error && <p role="alert" className="text-sm text-destructive">{error}</p>}

      {onDelete && (
        <Button type="button" variant="outline" className="min-h-[44px] w-full text-destructive hover:text-destructive" onClick={onDelete}>
          <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />Delete this step
        </Button>
      )}
    </div>
  );
};

export default NodeInspector;
