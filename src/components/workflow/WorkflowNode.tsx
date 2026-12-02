import React, { useState, useRef, useEffect } from 'react';
import { useDrag } from 'react-dnd';
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { X, GripVertical, Settings, AlertTriangle, Flag, Bell, Zap, GitBranch, RotateCcw } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { WorkflowItem } from './WorkflowCanvas';
import {
  ACTION_CATALOG, ACTION_CATEGORIES, defaultActionConfig, fromEngineConfig, getActionDefinition, readActionConfig, summarizeAction, validateActionConfig
} from './actionCatalog';
import { ActionConfigFields } from './ActionConfigFields';
import { SUPPORTED_TRIGGER_TYPES } from './nodeValidation';
import { useWorkflowId } from './WorkflowIdContext';
import { ApiTriggerPanel, WebhookTriggerPanel } from './nodes/InboundTriggerPanel';

interface WorkflowNodeProps {
  item: WorkflowItem;
  isSelected: boolean;
  isConnecting: boolean;
  onSelect: () => void;
  onPositionChange: (id: string, position: { x: number; y: number }) => void;
  onDataChange: (id: string, data: Record<string, any>) => void;
  onDelete: (id: string) => void;
  onStartConnection: (id: string) => void;
  onEndConnection: (id: string) => void;
}

const nodeIcons: Record<string, React.FC<any>> = {
  CONDITION: AlertTriangle,
  ACTION: Flag,
  NOTIFICATION: Bell,
  TRIGGER: Zap,
  BRANCH: GitBranch,
  LOOP: RotateCcw
};

const nodeColors: Record<string, string> = {
  CONDITION: 'border-yellow-500 bg-yellow-50',
  ACTION: 'border-blue-500 bg-blue-50',
  NOTIFICATION: 'border-green-500 bg-green-50',
  TRIGGER: 'border-purple-500 bg-purple-50',
  BRANCH: 'border-orange-500 bg-orange-50',
  LOOP: 'border-pink-500 bg-pink-50'
};

