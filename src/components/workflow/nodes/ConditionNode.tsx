import React, { useState, useEffect } from 'react';
import { Handle, Position, NodeProps } from 'reactflow';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { GitBranch, Settings, Trash2 } from 'lucide-react';
import { customFieldsService, type CustomField } from '@/services/CustomFieldsService';
import { VALIDATION_RULE_OPTIONS, validateConditionConfig } from '../nodeValidation';

type ConditionConfig = {
  condition?: string;
  conditionType?: string;
  field?: string;
  operator?: string;
  value?: string | number | string[];
  trueLabel?: string;
  falseLabel?: string;
  [key: string]: any;
};

interface ConditionNodeData {
  label: string;
  config: ConditionConfig;
  onEdit?: (nodeId: string, config: any) => void;
  onDelete?: (nodeId: string) => void;
}

const ConditionNode: React.FC<NodeProps<ConditionNodeData>> = ({ id, data, selected }) => {
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  
  // Normalize config - handle both DB and component formats
  const normalizeConfig = (rawConfig: any): ConditionConfig => {
    if (!rawConfig) {
      return { 
        condition: '', 
        conditionType: 'simple', 
        trueLabel: 'Yes', 
        falseLabel: 'No' 
      };
    }
    // keep every saved setting (list items, API settings, time/validation rules ...), only fill in the defaults
    return {
      ...rawConfig,
      condition: rawConfig.condition || '',
      conditionType: rawConfig.conditionType || 'simple',
      field: rawConfig.field,
      operator: rawConfig.operator,
      value: rawConfig.value,
      trueLabel: rawConfig.trueLabel || 'Yes',
      falseLabel: rawConfig.falseLabel || 'No',
    };
  };
  
  const [config, setConfig] = useState<ConditionConfig>(() => normalizeConfig(data.config));
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [loading, setLoading] = useState(false);

  // Update config when data changes
  useEffect(() => {
    setConfig(normalizeConfig(data.config));
  }, [data.config]);

  // Load custom fields when dialog opens
  useEffect(() => {
    if (isConfigOpen) {
      loadCustomFields();
    }
  }, [isConfigOpen]);

  const loadCustomFields = async () => {
    try {
      setLoading(true);
      const fields = await customFieldsService.getAllCustomFields();
      setCustomFields(fields);
    } catch (error) {
      console.error('Failed to load custom fields:', error);
      setCustomFields([]);
    } finally {
      setLoading(false);
    }
  };

  const conditionTypes = [
    { value: 'simple', label: 'Simple condition' },
    { value: 'advanced', label: 'Advanced expression' },
    { value: 'field_comparison', label: 'Field comparison' },
    { value: 'list_check', label: 'Check against a list' },
    { value: 'api_check', label: 'Ask an API' },
    { value: 'data_validation', label: 'Data validation' },
    { value: 'time_based', label: 'Time based' },
  ];

  const operators = [
    { value: 'equals', label: 'Equals' },
    { value: 'not_equals', label: 'Not Equals' },
    { value: 'greater_than', label: 'Greater Than' },
    { value: 'less_than', label: 'Less Than' },
    { value: 'contains', label: 'Contains' },
    { value: 'starts_with', label: 'Starts With' },
    { value: 'ends_with', label: 'Ends With' },
    { value: 'is_empty', label: 'Is Empty' },
    { value: 'is_not_empty', label: 'Is Not Empty' },
    { value: 'in_list', label: 'Is In List' },
    { value: 'not_in_list', label: 'Is Not In List' },
    { value: 'matches_regex', label: 'Matches Pattern (Regex)' },
  ];

  const ticketFields = [
    { value: 'priority', label: 'Priority', category: 'System' },
    { value: 'status', label: 'Status', category: 'System' },
    { value: 'assignee', label: 'Assignee', category: 'System' },
    { value: 'category', label: 'Category', category: 'System' },
    { value: 'title', label: 'Title', category: 'System' },
    { value: 'description', label: 'Description', category: 'System' },
    { value: 'created_at', label: 'Created Date', category: 'System' },
    { value: 'updated_at', label: 'Updated Date', category: 'System' },
    { value: 'due_date', label: 'Due Date', category: 'System' },
  ];

  // Combine system fields with custom fields
  const allFields = [
    ...ticketFields,
    ...customFields.map(field => ({
      value: `custom_field.${field.field_key}`,
      label: `${field.name} (Custom)`,
      category: 'Custom Fields',
      fieldType: field.field_type,
    }))
  ];

  const [showErrors, setShowErrors] = useState(false);
  const configError = validateConditionConfig(config);
  const savedError = validateConditionConfig(normalizeConfig(data.config));

  const handleSave = () => {
    if (configError) {
      setShowErrors(true);
      return;
    }
    if (data.onEdit) {
      data.onEdit(id, config);
    }
    setIsConfigOpen(false);
  };

  const handleDelete = () => {
    if (data.onDelete) {
      data.onDelete(id);
    }
  };

  return (
    <div className={`relative ${selected ? 'ring-2 ring-yellow-500' : ''}`}>
      <Card className="w-64 shadow-lg border-2 border-yellow-200 bg-yellow-50">
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <div className="p-1 rounded-full text-white bg-yellow-500">
                <GitBranch className="w-4 h-4" />
              </div>
              <div>
                <h4 className="font-semibold text-sm">Condition</h4>
                <p className="text-xs text-muted-foreground">
                  {conditionTypes.find(t => t.value === config.conditionType)?.label || 'If/Then Logic'}
                </p>
              </div>
            </div>
            <div className="flex space-x-1">
              <Dialog open={isConfigOpen} onOpenChange={(open) => { setIsConfigOpen(open); if (open) setShowErrors(false); }}>
                <DialogTrigger asChild>
                  <Button variant="ghost" size="sm">
                    <Settings className="w-3 h-3" />
                  </Button>
                </DialogTrigger>
                <DialogContent className="max-w-md">
                  <DialogHeader>
                    <DialogTitle>Configure Condition</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4">
                    <div>
                      <Label>Condition Type</Label>
                      <Select
                        value={config.conditionType || 'simple'}
                        onValueChange={(value) => setConfig({...config, conditionType: value})}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {conditionTypes.map((type) => (
                            <SelectItem key={type.value} value={type.value}>
                              {type.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {config.conditionType === 'field_comparison' && (
                      <>
                        <div>
                          <Label>Field</Label>
                          <Select
                            value={config.field || ''}
                            onValueChange={(value) => setConfig({...config, field: value})}
                          >
                            <SelectTrigger>
                              <SelectValue placeholder="Select field" />
                            </SelectTrigger>
                            <SelectContent>
                              <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">System Fields</div>
                              {ticketFields.map((field) => (
                                <SelectItem key={field.value} value={field.value}>
                                  {field.label}
                                </SelectItem>
                              ))}
                              {customFields.length > 0 && (
                                <>
                                  <div className="px-2 py-1 text-xs font-semibold text-muted-foreground border-t mt-1 pt-2">Custom Fields</div>
                                  {customFields.map((field) => (
                                    <SelectItem key={`custom_field.${field.field_key}`} value={`custom_field.${field.field_key}`}>
                                      <div>
                                        <div>{field.name}</div>
                                        <div className="text-xs text-muted-foreground">{field.field_type}</div>
                                      </div>
                                    </SelectItem>
                                  ))}
                                </>
                              )}
                              {loading && (
                                <div className="px-2 py-1 text-xs text-muted-foreground">Loading custom fields...</div>
                              )}
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <Label>Operator</Label>
                          <Select
                            value={config.operator || ''}
                            onValueChange={(value) => setConfig({...config, operator: value})}
                          >
                            <SelectTrigger>
                              <SelectValue placeholder="Select operator" />
                            </SelectTrigger>
                            <SelectContent>
                              {operators.map((op) => (
                                <SelectItem key={op.value} value={op.value}>
                                  {op.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <Label>Value</Label>
                          {(config.operator === 'is_empty' || config.operator === 'is_not_empty') ? (
                            <div className="p-2 bg-muted rounded text-sm text-muted-foreground">
                              No value required for this operator
                            </div>
                          ) : (
                            <Input
                              value={config.value || ''}
                              onChange={(e) => setConfig({...config, value: e.target.value})}
                              placeholder="Comparison value"
                            />
                          )}
                        </div>
                      </>
                    )}

                    {(config.conditionType === 'advanced' || config.conditionType === 'simple') && (
                      <div>
                        <Label>Condition Expression</Label>
                        <Textarea
                          value={config.condition}
                          onChange={(e) => setConfig({...config, condition: e.target.value})}
                          placeholder="ticket.priority === 'high' && ticket.status === 'open'"
                          rows={3}
                        />
                        <p className="text-xs text-muted-foreground mt-1">
                          Use JavaScript-like expressions. Available: ticket, user, context
                        </p>
                      </div>
                    )}

                    {config.conditionType === 'list_check' && (
                      <>
                        <div className="p-3 bg-blue-50 border border-blue-200 rounded-md">
                          <p className="text-sm text-blue-800">
                            <strong>Large List Check:</strong> Efficiently check if a field value exists in a large list (supports 10,000-50,000+ items).
                          </p>
                        </div>
                        <div>
                          <Label>Field to Check</Label>
                          <Select
                            value={config.field || ''}
                            onValueChange={(value) => setConfig({...config, field: value})}
                          >
                            <SelectTrigger>
                              <SelectValue placeholder="Select field to check" />
                            </SelectTrigger>
                            <SelectContent>
                              {ticketFields.map((field) => (
                                <SelectItem key={field.value} value={field.value}>
                                  {field.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <Label>Check Type</Label>
                          <Select
                            value={config.operator || 'in_list'}
                            onValueChange={(value) => setConfig({...config, operator: value})}
                          >
                            <SelectTrigger>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="in_list">Is In List (Match Found)</SelectItem>
                              <SelectItem value="not_in_list">Not In List (No Match)</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <Label>List Items (one per line or comma-separated)</Label>
                          <Textarea
                            value={Array.isArray(config.listItems) ? config.listItems.join('\n') : (config.listItems || '')}
                            onChange={(e) => {
                              // Parse both newline and comma-separated values
                              const text = e.target.value;
                              const items = text.includes('\n') 
                                ? text.split('\n').map(s => s.trim()).filter(Boolean)
                                : text.split(',').map(s => s.trim()).filter(Boolean);
                              setConfig({...config, listItems: items, value: items});
                            }}
                            placeholder="Enter values (one per line or comma-separated)&#10;e.g., VIP001, VIP002, VIP003&#10;Or paste a large list here..."
                            rows={6}
                            className="font-mono text-sm"
                          />
                          <p className="text-xs text-muted-foreground mt-1">
                            {Array.isArray(config.listItems) ? `${config.listItems.length.toLocaleString()} items loaded` : '0 items'} • 
                            Supports up to 50,000 items • Uses optimized Set-based lookup (O(1) performance)
                          </p>
                        </div>
                        <div>
                          <Label>Or Load from URL/API</Label>
                          <Input
                            value={config.listSourceUrl || ''}
                            onChange={(e) => setConfig({...config, listSourceUrl: e.target.value})}
                            placeholder="https://api.example.com/vip-customers (returns JSON array)"
                          />
                          <p className="text-xs text-muted-foreground mt-1">
                            API should return a JSON array of strings. List will be cached for 5 minutes.
                          </p>
                        </div>
                      </>
                    )}

                    {config.conditionType === 'api_check' && (
                      <>
                        <div className="p-3 bg-purple-50 border border-purple-200 rounded-md">
                          <p className="text-sm text-purple-800">
                            <strong>API-Based Condition:</strong> Call an external API to determine true/false. 
                            The API should return <code className="bg-purple-100 px-1 rounded">{"{ result: true }"}</code> or <code className="bg-purple-100 px-1 rounded">{"{ result: false }"}</code>.
                          </p>
                        </div>
                        <div>
                          <Label>API Endpoint URL</Label>
                          <Input
                            value={config.apiUrl || ''}
                            onChange={(e) => setConfig({...config, apiUrl: e.target.value})}
                            placeholder="https://api.example.com/check-condition"
                          />
                          <p className="text-xs text-muted-foreground mt-1">
                            Use {"{{ticket.id}}"}, {"{{ticket.priority}}"} etc. for dynamic values
                          </p>
                        </div>
                        <div>
                          <Label>HTTP Method</Label>
                          <Select
                            value={config.apiMethod || 'POST'}
                            onValueChange={(value) => setConfig({...config, apiMethod: value})}
                          >
                            <SelectTrigger>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="GET">GET</SelectItem>
                              <SelectItem value="POST">POST</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <Label>Request Headers (Optional)</Label>
                          <Input
                            value={config.apiHeaders || ''}
                            onChange={(e) => setConfig({...config, apiHeaders: e.target.value})}
                            placeholder='Authorization: Bearer {{api_token}}'
                          />
                        </div>
                        <div>
                          <Label>Request Body (for POST)</Label>
                          <Textarea
                            value={config.apiBody || ''}
                            onChange={(e) => setConfig({...config, apiBody: e.target.value})}
                            placeholder={'{\n  "ticketId": "{{ticket.id}}",\n  "priority": "{{ticket.priority}}"\n}'}
                            rows={4}
                            className="font-mono text-sm"
                          />
                        </div>
                        <div>
                          <Label>Response Field for Result</Label>
                          <Input
                            value={config.apiResponseField || 'result'}
                            onChange={(e) => setConfig({...config, apiResponseField: e.target.value})}
                            placeholder="result (default) or data.isValid"
                          />
                          <p className="text-xs text-muted-foreground mt-1">
                            Path to the boolean field in API response. Truthy value = condition met.
                          </p>
                        </div>
                        <div>
                          <Label>Timeout (ms)</Label>
                          <Input
                            type="number"
                            value={config.apiTimeout || 5000}
                            onChange={(e) => setConfig({...config, apiTimeout: parseInt(e.target.value)})}
                            placeholder="5000"
                          />
                          <p className="text-xs text-muted-foreground mt-1">
                            Maximum time to wait for API response. Default: 5000ms
                          </p>
                        </div>
                      </>
                    )}

                    {config.conditionType === 'time_based' && (
                      <>
                        <div className="p-3 bg-blue-50 border border-blue-200 rounded-md dark:bg-blue-950/30 dark:border-blue-900">
                          <p className="text-sm">
                            Checks the clock. Turn on <strong>wait until true</strong> and the workflow pauses at this step (it survives restarts) and continues on the true path once the condition holds.
                          </p>
                        </div>
                        <div className="space-y-1.5">
                          <Label>What to check</Label>
                          <Select value={config.timeMode || 'business_hours'} onValueChange={(value) => setConfig({ ...config, timeMode: value, operator: value === 'business_hours' ? 'within' : value === 'ticket_age' ? 'greater_than' : 'past' })}>
                            <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="business_hours">Business hours</SelectItem>
                              <SelectItem value="ticket_age">Ticket age</SelectItem>
                              <SelectItem value="date_compare">A ticket date</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        {(config.timeMode || 'business_hours') === 'business_hours' && (
                          <>
                            <div className="space-y-1.5">
                              <Label>The current time is</Label>
                              <Select value={config.operator || 'within'} onValueChange={(value) => setConfig({ ...config, operator: value })}>
                                <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="within">Within business hours</SelectItem>
                                  <SelectItem value="outside">Outside business hours</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                              <div className="space-y-1.5">
                                <Label htmlFor={`${id}-bh-start`}>Opens</Label>
                                <Input id={`${id}-bh-start`} className="h-11" type="time" value={config.businessHoursStart || '09:00'} onChange={(e) => setConfig({ ...config, businessHoursStart: e.target.value })} />
                              </div>
                              <div className="space-y-1.5">
                                <Label htmlFor={`${id}-bh-end`}>Closes</Label>
                                <Input id={`${id}-bh-end`} className="h-11" type="time" value={config.businessHoursEnd || '17:00'} onChange={(e) => setConfig({ ...config, businessHoursEnd: e.target.value })} />
                              </div>
                            </div>
                            <div className="space-y-1.5">
                              <Label>Days</Label>
                              <div className="flex flex-wrap gap-2">
                                {[['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']].map(([value, label]) => {
                                  const days: string[] = Array.isArray(config.businessDays) ? config.businessDays : ['mon', 'tue', 'wed', 'thu', 'fri'];
                                  const on = days.includes(value);
                                  return (
                                    <Button
                                      key={value}
                                      type="button"
                                      size="sm"
                                      variant={on ? 'default' : 'outline'}
                                      className="h-11 min-w-[44px]"
                                      aria-pressed={on}
                                      onClick={() => setConfig({ ...config, businessDays: on ? days.filter((d) => d !== value) : [...days, value] })}
                                    >
                                      {label}
                                    </Button>
                                  );
                                })}
                              </div>
                            </div>
                            <div className="space-y-1.5">
                              <Label htmlFor={`${id}-tz`}>Time zone</Label>
                              <Input id={`${id}-tz`} className="h-11" value={config.timezone || ''} onChange={(e) => setConfig({ ...config, timezone: e.target.value })} placeholder="UTC, Europe/Berlin, America/New_York" />
                            </div>
                          </>
                        )}

                        {config.timeMode === 'ticket_age' && (
                          <div className="grid grid-cols-3 gap-3">
                            <div className="space-y-1.5">
                              <Label>The ticket is</Label>
                              <Select value={config.operator || 'greater_than'} onValueChange={(value) => setConfig({ ...config, operator: value })}>
                                <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="greater_than">Older than</SelectItem>
                                  <SelectItem value="less_than">Younger than</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-1.5">
                              <Label htmlFor={`${id}-age`}>Amount</Label>
                              <Input id={`${id}-age`} className="h-11" type="number" min={1} value={config.duration ?? ''} onChange={(e) => setConfig({ ...config, duration: e.target.value === '' ? '' : Number(e.target.value) })} />
                            </div>
                            <div className="space-y-1.5">
                              <Label>Unit</Label>
                              <Select value={config.unit || 'hours'} onValueChange={(value) => setConfig({ ...config, unit: value })}>
                                <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="minutes">Minutes</SelectItem>
                                  <SelectItem value="hours">Hours</SelectItem>
                                  <SelectItem value="days">Days</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                          </div>
                        )}

                        {config.timeMode === 'date_compare' && (
                          <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-1.5">
                              <Label>Ticket date</Label>
                              <Select value={config.field || 'due_date'} onValueChange={(value) => setConfig({ ...config, field: value })}>
                                <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="due_date">Due date</SelectItem>
                                  <SelectItem value="sla_due_at">SLA due time</SelectItem>
                                  <SelectItem value="created_at">Created</SelectItem>
                                  <SelectItem value="updated_at">Last updated</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-1.5">
                              <Label>Is</Label>
                              <Select value={config.operator || 'past'} onValueChange={(value) => setConfig({ ...config, operator: value })}>
                                <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="past">In the past</SelectItem>
                                  <SelectItem value="future">In the future</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                          </div>
                        )}

                        {((config.timeMode || 'business_hours') === 'business_hours' || (config.timeMode === 'ticket_age' && (config.operator || 'greater_than') === 'greater_than') || (config.timeMode === 'date_compare' && (config.operator || 'past') === 'past')) && (
                          <div className="flex min-h-[44px] items-center gap-3">
                            <Checkbox id={`${id}-wait`} checked={config.waitUntilMet === true} onCheckedChange={(c) => setConfig({ ...config, waitUntilMet: c === true })} />
                            <Label htmlFor={`${id}-wait`} className="cursor-pointer text-sm font-normal">Wait until this is true, then continue on the true path</Label>
                          </div>
                        )}
                      </>
                    )}

                    {config.conditionType === 'data_validation' && (
                      <>
                        <div className="p-3 bg-blue-50 border border-blue-200 rounded-md dark:bg-blue-950/30 dark:border-blue-900">
                          <p className="text-sm">Checks that ticket values are present and well formed. The true path is taken when the rules pass.</p>
                        </div>
                        <div className="space-y-1.5">
                          <Label>Rules must</Label>
                          <Select value={config.validationMode || 'all'} onValueChange={(value) => setConfig({ ...config, validationMode: value })}>
                            <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="all">All pass</SelectItem>
                              <SelectItem value="any">At least one pass</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        {(Array.isArray(config.validationRules) ? config.validationRules : []).map((rule: any, index: number) => {
                          const needsValue = ['regex', 'min_length', 'max_length', 'min', 'max', 'one_of'].includes(rule.rule);
                          const setRule = (patch: any) => setConfig({ ...config, validationRules: config.validationRules.map((r: any, i: number) => (i === index ? { ...r, ...patch } : r)) });
                          return (
                            <div key={index} className="space-y-2 rounded-md border p-3">
                              <div className="flex items-center justify-between">
                                <span className="text-sm font-medium">Rule {index + 1}</span>
                                <Button type="button" variant="ghost" size="icon" className="h-9 w-9" aria-label={`Remove rule ${index + 1}`} onClick={() => setConfig({ ...config, validationRules: config.validationRules.filter((_: any, i: number) => i !== index) })}>
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </div>
                              <Select value={rule.field || ''} onValueChange={(value) => setRule({ field: value })}>
                                <SelectTrigger className="h-11" aria-label={`Rule ${index + 1} field`}><SelectValue placeholder="Field" /></SelectTrigger>
                                <SelectContent>
                                  {allFields.map((f) => (<SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>))}
                                </SelectContent>
                              </Select>
                              <Select value={rule.rule || ''} onValueChange={(value) => setRule({ rule: value })}>
                                <SelectTrigger className="h-11" aria-label={`Rule ${index + 1} check`}><SelectValue placeholder="Check" /></SelectTrigger>
                                <SelectContent>
                                  {VALIDATION_RULE_OPTIONS.map((o) => (<SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>))}
                                </SelectContent>
                              </Select>
                              {needsValue && (
                                <Input className="h-11" aria-label={`Rule ${index + 1} value`} value={rule.value ?? ''} onChange={(e) => setRule({ value: e.target.value })} placeholder={rule.rule === 'regex' ? '^INC-\\d+$' : rule.rule === 'one_of' ? 'a, b, c' : 'Number'} />
                              )}
                            </div>
                          );
                        })}
                        <Button type="button" variant="outline" className="h-11" onClick={() => setConfig({ ...config, validationRules: [...(Array.isArray(config.validationRules) ? config.validationRules : []), { field: '', rule: 'required' }] })}>
                          Add rule
                        </Button>
                      </>
                    )}

                    {configError && showErrors && (
                      <p role="alert" className="text-sm text-destructive">{configError}</p>
                    )}

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <Label>True Path Label</Label>
                        <Input
                          value={config.trueLabel}
                          onChange={(e) => setConfig({...config, trueLabel: e.target.value})}
                          placeholder="Yes"
                        />
                      </div>
                      <div>
                        <Label>False Path Label</Label>
                        <Input
                          value={config.falseLabel}
                          onChange={(e) => setConfig({...config, falseLabel: e.target.value})}
                          placeholder="No"
                        />
                      </div>
                    </div>

                    <div className="flex justify-end space-x-2">
                      <Button variant="outline" className="h-11" onClick={() => setIsConfigOpen(false)}>
                        Cancel
                      </Button>
                      <Button className="h-11" onClick={handleSave}>
                        Save
                      </Button>
                    </div>
                  </div>
                </DialogContent>
              </Dialog>
              <Button 
                variant="ghost" 
                size="sm" 
                onClick={handleDelete}
                className="text-red-500 hover:text-red-700"
              >
                <Trash2 className="w-3 h-3" />
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1">
              <Badge variant="secondary" className="text-xs">
                {conditionTypes.find(t => t.value === config.conditionType)?.label || 'Condition'}
              </Badge>
              {savedError && <Badge variant="destructive" className="text-xs">Needs setup</Badge>}
            </div>
            {config.field && config.operator && (
              <div className="text-xs text-muted-foreground">
                {config.field} {config.operator} {config.value}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Input handle */}
      <Handle
        type="target"
        position={Position.Top}
        className="w-3 h-3 bg-yellow-500 border-2 border-white"
      />

      {/* Output handles for true/false paths */}
      <Handle
        type="source"
        position={Position.Bottom}
        id="true"
        style={{ left: '25%' }}
        className="w-3 h-3 bg-green-500 border-2 border-white"
      />
      <Handle
        type="source"
        position={Position.Bottom}
        id="false"
        style={{ left: '75%' }}
        className="w-3 h-3 bg-red-500 border-2 border-white"
      />
      
      {/* Labels for true/false paths */}
      <div className="absolute -bottom-6 left-0 right-0 flex justify-between text-xs text-muted-foreground">
        <span style={{ marginLeft: '15%' }}>{config.trueLabel}</span>
        <span style={{ marginRight: '15%' }}>{config.falseLabel}</span>
      </div>
    </div>
  );
};

export default ConditionNode;