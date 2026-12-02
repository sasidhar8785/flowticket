import React, { useState, useEffect } from 'react';
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useToast } from '@/hooks/use-toast';
import { customFieldsService, type CustomField } from '@/services/CustomFieldsService';
import { 
  Plus, X, Save, AlertTriangle, Mail, Flag, Clock, User, Settings
} from 'lucide-react';
import { getErrorMessage } from '@/lib/form-errors';

interface BasicWorkflowBuilderProps {
  initialWorkflow?: any;
  onSave: (workflowData: any) => void | Promise<void>;
  /** Called whenever the form changes, so the host can test-run the unsaved rule. */
  onDraftChange?: (draft: { name: string; triggerType: string; conditions: BasicCondition[]; actions: BasicAction[] }) => void;
  onCancel?: () => void;
}

interface BasicCondition {
  id: string;
  field: string;
  operator: string;
  value: string;
  customField?: string;
  ticketCategory?: string;
}

interface BasicAction {
  id: string;
  type: string;
  target: string;
  value: string;
}

// BASIC ticket fields only - no advanced features
const basicTicketFields = [
  { value: 'priority', label: 'Priority' },
  { value: 'status', label: 'Status' },
  { value: 'category', label: 'Category' },
  { value: 'assignee', label: 'Assignee' },
  { value: 'requester', label: 'Requester' },
  { value: 'tags', label: 'Tags' },
  { value: 'subject', label: 'Subject' },
  { value: 'custom_field', label: 'Custom field (from the category)' }
];

const operators = [
  { value: 'equals', label: 'Equals' },
  { value: 'not_equals', label: 'Does not equal' },
  { value: 'contains', label: 'Contains' },
  { value: 'greater_than', label: 'Is greater than' },
  { value: 'less_than', label: 'Is less than' }
];

const basicActions = [
  { value: 'assign_to', label: 'Assign to', target: 'user' },
  { value: 'set_priority', label: 'Set priority', target: 'priority' },
  { value: 'set_status', label: 'Set status', target: 'status' },
  { value: 'add_tag', label: 'Add tag', target: 'text' },
  { value: 'send_email', label: 'Send email', target: 'email' },
  { value: 'add_comment', label: 'Add comment', target: 'text' }
];

/**
 * TRULY BASIC WORKFLOW BUILDER
 * - Only basic ticket fields
 * - Simple condition/action configuration
 * - Category-based custom field support
 * - No advanced features or visual canvas
 */