/** Full action form (every action the engine can run) for an item of the drag-and-drop builders. */
const ActionItemEditor: React.FC<{ item: WorkflowItem; open: boolean; onClose: () => void; onDataChange: (id: string, data: Record<string, any>) => void }> = ({ item, open, onClose, onDataChange }) => {
  const initial = React.useMemo(() => {
    const { actionType, values } = readActionConfig(item.data);
    return { actionType, values: { ...fromEngineConfig(actionType, values) } };
  }, [item.data]);
  const [actionType, setActionType] = useState(initial.actionType);
  const [values, setValues] = useState<Record<string, any>>(initial.values);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => { if (open) { setActionType(initial.actionType); setValues(initial.values); setShowErrors(false); } }, [open, initial]);

  const definition = getActionDefinition(actionType);
  const errors = validateActionConfig(actionType, values);
  const count = Object.keys(errors).length;

  const save = () => {
    if (count > 0) { setShowErrors(true); return; }
    // keys of a previous action type are cleared (onDataChange merges)
    const cleared: Record<string, any> = {};
    for (const k of Object.keys(item.data || {})) cleared[k] = undefined;
    onDataChange(item.id, { ...cleared, ...values, actionType: definition?.value || actionType });
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg" onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>Configure action</DialogTitle>
          <DialogDescription>{definition?.description || 'Choose what this step does.'}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
          <div className="space-y-1.5">
            <Label htmlFor={`${item.id}-action-type`}>Action type</Label>
            <Select value={definition ? definition.value : ''} onValueChange={(next) => { setActionType(next); setValues(defaultActionConfig(next)); setShowErrors(false); }}>
              <SelectTrigger id={`${item.id}-action-type`} className="h-11"><SelectValue placeholder="Select an action type" /></SelectTrigger>
              <SelectContent className="max-h-80">
                {ACTION_CATEGORIES.map((category) => {
                  const entries = ACTION_CATALOG.filter((a) => a.category === category);
                  return entries.length === 0 ? null : (
                    <SelectGroup key={category}>
                      <SelectLabel>{category}</SelectLabel>
                      {entries.map((a) => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}
                    </SelectGroup>
                  );
                })}
              </SelectContent>
            </Select>
          </div>
          {definition && (
            <ActionConfigFields definition={definition} values={values} errors={errors} showErrors={showErrors} idPrefix={item.id} onChange={(k, v) => setValues((prev) => ({ ...prev, [k]: v }))} />
          )}
          {showErrors && errors._form && <p role="alert" className="text-sm text-destructive">{errors._form}</p>}
        </div>
        <div className="flex items-center justify-between gap-3 border-t pt-4">
          <p className="text-sm text-muted-foreground" aria-live="polite">{showErrors && count > 0 ? `${count} ${count === 1 ? 'setting needs' : 'settings need'} attention` : ''}</p>
          <div className="flex gap-2">
            <Button variant="outline" className="h-11" onClick={onClose}>Cancel</Button>
            <Button className="h-11" onClick={save}>Save</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export const WorkflowNode: React.FC<WorkflowNodeProps> = ({
  item,
  isSelected,
  isConnecting,
  onSelect,
  onPositionChange,
  onDataChange,
  onDelete,
  onStartConnection,
  onEndConnection
}) => {
  const workflowId = useWorkflowId();
  const [isEditing, setIsEditing] = useState(false);
  const [isActionDialogOpen, setIsActionDialogOpen] = useState(false);
  const nodeRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Remove React DND for existing nodes - only use manual dragging
  // const [{ isDraggging }, drag] = useDrag({
  //   type: 'WORKFLOW_NODE',
  //   item: { id: item.id, type: item.type },
  //   collect: (monitor) => ({
  //     isDraggging: !!monitor.isDragging(),
  //   }),
  // });

  // useEffect(() => {
  //   drag(nodeRef);
  // }, [drag]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget || (e.target as HTMLElement).closest('.drag-handle')) {
      setIsDragging(true);
      const startX = e.clientX - item.position.x;
      const startY = e.clientY - item.position.y;

      const handleMouseMove = (e: MouseEvent) => {
        const newPosition = {
          x: e.clientX - startX,
          y: e.clientY - startY
        };
        onPositionChange(item.id, newPosition);
      };

      const handleMouseUp = () => {
        setIsDragging(false);
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
      };

      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
    }
  };

  const handleConnectionPortClick = (e: React.MouseEvent, isOutput: boolean) => {
    e.stopPropagation();
    if (isConnecting) {
      onEndConnection(item.id);
    } else if (isOutput) {
      onStartConnection(item.id);
    }
  };

  const renderNodeContent = () => {
    switch (item.type) {
      case 'CONDITION':
        return (
          <div className="space-y-2">
            <Select 
              value={item.data.field || 'priority'} 
              onValueChange={(value) => onDataChange(item.id, { field: value })}
            >
              <SelectTrigger className="h-11 w-full">
                <SelectValue placeholder="Field" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="priority">Priority</SelectItem>
                <SelectItem value="status">Status</SelectItem>
                <SelectItem value="category">Category</SelectItem>
                <SelectItem value="assignee">Assignee</SelectItem>
                <SelectItem value="title">Title</SelectItem>
                <SelectItem value="tags">Tags</SelectItem>
              </SelectContent>
            </Select>
            <Select 
              value={item.data.operator || 'equals'} 
              onValueChange={(value) => onDataChange(item.id, { operator: value })}
            >
              <SelectTrigger className="h-11 w-full">
                <SelectValue placeholder="Operator" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="equals">Equals</SelectItem>
                <SelectItem value="not_equals">Does not equal</SelectItem>
                <SelectItem value="contains">Contains</SelectItem>
                <SelectItem value="greater_than">Greater than</SelectItem>
                <SelectItem value="less_than">Less than</SelectItem>
                <SelectItem value="starts_with">Starts with</SelectItem>
                <SelectItem value="ends_with">Ends with</SelectItem>
                <SelectItem value="matches_regex">Matches a pattern</SelectItem>
                <SelectItem value="is_empty">Is empty</SelectItem>
                <SelectItem value="is_not_empty">Is not empty</SelectItem>
              </SelectContent>
            </Select>
            <Input className="h-11"
              placeholder="Value" 
              value={item.data.value || ''} 
              onChange={(e) => onDataChange(item.id, { value: e.target.value })}
            />
          </div>
        );

      case 'ACTION': {
        const { actionType, values } = readActionConfig(item.data);
        const def = getActionDefinition(actionType);
        const needsSetup = Object.keys(validateActionConfig(actionType, fromEngineConfig(actionType, values))).length > 0;
        const summary = summarizeAction(actionType, values);
        return (
          <div className="space-y-2">
            <p className="text-sm font-medium">{def?.label || 'Choose an action'}</p>
            {summary && <p className="truncate text-xs text-muted-foreground">{summary}</p>}
            {needsSetup && <Badge variant="destructive" className="text-xs">Needs setup</Badge>}
            <Button variant="outline" className="h-11 w-full" onClick={(e) => { e.stopPropagation(); setIsActionDialogOpen(true); }}>
              Configure action
            </Button>
          </div>
        );
      }

      case 'NOTIFICATION':
        return (
          <div className="space-y-2">
            <Select 
              value={item.data.method || 'email'} 
              onValueChange={(value) => onDataChange(item.id, { method: value })}
            >
              <SelectTrigger className="h-11 w-full">
                <SelectValue placeholder="Method" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="email">Email</SelectItem>
                <SelectItem value="slack">Slack webhook</SelectItem>
                <SelectItem value="teams">Microsoft Teams webhook</SelectItem>
                <SelectItem value="webhook">Generic webhook</SelectItem>
                <SelectItem value="sms">SMS</SelectItem>
                <SelectItem value="in_app">In-app</SelectItem>
                <SelectItem value="push">Push (in-app and live pop-up)</SelectItem>
                <SelectItem value="all">All channels</SelectItem>
              </SelectContent>
            </Select>
            <Input className="h-11"
              placeholder="Recipients" 
              value={item.data.recipients || ''} 
              onChange={(e) => onDataChange(item.id, { recipients: e.target.value })}
            />
            <Input className="h-11"
              placeholder="Message" 
              value={item.data.message || ''} 
              onChange={(e) => onDataChange(item.id, { message: e.target.value })}
            />
          </div>
        );

      case 'TRIGGER': {
        const current = String(item.data.triggerType || 'ticket_created');
        const shown = current === 'ticket_resolved' ? 'ticket_closed' : current === 'time_based' ? 'schedule' : current;
        return (
          <div className="space-y-2">
            <Select value={shown} onValueChange={(value) => onDataChange(item.id, { triggerType: value })}>
              <SelectTrigger className="h-11 w-full" aria-label="Trigger type">
                <SelectValue placeholder="Trigger type" />
              </SelectTrigger>
              <SelectContent>
                {SUPPORTED_TRIGGER_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
            {shown === 'schedule' && (
              <div className="space-y-1">
                <Label htmlFor={`${item.id}-every`} className="text-xs">Minutes between runs</Label>
                <Input id={`${item.id}-every`} className="h-11" type="number" min={1} max={10080}
                  value={item.data.intervalMinutes ?? 60}
                  onChange={(e) => onDataChange(item.id, { scheduleType: 'interval', intervalMinutes: e.target.value === '' ? '' : Number(e.target.value) })} />
              </div>
            )}
            {shown === 'webhook' && <WebhookTriggerPanel id={item.id} workflowId={workflowId} />}
            {shown === 'api_call' && <ApiTriggerPanel id={item.id} workflowId={workflowId} />}
          </div>
        );
      }

      case 'BRANCH':
        return (
          <div className="space-y-2">
            <Input className="h-11"
              placeholder="Branch Name" 
              value={item.data.name || ''} 
              onChange={(e) => onDataChange(item.id, { name: e.target.value })}
            />
            <p className="text-xs text-muted-foreground">
              Creates multiple execution paths
            </p>
          </div>
        );

      case 'LOOP':
        return (
          <div className="space-y-2">
            <Input className="h-11"
              placeholder="Loop Condition" 
              value={item.data.condition || ''} 
              onChange={(e) => onDataChange(item.id, { condition: e.target.value })}
            />
            <Input className="h-11"
              type="number"
              placeholder="Max Iterations" 
              value={item.data.maxIterations || ''} 
              onChange={(e) => onDataChange(item.id, { maxIterations: e.target.value })}
            />
          </div>
        );

      default:
        return <div>Unknown node type</div>;
    }
  };

  const IconComponent = nodeIcons[item.type] || AlertTriangle;
  const nodeColorClasses = nodeColors[item.type] || 'border-gray-500 bg-gray-50';

  return (
    <div
      ref={nodeRef}
      className={`absolute cursor-move select-none ${isDragging ? 'opacity-50' : 'opacity-100'}`}
      style={{ 
        left: item.position.x, 
        top: item.position.y,
        zIndex: isSelected ? 20 : 10
      }}
      onMouseDown={handleMouseDown}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
    >
      {/* Input connection port */}
      {item.type !== 'TRIGGER' && (
        <div
          className="absolute -left-2 top-1/2 transform -translate-y-1/2 w-4 h-4 bg-white border-2 border-gray-400 rounded-full cursor-pointer hover:border-blue-500 z-30"
          onClick={(e) => handleConnectionPortClick(e, false)}
        />
      )}

      {/* Output connection port */}
      <div
        className="absolute -right-2 top-1/2 transform -translate-y-1/2 w-4 h-4 bg-white border-2 border-gray-400 rounded-full cursor-pointer hover:border-blue-500 z-30"
        onClick={(e) => handleConnectionPortClick(e, true)}
      />

      <Card className={`w-48 ${nodeColorClasses} ${isSelected ? 'ring-2 ring-primary' : ''} shadow-lg`}>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2 drag-handle">
              <GripVertical className="h-4 w-4 text-muted-foreground cursor-grab" />
              <IconComponent className="h-4 w-4" />
              <Badge variant="secondary" className="text-xs">
                {item.name}
              </Badge>
            </div>
            <div className="flex items-center space-x-1">
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9"
                aria-label={`Configure ${item.name}`}
                aria-expanded={isEditing}
                onClick={(e) => {
                  e.stopPropagation();
                  setIsEditing(!isEditing);
                }}
              >
                <Settings className="h-3 w-3" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 text-destructive"
                aria-label={`Delete ${item.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(item.id);
                }}
              >
                <X className="h-3 w-3" />
              </Button>
            </div>
          </div>
        </CardHeader>
        
        {isEditing && (
          <CardContent className="pt-0">
            {renderNodeContent()}
          </CardContent>
        )}
      </Card>
      {item.type === 'ACTION' && (
        <ActionItemEditor item={item} open={isActionDialogOpen} onClose={() => setIsActionDialogOpen(false)} onDataChange={onDataChange} />
      )}
    </div>
  );
};
