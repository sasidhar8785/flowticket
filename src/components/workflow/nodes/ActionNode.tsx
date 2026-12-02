import React, { useEffect, useMemo, useState } from 'react';
import { Handle, Position, NodeProps } from 'reactflow';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import {
  Play, Settings, Trash2, Mail, MessageSquare, Bell, Database, Webhook, UserPlus, AlertTriangle, Tag, BookOpen,
  MessageCircle, Send, Users, Clock, CalendarClock, ShieldCheck, Timer, GitBranch, Server, Smartphone, Link2,
  Brain, Sparkles, FileText, Star, BarChart3, Archive, RefreshCw, Code2, ShieldAlert, Plug
} from 'lucide-react';
import {
  ACTION_CATALOG, ACTION_CATEGORIES, canonicalActionType, defaultActionConfig, fromEngineConfig, getActionDefinition,
  readActionConfig, summarizeAction, toEngineConfig, validateActionConfig
} from '../actionCatalog';
import { ActionConfigFields } from '../ActionConfigFields';
import { useCustomScriptsEnabled } from '../CustomScriptsSetting';

interface ActionNodeData {
  label: string;
  config: {
    actionType: string;
    config: any;
    name?: string;
    description?: string;
  };
  onEdit?: (nodeId: string, config: any) => void;
  onDelete?: (nodeId: string) => void;
}

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  send_notification: Bell, send_email: Mail, send_sms: Smartphone, send_slack: MessageSquare, send_teams: MessageSquare,
  update_ticket: Database, update_custom_field: Database, add_tags: Tag, add_comment: MessageCircle, create_ticket: Send,
  create_subtask: GitBranch, assign_ticket: UserPlus, assign_team: Users, escalate: AlertTriangle, set_sla: Timer,
  approval_request: ShieldCheck, wait: Clock, schedule_task: CalendarClock, kb_search: BookOpen, cmdb_link: Server, webhook: Webhook,
  api_call: Webhook, ai_classify: Brain, ai_suggest: Sparkles, cmdb_update: Server, update_metrics: BarChart3, create_document: FileText,
  send_survey: Star, create_channel: Users, archive_channel: Archive, data_transform: RefreshCw, custom_script: Code2, mcp_call_tool: Plug
};

const COLORS: Record<string, string> = {
  Communication: 'bg-blue-500', 'Ticket management': 'bg-green-500', 'Routing and escalation': 'bg-red-500',
  'Approvals and timing': 'bg-slate-600', 'AI and knowledge': 'bg-violet-500', 'Configuration items': 'bg-cyan-500',
  'Analytics and documents': 'bg-amber-500', Integrations: 'bg-indigo-500', Advanced: 'bg-zinc-700'
};