const SimpleBasicWorkflowBuilder: React.FC<BasicWorkflowBuilderProps> = ({ 
  initialWorkflow, 
  onSave,
  onDraftChange,
  onCancel
}) => {
  const { toast } = useToast();
  
  const [workflowName, setWorkflowName] = useState(initialWorkflow?.name || '');
  const [workflowDescription, setWorkflowDescription] = useState(initialWorkflow?.description || '');
  const [isActive, setIsActive] = useState(initialWorkflow?.isActive ?? true);
  const [ticketCategory, setTicketCategory] = useState('Support');
  
  // Custom fields state
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [loadingCustomFields, setLoadingCustomFields] = useState(false);
  
  // Basic trigger configuration
  const [triggerType, setTriggerType] = useState<string>(initialWorkflow?.triggerType || 'ticket_created');
  
  // Basic conditions
  const [conditions, setConditions] = useState<BasicCondition[]>([]);
  
  // Basic actions  
  const [actions, setActions] = useState<BasicAction[]>([]);

  useEffect(() => {
    if (initialWorkflow) {
      setWorkflowName(initialWorkflow.name || '');
      setWorkflowDescription(initialWorkflow.description || '');
      setIsActive(initialWorkflow.isActive ?? true);
      setConditions(initialWorkflow.conditions || []);
      setActions(initialWorkflow.actions || []);
      if (initialWorkflow.triggerType) setTriggerType(initialWorkflow.triggerType);
    }
  }, [initialWorkflow]);

  useEffect(() => {
    onDraftChange?.({ name: workflowName, triggerType, conditions, actions });
  }, [workflowName, triggerType, conditions, actions]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load custom fields when category changes
  useEffect(() => {
    loadCustomFields();
  }, [ticketCategory]);

  const loadCustomFields = async () => {
    try {
      setLoadingCustomFields(true);
      const fields = await customFieldsService.getCustomFieldsByCategory(ticketCategory);
      setCustomFields(fields);
    } catch (error) {
      console.error('❌ Failed to load custom fields:', error);
      // Never substitute invented fields: conditions would reference fields that do not exist.
      setCustomFields([]);
      toast({
        title: "Couldn't load custom fields",
        description: `Custom field conditions are unavailable for the ${ticketCategory} category until they load.`,
        variant: 'destructive',
      });
    } finally {
      setLoadingCustomFields(false);
    }
  };

  const addCondition = () => {
    const newCondition: BasicCondition = {
      id: `condition-${Date.now()}`,
      field: '',
      operator: 'equals',
      value: '',
      ticketCategory
    };
    setConditions([...conditions, newCondition]);
  };

  const updateCondition = (id: string, field: string, value: any) => {
    setConditions(prev => prev.map(condition => 
      condition.id === id ? { ...condition, [field]: value } : condition
    ));
  };

  const removeCondition = (id: string) => {
    setConditions(conditions.filter(condition => condition.id !== id));
  };

  const addAction = () => {
    const newAction: BasicAction = {
      id: `action-${Date.now()}`,
      type: '',
      target: '',
      value: ''
    };
    setActions([...actions, newAction]);
  };

  const updateAction = (id: string, field: string | Record<string, any>, value?: any) => {
    const patch = typeof field === 'string' ? { [field]: value } : field;
    setActions(prev => prev.map(action => 
      action.id === id ? { ...action, ...patch } : action
    ));
  };

  const removeAction = (id: string) => {
    setActions(actions.filter(action => action.id !== id));
  };

  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);

  /** Per condition / action problems, shown under the row once the user tries to save. */
  const conditionErrors = (c: BasicCondition): string[] => {
    const out: string[] = [];
    if (!c.field) out.push('Choose a field');
    else if (c.field === 'custom_field' && !c.customField) out.push('Choose the custom field');
    if (!String(c.value ?? '').trim()) out.push('Enter a value to compare with');
    return out;
  };
  const actionErrors = (a: BasicAction): string[] => {
    const out: string[] = [];
    if (!a.type) out.push('Choose an action');
    else if (!String(a.value ?? '').trim()) out.push('Enter a value');
    return out;
  };
  const hasRowErrors = conditions.some((c) => conditionErrors(c).length) || actions.some((a) => actionErrors(a).length);

  const handleSave = async () => {
    setShowErrors(true);
    if (hasRowErrors) {
      toast({ title: 'Fix the highlighted fields first', description: 'Every condition and action needs its settings.', variant: 'destructive' });
      return;
    }
    if (!workflowName.trim()) {
      toast({
        title: "Validation Error",
        description: "Workflow name is required",
        variant: "destructive"
      });
      return;
    }

    if (conditions.length === 0) {
      toast({
        title: "Validation Error", 
        description: "At least one condition is required",
        variant: "destructive"
      });
      return;
    }

    if (actions.length === 0) {
      toast({
        title: "Validation Error",
        description: "At least one action is required", 
        variant: "destructive"
      });
      return;
    }

    const workflowData = {
      id: initialWorkflow?.id || `basic-${Date.now()}`,
      name: workflowName,
      description: workflowDescription,
      isActive,
      triggerType,
      conditions,
      actions,
      type: 'basic',
      builderType: 'basic',
      ticketCategory
    };

    setSaving(true);
    try {
      await onSave(workflowData);
    } catch (e) {
      toast({ title: 'Could not save the workflow', description: getErrorMessage(e, 'Try again.'), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const availableCustomFields = customFields;

  return (
    <div className="space-y-6">
      {/* Basic Workflow Information */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Settings className="h-5 w-5" />
            Workflow settings
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="workflow-name">Name</Label>
              <Input
                id="workflow-name"
                value={workflowName}
                onChange={(e) => setWorkflowName(e.target.value)}
                placeholder="Enter workflow name"
              />
            </div>
            <div>
              <Label htmlFor="ticket-category">Custom fields from category</Label>
              <Select value={ticketCategory} onValueChange={setTicketCategory}>
                <SelectTrigger>
                  <SelectValue placeholder="Select category" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Support">Support</SelectItem>
                  <SelectItem value="Technical">Technical</SelectItem>
                  <SelectItem value="Sales">Sales</SelectItem>
                  <SelectItem value="General">General</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          
          <div>
            <Label htmlFor="workflow-description">Description</Label>
            <Textarea
              id="workflow-description"
              value={workflowDescription}
              onChange={(e) => setWorkflowDescription(e.target.value)}
              placeholder="Describe what this workflow does"
              rows={3}
            />
          </div>

          <div className="flex items-center space-x-2">
            <Switch
              id="workflow-active"
              checked={isActive}
              onCheckedChange={setIsActive}
            />
            <Label htmlFor="workflow-active">Workflow is active</Label>
          </div>
        </CardContent>
      </Card>

      {/* Trigger Configuration */}
      <Card>
        <CardHeader>
          <CardTitle>When should this workflow run?</CardTitle>
        </CardHeader>
        <CardContent>
          <Select value={triggerType} onValueChange={setTriggerType}>
            <SelectTrigger aria-label="Trigger" className="h-11">
              <SelectValue placeholder="Select trigger" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ticket_created">When ticket is created</SelectItem>
              <SelectItem value="ticket_updated">When ticket is updated</SelectItem>
              <SelectItem value="ticket_resolved">When ticket is resolved</SelectItem>
              <SelectItem value="ticket_assigned">When ticket is assigned</SelectItem>
              <SelectItem value="status_changed">When the status changes</SelectItem>
              <SelectItem value="priority_changed">When the priority changes</SelectItem>
              <SelectItem value="ticket_closed">When ticket is closed</SelectItem>
              <SelectItem value="assignee_changed">When the assignee changes</SelectItem>
              <SelectItem value="comment_added">When a comment is added</SelectItem>
              <SelectItem value="customer_tier_changed">When the customer tier changes</SelectItem>
              <SelectItem value="sla_breach">When an SLA target is missed</SelectItem>
              <SelectItem value="escalation_due">When an escalation is due</SelectItem>
              <SelectItem value="manual">When run manually</SelectItem>
              <SelectItem value="webhook">When a webhook arrives</SelectItem>
              <SelectItem value="api_call">When called through the API</SelectItem>
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      {/* Conditions Configuration */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5" />
              Conditions (IF)
            </span>
            <Button variant="outline" size="sm" onClick={addCondition}>
              <Plus className="h-4 w-4 mr-2" />
              Add condition
            </Button>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {conditions.length === 0 ? (
            <p className="text-muted-foreground text-center py-4">
              No conditions added. Choose Add condition to start.
            </p>
          ) : (
            conditions.map((condition, index) => (
              <Card key={condition.id} className="p-4">
                <div className="flex items-center justify-between mb-3">
                  <Badge variant="outline">Condition {index + 1}</Badge>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeCondition(condition.id)}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
                
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <div>
                    <Label>Field</Label>
                    <Select 
                      value={condition.field} 
                      onValueChange={(value) => updateCondition(condition.id, 'field', value)}
                    >
                      <SelectTrigger aria-label="Field" className="h-11">
                        <SelectValue placeholder="Select field" />
                      </SelectTrigger>
                      <SelectContent>
                        {basicTicketFields.map(field => (
                          <SelectItem key={field.value} value={field.value}>
                            {field.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {condition.field === 'custom_field' && (
                    <div>
                      <Label>Custom field</Label>
                      <Select 
                        value={condition.customField || ''} 
                        onValueChange={(value) => updateCondition(condition.id, 'customField', value)}
                      >
                        <SelectTrigger aria-label="Custom field" className="h-11">
                          <SelectValue placeholder="Select custom field" />
                        </SelectTrigger>
                        <SelectContent>
                          {availableCustomFields.map(field => (
                            <SelectItem key={field.field_key} value={field.field_key}>
                              {field.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  <div>
                    <Label>Operator</Label>
                    <Select 
                      value={condition.operator} 
                      onValueChange={(value) => updateCondition(condition.id, 'operator', value)}
                    >
                      <SelectTrigger aria-label="Operator" className="h-11">
                        <SelectValue placeholder="Select operator" />
                      </SelectTrigger>
                      <SelectContent>
                        {operators.map(op => (
                          <SelectItem key={op.value} value={op.value}>
                            {op.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div>
                    <Label>Value</Label>
                    <Input
                      aria-label="Condition value" className="h-11"
                      value={condition.value}
                      onChange={(e) => updateCondition(condition.id, 'value', e.target.value)}
                      placeholder="Enter value"
                    />
                  </div>
                </div>
                {showErrors && conditionErrors(condition).map((m) => <p key={m} role="alert" className="mt-2 text-sm text-destructive">{m}</p>)}
              </Card>
            ))
          )}
        </CardContent>
      </Card>

      {/* Actions Configuration */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Flag className="h-5 w-5" />
              Actions (THEN)
            </span>
            <Button variant="outline" size="sm" onClick={addAction}>
              <Plus className="h-4 w-4 mr-2" />
              Add action
            </Button>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {actions.length === 0 ? (
            <p className="text-muted-foreground text-center py-4">
              No actions added. Choose Add action to start.
            </p>
          ) : (
            actions.map((action, index) => (
              <Card key={action.id} className="p-4">
                <div className="flex items-center justify-between mb-3">
                  <Badge variant="outline">Action {index + 1}</Badge>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeAction(action.id)}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
                
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <Label>Action</Label>
                    <Select 
                      value={action.type} 
                      onValueChange={(value) => {
                        const actionConfig = basicActions.find(a => a.value === value);
                        updateAction(action.id, { type: value, target: actionConfig?.target || '' });
                      }}
                    >
                      <SelectTrigger aria-label="Action type" className="h-11">
                        <SelectValue placeholder="Select action" />
                      </SelectTrigger>
                      <SelectContent>
                        {basicActions.map(actionType => (
                          <SelectItem key={actionType.value} value={actionType.value}>
                            {actionType.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div>
                    <Label>Value</Label>
                    <Input
                      aria-label="Action value" className="h-11"
                      value={action.value}
                      onChange={(e) => updateAction(action.id, 'value', e.target.value)}
                      placeholder="Enter action value"
                    />
                  </div>
                </div>
                {showErrors && actionErrors(action).map((m) => <p key={m} role="alert" className="mt-2 text-sm text-destructive">{m}</p>)}
              </Card>
            ))
          )}
        </CardContent>
      </Card>

      {/* Save Button */}
      <div className="flex justify-end space-x-3">
        <Button variant="outline" className="min-h-[44px]" onClick={() => (onCancel ? onCancel() : window.history.back())}>
          Cancel
        </Button>
        <Button className="min-h-[44px]" onClick={handleSave} disabled={saving}>
          <Save className="h-4 w-4 mr-2" />
          {saving ? 'Saving' : 'Save workflow'}
        </Button>
      </div>
    </div>
  );
};

export default SimpleBasicWorkflowBuilder;
