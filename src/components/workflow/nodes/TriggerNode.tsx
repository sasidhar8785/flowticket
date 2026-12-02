import React, { useEffect, useMemo, useState } from 'react';
import { Handle, Position, NodeProps } from 'reactflow';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Zap, Settings, Trash2 } from 'lucide-react';
import { SUPPORTED_TRIGGER_TYPES, cleanDomainTriggerConfig, isDomainTrigger, validateTriggerConfig } from '../nodeValidation';
import { DomainTriggerFields, describeDomainTrigger } from './DomainTriggerFields';
import { useWorkflowId } from '../WorkflowIdContext';
import { ApiTriggerPanel, WebhookTriggerPanel } from './InboundTriggerPanel';

type TicketFilter = {
  statuses?: string[];
  priorities?: string[];
  unassigned?: boolean;
  olderThanHours?: number | '';
  notUpdatedForHours?: number | '';
  category?: string;
  cooldownHours?: number | '';
};

type TriggerConfig = {
  triggerType: string;
  conditions?: any;
  schedule?: string;
  scheduleType?: 'interval' | 'daily' | 'cron';
  intervalMinutes?: number | '';
  dailyTime?: string;
  cronExpression?: string;
  timezone?: string;
  ticketFilter?: TicketFilter;
  [key: string]: any;
};

interface TriggerNodeData {
  label: string;
  config: TriggerConfig;
  onEdit?: (nodeId: string, config: any) => void;
  onDelete?: (nodeId: string) => void;
}

const STATUS_OPTIONS = [['open', 'Open'], ['in_progress', 'In progress'], ['waiting', 'Waiting']];
const PRIORITY_OPTIONS = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['critical', 'Critical']];

/** Older workflows stored one free text `schedule` (a cron expression); open those as cron. */
const normalizeConfig = (raw: any): TriggerConfig => {
  const base: TriggerConfig = { ...(raw || {}), triggerType: raw?.triggerType || 'ticket_created' };
  // a trigger type this builder does not know (older or hand-written workflow): leave it as is so it shows as unsupported
  if (!SUPPORTED_TRIGGER_TYPES.some((t) => t.value === base.triggerType)) return base;
  if (base.triggerType === 'schedule' && !base.scheduleType) {
    const text = String(base.schedule || '').trim();
    const every = /^every\s+(\d+)\s*(m|min|mins|minute|minutes)$/i.exec(text);
    const daily = /^(?:daily|every day)\s+at\s+(\d{1,2}:\d{2})$/i.exec(text);
    if (every) return { ...base, scheduleType: 'interval', intervalMinutes: Number(every[1]) };
    if (daily) return { ...base, scheduleType: 'daily', dailyTime: daily[1].padStart(5, '0') };
    return { ...base, scheduleType: text ? 'cron' : 'interval', cronExpression: text || undefined, intervalMinutes: text ? undefined : 60 };
  }
  return base;
};

/** Plain-text version stored next to the structured fields (older readers use `schedule`). */
const scheduleText = (c: TriggerConfig): string | undefined => {
  if (c.scheduleType === 'interval' && c.intervalMinutes) return `every ${c.intervalMinutes} minutes`;
  if (c.scheduleType === 'daily' && c.dailyTime) return `daily at ${c.dailyTime}`;
  if (c.scheduleType === 'cron') return c.cronExpression?.trim() || undefined;
  return undefined;
};

const describeSchedule = (c: TriggerConfig): string => {
  const tz = c.timezone ? ` (${c.timezone})` : ' (UTC)';
  if (c.scheduleType === 'interval') return `Every ${c.intervalMinutes || '?'} minutes`;
  if (c.scheduleType === 'daily') return `Daily at ${c.dailyTime || '?'}${tz}`;
  if (c.scheduleType === 'cron') return `${c.cronExpression || c.schedule || 'No expression'}${tz}`;
  return c.schedule || '';
};