const ActionNode: React.FC<NodeProps<ActionNodeData>> = ({ id, data, selected }) => {
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  const [showErrors, setShowErrors] = useState(false);

  const initial = useMemo(() => {
    const { actionType, values, name } = readActionConfig(data.config);
    return { actionType, values: fromEngineConfig(actionType, values), name };
  }, [data.config]);

  const [actionType, setActionType] = useState<string>(initial.actionType);
  const [values, setValues] = useState<Record<string, any>>(initial.values);
  const [name, setName] = useState<string>(initial.name);

  // Reload the form whenever the saved config changes (another workflow was loaded, a save went through)
  useEffect(() => {
    setActionType(initial.actionType);
    setValues(initial.values);
    setName(initial.name);
  }, [initial]);

  const definition = getActionDefinition(actionType);
  const scriptsSetting = useCustomScriptsEnabled(isConfigOpen && actionType === 'custom_script');
  const errors = useMemo(() => validateActionConfig(actionType, values), [actionType, values]);
  const errorCount = Object.keys(errors).length;

  // validity of what is SAVED (node card badge), not of the form being edited
  const savedErrors = useMemo(() => validateActionConfig(initial.actionType, initial.values), [initial]);
  const savedDefinition = getActionDefinition(initial.actionType);
  const savedNeedsSetup = Object.keys(savedErrors).length > 0;

  const handleOpenChange = (open: boolean) => {
    setIsConfigOpen(open);
    if (open) setShowErrors(false);
  };

  const handleSave = () => {
    if (errorCount > 0) {
      setShowErrors(true);
      return;
    }
    data.onEdit?.(id, {
      actionType: canonicalActionType(actionType),
      name: name.trim(),
      description: '',
      config: toEngineConfig(canonicalActionType(actionType), values)
    });
    setIsConfigOpen(false);
  };

  const handleTypeChange = (next: string) => {
    setActionType(next);
    setValues(defaultActionConfig(next));
    setShowErrors(false);
  };

  const Icon = (savedDefinition && ICONS[savedDefinition.value]) || Play;
  const color = savedDefinition ? COLORS[savedDefinition.category] || 'bg-gray-500' : 'bg-gray-500';
  const summary = summarizeAction(initial.actionType, initial.values);

  return (
    <div className={`relative ${selected ? 'ring-2 ring-green-500' : ''}`}>
      <Card className="w-64 border-2 border-green-200 bg-green-50 shadow-lg dark:border-green-900 dark:bg-green-950/30">
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <div className="flex min-w-0 items-center space-x-2">
              <div className={`rounded-full p-1 text-white ${color}`}>
                <Icon className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h4 className="text-sm font-semibold">Action</h4>
                <p className="truncate text-xs text-muted-foreground">{savedDefinition?.label || 'Choose an action'}</p>
              </div>
            </div>
            <div className="flex space-x-1">
              <Dialog open={isConfigOpen} onOpenChange={handleOpenChange}>
                <DialogTrigger asChild>
                  <Button variant="ghost" size="icon" className="h-9 w-9" aria-label="Configure action">
                    <Settings className="h-4 w-4" />
                  </Button>
                </DialogTrigger>
                <DialogContent className="max-w-lg">
                  <DialogHeader>
                    <DialogTitle>Configure action</DialogTitle>
                    <DialogDescription>{definition?.description || 'Choose what this step does.'}</DialogDescription>
                  </DialogHeader>
                  <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
                    {!definition && actionType && (
                      <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                        &quot;{actionType}&quot; is no longer available because the workflow engine cannot run it. Choose another action below.
                      </div>
                    )}
                    <div className="space-y-1.5">
                      <Label htmlFor={`${id}-type`}>Action type</Label>
                      <Select value={definition ? definition.value : ''} onValueChange={handleTypeChange}>
                        <SelectTrigger id={`${id}-type`} className="h-11">
                          <SelectValue placeholder="Select an action type" />
                        </SelectTrigger>
                        <SelectContent className="max-h-80">
                          {ACTION_CATEGORIES.map((category) => {
                            const items = ACTION_CATALOG.filter((a) => a.category === category);
                            if (items.length === 0) return null;
                            return (
                              <SelectGroup key={category}>
                                <SelectLabel>{category}</SelectLabel>
                                {items.map((a) => {
                                  const ItemIcon = ICONS[a.value] || Link2;
                                  return (
                                    <SelectItem key={a.value} value={a.value}>
                                      <span className="flex items-center gap-2"><ItemIcon className="h-4 w-4" />{a.label}</span>
                                    </SelectItem>
                                  );
                                })}
                              </SelectGroup>
                            );
                          })}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor={`${id}-name`}>Step name</Label>
                      <Input id={`${id}-name`} className="h-11" value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional, shown on the canvas" />
                    </div>

                    {actionType === 'custom_script' && scriptsSetting.enabled === false && (
                      <div role="status" className="flex gap-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                        <p>Custom scripts are off for this workspace, so this step fails until a workspace admin turns them on in the workflow settings. You can still save the script.</p>
                      </div>
                    )}

                    {definition && (
                      <ActionConfigFields
                        definition={definition}
                        values={values}
                        errors={errors}
                        showErrors={showErrors}
                        idPrefix={id}
                        onChange={(key, value) => setValues((prev) => ({ ...prev, [key]: value }))}
                      />
                    )}

                    {showErrors && errors._form && (
                      <p role="alert" className="text-sm text-destructive">{errors._form}</p>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-3 border-t pt-4">
                    <p className="text-sm text-muted-foreground" aria-live="polite">
                      {showErrors && errorCount > 0 ? `${errorCount} ${errorCount === 1 ? 'setting needs' : 'settings need'} attention` : ''}
                    </p>
                    <div className="flex gap-2">
                      <Button variant="outline" className="h-11" onClick={() => setIsConfigOpen(false)}>Cancel</Button>
                      <Button className="h-11" onClick={handleSave}>Save</Button>
                    </div>
                  </div>
                </DialogContent>
              </Dialog>
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 text-destructive hover:text-destructive"
                onClick={() => data.onDelete?.(id)}
                aria-label="Delete action"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1">
              <Badge variant="secondary" className="text-xs">{savedDefinition?.label || 'Not set up'}</Badge>
              {(savedNeedsSetup || !savedDefinition) && (
                <Badge variant="destructive" className="text-xs">{savedDefinition ? 'Needs setup' : 'Unsupported'}</Badge>
              )}
            </div>
            {initial.name && <p className="truncate text-xs font-medium">{initial.name}</p>}
            {summary && <p className="truncate text-xs text-muted-foreground">{summary}</p>}
          </div>
        </CardContent>
      </Card>

      <Handle type="target" position={Position.Top} className="h-3 w-3 border-2 border-white bg-green-500" />
      <Handle type="source" position={Position.Bottom} className="h-3 w-3 border-2 border-white bg-green-500" />
    </div>
  );
};

export default ActionNode;