const TriggerNode: React.FC<NodeProps<TriggerNodeData>> = ({ id, data, selected }) => {
  const contextWorkflowId = useWorkflowId();
  const workflowId = (data as any).workflowId || contextWorkflowId;
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const saved = useMemo(() => normalizeConfig(data.config), [data.config]);
  const [config, setConfig] = useState<TriggerConfig>(saved);

  useEffect(() => { setConfig(saved); }, [saved]);

  const error = validateTriggerConfig(config);
  const savedError = validateTriggerConfig(saved);
  const typeLabel = SUPPORTED_TRIGGER_TYPES.find((t) => t.value === saved.triggerType)?.label;
  const filter: TicketFilter = config.ticketFilter || {};
  const setFilter = (patch: Partial<TicketFilter>) => setConfig({ ...config, ticketFilter: { ...filter, ...patch } });
  const toggle = (list: string[] | undefined, value: string) => ((list || []).includes(value) ? (list || []).filter((v) => v !== value) : [...(list || []), value]);

  const handleSave = () => {
    if (error) { setShowErrors(true); return; }
    if (isDomainTrigger(config.triggerType)) {
      data.onEdit?.(id, cleanDomainTriggerConfig(config));
      setIsConfigOpen(false);
      return;
    }
    const out: TriggerConfig = { ...config };
    if (out.triggerType === 'schedule') {
      out.schedule = scheduleText(out);
      const f = out.ticketFilter || {};
      const clean: Record<string, any> = {};
      if (f.statuses?.length) clean.statuses = f.statuses;
      if (f.priorities?.length) clean.priorities = f.priorities;
      if (f.unassigned) clean.unassigned = true;
      for (const k of ['olderThanHours', 'notUpdatedForHours', 'cooldownHours'] as const) if (f[k] !== undefined && f[k] !== '') clean[k] = Number(f[k]);
      if (f.category?.trim()) clean.category = f.category.trim();
      if (Object.keys(clean).length) out.ticketFilter = clean; else delete out.ticketFilter;
      if (out.scheduleType !== 'interval') delete out.intervalMinutes;
      if (out.scheduleType !== 'daily') delete out.dailyTime;
      if (out.scheduleType !== 'cron') delete out.cronExpression;
    } else {
      for (const k of ['schedule', 'scheduleType', 'intervalMinutes', 'dailyTime', 'cronExpression', 'timezone', 'ticketFilter']) delete out[k];
    }
    data.onEdit?.(id, out);
    setIsConfigOpen(false);
  };

  const color = saved.triggerType === 'schedule' ? 'bg-purple-500'
    : saved.triggerType === 'manual' ? 'bg-orange-500'
    : ['webhook', 'api_call'].includes(saved.triggerType) ? 'bg-teal-500'
    : isDomainTrigger(saved.triggerType) ? 'bg-indigo-500' : 'bg-blue-500';

  return (
    <div className={`relative ${selected ? 'ring-2 ring-blue-500' : ''}`}>
      <Card className="w-64 border-2 border-blue-200 bg-blue-50 shadow-lg dark:border-blue-900 dark:bg-blue-950/30">
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <div className="flex min-w-0 items-center space-x-2">
              <div className={`rounded-full p-1 text-white ${color}`}><Zap className="h-4 w-4" /></div>
              <div className="min-w-0">
                <h4 className="text-sm font-semibold">Trigger</h4>
                <p className="truncate text-xs text-muted-foreground">{typeLabel || 'Choose a trigger'}</p>
              </div>
            </div>
            <div className="flex space-x-1">
              <Dialog open={isConfigOpen} onOpenChange={(open) => { setIsConfigOpen(open); if (open) setShowErrors(false); }}>
                <DialogTrigger asChild>
                  <Button variant="ghost" size="icon" className="h-9 w-9" aria-label="Configure trigger"><Settings className="h-4 w-4" /></Button>
                </DialogTrigger>
                <DialogContent className="max-w-lg">
                  <DialogHeader>
                    <DialogTitle>Configure trigger</DialogTitle>
                    <DialogDescription>When should this workflow start?</DialogDescription>
                  </DialogHeader>
                  <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
                    {!SUPPORTED_TRIGGER_TYPES.some((t) => t.value === config.triggerType) && (
                      <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                        &quot;{config.triggerType}&quot; is not a trigger the workflow engine fires. Choose another one.
                      </div>
                    )}
                    <div className="space-y-1.5">
                      <Label htmlFor={`${id}-trigger`}>Trigger type</Label>
                      <Select value={SUPPORTED_TRIGGER_TYPES.some((t) => t.value === config.triggerType) ? config.triggerType : ''} onValueChange={(value) => setConfig({ ...config, triggerType: value, ...(value === 'schedule' && !config.scheduleType ? { scheduleType: 'interval', intervalMinutes: 60 } : {}) })}>
                        <SelectTrigger id={`${id}-trigger`} className="h-11"><SelectValue placeholder="Choose a trigger" /></SelectTrigger>
                        <SelectContent>
                          {SUPPORTED_TRIGGER_TYPES.map((t) => (<SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>))}
                        </SelectContent>
                      </Select>
                    </div>

                    {config.triggerType === 'schedule' && (
                      <>
                        <div className="space-y-1.5">
                          <Label>Repeat</Label>
                          <Select value={config.scheduleType || 'interval'} onValueChange={(value: any) => setConfig({ ...config, scheduleType: value })}>
                            <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="interval">Every N minutes</SelectItem>
                              <SelectItem value="daily">Every day at a set time</SelectItem>
                              <SelectItem value="cron">Cron expression</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        {(config.scheduleType || 'interval') === 'interval' && (
                          <div className="space-y-1.5">
                            <Label htmlFor={`${id}-every`}>Minutes between runs</Label>
                            <Input id={`${id}-every`} className="h-11" type="number" min={1} max={10080} value={config.intervalMinutes ?? ''} onChange={(e) => setConfig({ ...config, intervalMinutes: e.target.value === '' ? '' : Number(e.target.value) })} />
                          </div>
                        )}
                        {config.scheduleType === 'daily' && (
                          <div className="space-y-1.5">
                            <Label htmlFor={`${id}-daily`}>Time of day</Label>
                            <Input id={`${id}-daily`} className="h-11" type="time" value={config.dailyTime || ''} onChange={(e) => setConfig({ ...config, dailyTime: e.target.value })} />
                          </div>
                        )}
                        {config.scheduleType === 'cron' && (
                          <div className="space-y-1.5">
                            <Label htmlFor={`${id}-cron`}>Cron expression</Label>
                            <Input id={`${id}-cron`} className="h-11 font-mono" value={config.cronExpression || ''} onChange={(e) => setConfig({ ...config, cronExpression: e.target.value })} placeholder="0 9 * * 1-5" />
                            <p className="text-sm text-muted-foreground">Minute, hour, day of month, month, day of week. &quot;0 9 * * 1-5&quot; runs at 9:00 on weekdays.</p>
                          </div>
                        )}
                        {config.scheduleType !== 'interval' && (
                          <div className="space-y-1.5">
                            <Label htmlFor={`${id}-tz`}>Time zone</Label>
                            <Input id={`${id}-tz`} className="h-11" value={config.timezone || ''} onChange={(e) => setConfig({ ...config, timezone: e.target.value })} placeholder="UTC, Europe/Berlin, America/New_York" />
                          </div>
                        )}

                        <fieldset className="space-y-3 rounded-md border p-3">
                          <legend className="px-1 text-sm font-medium">Run for matching tickets (optional)</legend>
                          <p className="text-sm text-muted-foreground">Leave everything empty to run once per schedule without a ticket. With a filter the workflow runs once for each matching ticket (up to 50 per run) and skips a ticket it already handled within the cooldown.</p>
                          <div className="space-y-1.5">
                            <Label>Statuses</Label>
                            <div className="flex flex-wrap gap-3">
                              {STATUS_OPTIONS.map(([value, label]) => (
                                <div key={value} className="flex min-h-[44px] items-center gap-2">
                                  <Checkbox id={`${id}-st-${value}`} checked={(filter.statuses || []).includes(value)} onCheckedChange={() => setFilter({ statuses: toggle(filter.statuses, value) })} />
                                  <Label htmlFor={`${id}-st-${value}`} className="cursor-pointer font-normal">{label}</Label>
                                </div>
                              ))}
                            </div>
                          </div>
                          <div className="space-y-1.5">
                            <Label>Priorities</Label>
                            <div className="flex flex-wrap gap-3">
                              {PRIORITY_OPTIONS.map(([value, label]) => (
                                <div key={value} className="flex min-h-[44px] items-center gap-2">
                                  <Checkbox id={`${id}-pr-${value}`} checked={(filter.priorities || []).includes(value)} onCheckedChange={() => setFilter({ priorities: toggle(filter.priorities, value) })} />
                                  <Label htmlFor={`${id}-pr-${value}`} className="cursor-pointer font-normal">{label}</Label>
                                </div>
                              ))}
                            </div>
                          </div>
                          <div className="flex min-h-[44px] items-center gap-2">
                            <Checkbox id={`${id}-unassigned`} checked={filter.unassigned === true} onCheckedChange={(c) => setFilter({ unassigned: c === true })} />
                            <Label htmlFor={`${id}-unassigned`} className="cursor-pointer font-normal">Only unassigned tickets</Label>
                          </div>
                          <div className="grid grid-cols-3 gap-3">
                            <div className="space-y-1.5">
                              <Label htmlFor={`${id}-older`}>Older than (h)</Label>
                              <Input id={`${id}-older`} className="h-11" type="number" min={1} value={filter.olderThanHours ?? ''} onChange={(e) => setFilter({ olderThanHours: e.target.value === '' ? '' : Number(e.target.value) })} />
                            </div>
                            <div className="space-y-1.5">
                              <Label htmlFor={`${id}-stale`}>Idle for (h)</Label>
                              <Input id={`${id}-stale`} className="h-11" type="number" min={1} value={filter.notUpdatedForHours ?? ''} onChange={(e) => setFilter({ notUpdatedForHours: e.target.value === '' ? '' : Number(e.target.value) })} />
                            </div>
                            <div className="space-y-1.5">
                              <Label htmlFor={`${id}-cool`}>Cooldown (h)</Label>
                              <Input id={`${id}-cool`} className="h-11" type="number" min={0} placeholder="24" value={filter.cooldownHours ?? ''} onChange={(e) => setFilter({ cooldownHours: e.target.value === '' ? '' : Number(e.target.value) })} />
                            </div>
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor={`${id}-cat`}>Category</Label>
                            <Input id={`${id}-cat`} className="h-11" value={filter.category || ''} onChange={(e) => setFilter({ category: e.target.value })} placeholder="Any category" />
                          </div>
                        </fieldset>
                      </>
                    )}

                    {isDomainTrigger(config.triggerType) && <DomainTriggerFields id={id} config={config} onChange={setConfig} />}
                    {config.triggerType === 'webhook' && <WebhookTriggerPanel id={id} workflowId={workflowId} />}
                    {config.triggerType === 'api_call' && <ApiTriggerPanel id={id} workflowId={workflowId} />}

                    {showErrors && error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                  </div>
                  <div className="flex justify-end gap-2 border-t pt-4">
                    <Button variant="outline" className="h-11" onClick={() => setIsConfigOpen(false)}>Cancel</Button>
                    <Button className="h-11" onClick={handleSave}>Save</Button>
                  </div>
                </DialogContent>
              </Dialog>
              <Button variant="ghost" size="icon" className="h-9 w-9 text-destructive hover:text-destructive" onClick={() => data.onDelete?.(id)} aria-label="Delete trigger">
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1">
              <Badge variant="secondary" className="text-xs">{typeLabel || 'Unsupported'}</Badge>
              {savedError && <Badge variant="destructive" className="text-xs">Needs setup</Badge>}
            </div>
            {saved.triggerType === 'schedule' && !savedError && <p className="truncate text-xs text-muted-foreground">{describeSchedule(saved)}</p>}
            {isDomainTrigger(saved.triggerType) && !savedError && <p className="truncate text-xs text-muted-foreground">{describeDomainTrigger(saved)}</p>}
            {saved.triggerType === 'webhook' && <p className="truncate text-xs text-muted-foreground">Starts when a signed request arrives</p>}
            {saved.triggerType === 'api_call' && <p className="truncate text-xs text-muted-foreground">Starts from an API call</p>}
          </div>
        </CardContent>
      </Card>

      <Handle type="source" position={Position.Bottom} className="h-3 w-3 border-2 border-white bg-blue-500" />
    </div>
  );
};

export default TriggerNode;
