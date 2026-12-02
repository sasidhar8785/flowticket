import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { X, GripVertical, Settings, AlertTriangle, Flag, Bell, Zap, GitBranch, RotateCcw } from 'lucide-react';
import { WorkflowItem } from './WorkflowCanvas';
import { ACTION_CATALOG, defaultActionConfig, getActionDefinition, validateActionConfig } from './actionCatalog';
import { ActionConfigFields } from './ActionConfigFields';

// actions this node edits with its own inline forms; every other catalog action uses the generic catalog form
const INLINE_ACTIONS = ['update_field', 'assign_user', 'assign_team', 'send_notification', 'create_subtask', 'escalate', 'close_ticket', 'add_comment', 'set_sla', 'webhook', 'approval_request', 'schedule_task'];

// Comprehensive field definitions for enterprise workflows
const TICKET_FIELDS = [
  // Core Ticket Fields - Category Headers
  { value: 'header_core', label: '--- CORE FIELDS ---', type: 'header', category: 'Core', disabled: true },
  { value: 'ticket.id', label: 'Ticket ID', type: 'number', category: 'Core' },
  { value: 'ticket.title', label: 'Ticket Title', type: 'text', category: 'Core' },
  { value: 'ticket.description', label: 'Description', type: 'text', category: 'Core' },
  { value: 'ticket.status', label: 'Status', type: 'select', category: 'Core',
    options: ['open', 'in_progress', 'pending', 'resolved', 'closed', 'cancelled'] },
  { value: 'ticket.priority', label: 'Priority', type: 'select', category: 'Core',
    options: ['low', 'medium', 'high', 'critical', 'urgent'] },
  { value: 'ticket.category', label: 'Category', type: 'select', category: 'Core',
    options: ['bug', 'feature', 'improvement', 'support', 'maintenance', 'security'] },
  
  // Assignment Fields
  { value: 'header_assignment', label: '--- ASSIGNMENT ---', type: 'header', category: 'Assignment', disabled: true },
  { value: 'ticket.assignee', label: 'Assignee', type: 'user', category: 'Assignment' },
  { value: 'ticket.reporter', label: 'Reporter', type: 'user', category: 'Assignment' },
  { value: 'ticket.team', label: 'Assigned Team', type: 'team', category: 'Assignment' },
  { value: 'ticket.watchers', label: 'Watchers', type: 'multiuser', category: 'Assignment' },
  
  // Temporal Fields
  { value: 'header_temporal', label: '--- DATES & TIME ---', type: 'header', category: 'Temporal', disabled: true },
  { value: 'ticket.created_at', label: 'Created Date', type: 'datetime', category: 'Temporal' },
  { value: 'ticket.updated_at', label: 'Updated Date', type: 'datetime', category: 'Temporal' },
  { value: 'ticket.due_date', label: 'Due Date', type: 'date', category: 'Temporal' },
  { value: 'ticket.resolved_at', label: 'Resolved Date', type: 'datetime', category: 'Temporal' },
  { value: 'ticket.first_response_at', label: 'First Response', type: 'datetime', category: 'Temporal' },
  
  // Business Context
  { value: 'header_business', label: '--- BUSINESS CONTEXT ---', type: 'header', category: 'Business', disabled: true },
  { value: 'ticket.customer_tier', label: 'Customer Tier', type: 'select', category: 'Business',
    options: ['enterprise', 'premium', 'standard', 'basic', 'trial'] },
  { value: 'ticket.business_impact', label: 'Business Impact', type: 'select', category: 'Business',
    options: ['critical', 'high', 'medium', 'low', 'minimal'] },
  { value: 'ticket.severity', label: 'Severity', type: 'select', category: 'Business',
    options: ['s1', 's2', 's3', 's4', 's5'] },
  
  // SLA & Performance
  { value: 'header_sla', label: '--- SLA & PERFORMANCE ---', type: 'header', category: 'SLA', disabled: true },
  { value: 'ticket.sla_tier', label: 'SLA Tier', type: 'select', category: 'SLA',
    options: ['platinum', 'gold', 'silver', 'bronze', 'standard'] },
  { value: 'ticket.escalation_level', label: 'Escalation Level', type: 'number', category: 'SLA' },
  { value: 'ticket.time_to_first_response', label: 'Time to First Response', type: 'duration', category: 'SLA' },
  { value: 'ticket.time_to_resolution', label: 'Time to Resolution', type: 'duration', category: 'SLA' },
  
  // Technical Context
  { value: 'header_technical', label: '--- TECHNICAL CONTEXT ---', type: 'header', category: 'Technical', disabled: true },
  { value: 'ticket.environment', label: 'Environment', type: 'select', category: 'Technical',
    options: ['production', 'staging', 'development', 'testing'] },
  { value: 'ticket.component', label: 'Component', type: 'select', category: 'Technical',
    options: ['frontend', 'backend', 'database', 'infrastructure', 'security', 'api'] },
  { value: 'ticket.source', label: 'Source', type: 'select', category: 'Technical',
    options: ['email', 'web', 'api', 'phone', 'chat', 'social'] },
  { value: 'ticket.channel', label: 'Channel', type: 'select', category: 'Technical',
    options: ['support', 'sales', 'technical', 'billing', 'general'] },
  
  // Custom Enterprise Fields
  { value: 'header_custom', label: '--- CUSTOM FIELDS ---', type: 'header', category: 'Custom', disabled: true },
  { value: 'custom.product_area', label: 'Product Area', type: 'select', category: 'Custom',
    options: ['core_platform', 'analytics', 'integrations', 'mobile', 'reporting'] },
  { value: 'custom.compliance_required', label: 'Compliance Required', type: 'boolean', category: 'Custom' },
  { value: 'custom.security_review', label: 'Security Review', type: 'boolean', category: 'Custom' },
  { value: 'custom.customer_facing', label: 'Customer Facing', type: 'boolean', category: 'Custom' },
  { value: 'custom.estimated_effort', label: 'Estimated Effort (hours)', type: 'number', category: 'Custom' },
  { value: 'custom.actual_effort', label: 'Actual Effort (hours)', type: 'number', category: 'Custom' },
  { value: 'custom.story_points', label: 'Story Points', type: 'number', category: 'Custom' },
  { value: 'custom.epic_link', label: 'Epic Link', type: 'text', category: 'Custom' },
  { value: 'custom.external_reference', label: 'External Reference', type: 'text', category: 'Custom' },
  
  // Metadata
  { value: 'header_metadata', label: '--- METADATA ---', type: 'header', category: 'Metadata', disabled: true },
  { value: 'ticket.tags', label: 'Tags', type: 'multiselect', category: 'Metadata' },
  { value: 'ticket.labels', label: 'Labels', type: 'multiselect', category: 'Metadata' }
];

const OPERATORS = [
  // Text Operators
  { value: 'equals', label: 'Equals', types: ['text', 'select', 'user', 'team'] },
  { value: 'not_equals', label: 'Not Equals', types: ['text', 'select', 'user', 'team'] },
  { value: 'contains', label: 'Contains', types: ['text', 'multiselect'] },
  { value: 'not_contains', label: 'Does Not Contain', types: ['text', 'multiselect'] },
  { value: 'starts_with', label: 'Starts With', types: ['text'] },
  { value: 'ends_with', label: 'Ends With', types: ['text'] },
  { value: 'is_empty', label: 'Is Empty', types: ['text', 'select', 'multiselect'] },
  { value: 'is_not_empty', label: 'Is Not Empty', types: ['text', 'select', 'multiselect'] },
  { value: 'regex', label: 'Matches Regex', types: ['text'] },
  
  // Numeric Operators
  { value: 'greater_than', label: 'Greater Than', types: ['number', 'datetime', 'date', 'duration'] },
  { value: 'less_than', label: 'Less Than', types: ['number', 'datetime', 'date', 'duration'] },
  { value: 'greater_than_or_equal', label: 'Greater Than or Equal', types: ['number', 'datetime', 'date', 'duration'] },
  { value: 'less_than_or_equal', label: 'Less Than or Equal', types: ['number', 'datetime', 'date', 'duration'] },
  { value: 'between', label: 'Between', types: ['number', 'datetime', 'date', 'duration'] },
  
  // List Operators
  { value: 'in', label: 'In List', types: ['text', 'select', 'number'] },
  { value: 'not_in', label: 'Not In List', types: ['text', 'select', 'number'] },
  { value: 'any_of', label: 'Any Of', types: ['multiselect', 'multiuser'] },
  { value: 'none_of', label: 'None Of', types: ['multiselect', 'multiuser'] },
  
  // Boolean Operators
  { value: 'is_true', label: 'Is True', types: ['boolean'] },
  { value: 'is_false', label: 'Is False', types: ['boolean'] },
  
  // Date/Time Operators
  { value: 'is_today', label: 'Is Today', types: ['date', 'datetime'] },
  { value: 'is_yesterday', label: 'Is Yesterday', types: ['date', 'datetime'] },
  { value: 'is_this_week', label: 'Is This Week', types: ['date', 'datetime'] },
  { value: 'is_this_month', label: 'Is This Month', types: ['date', 'datetime'] },
  { value: 'is_overdue', label: 'Is Overdue', types: ['date', 'datetime'] },
  { value: 'days_ago', label: 'Days Ago', types: ['date', 'datetime'] },
  { value: 'hours_ago', label: 'Hours Ago', types: ['datetime'] }
];

const getAvailableOperators = (fieldType: string) => {
  return OPERATORS.filter(op => op.types.includes(fieldType));
};

const getFieldByValue = (value: string) => {
  return TICKET_FIELDS.find(field => field.value === value);
};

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

interface WorkflowNodeProps {
  item: WorkflowItem;
  isSelected: boolean;
  isConnecting: boolean;
  canvasState?: {
    zoom: number;
    pan: { x: number; y: number };
    isDragging: boolean;
    dragStart: { x: number; y: number };
  };
  onSelect: () => void;
  onPositionChange: (id: string, position: { x: number; y: number }) => void;
  onDataChange: (id: string, data: any) => void;
  onDelete: (id: string) => void;
  onStartConnection: (fromNodeId: string) => void;
}

const WorkflowNode: React.FC<WorkflowNodeProps> = ({
  item,
  isSelected,
  isConnecting,
  canvasState,
  onSelect,
  onPositionChange,
  onDataChange,
  onDelete,
  onStartConnection
}) => {
  const [isEditing, setIsEditing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const nodeRef = useRef<HTMLDivElement>(null);

  const renderNodeContent = () => {
    switch (item.type) {
      case 'CONDITION':
        return (
          <div className="space-y-3">
            <div className="text-sm font-medium">Condition Rule</div>
            {isEditing ? (
              <div className="space-y-3">
                {/* Field Selection */}
                <div>
                  <label className="text-xs text-gray-500 font-medium">Field</label>
                  <Select 
                    value={(item.data?.field) || undefined} 
                    onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), field: value })}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Select field to evaluate" />
                    </SelectTrigger>
                    <SelectContent className="max-h-80">
                      {TICKET_FIELDS.filter(field => field.type !== 'header' && field.value && field.value.trim() !== '').map(field => (
                        <SelectItem 
                          key={field.value} 
                          value={field.value}
                          className="cursor-pointer"
                        >
                          {field.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Operator Selection */}
                {item.data?.field && (
                  <div>
                    <label className="text-xs text-gray-500 font-medium">Operator</label>
                    <Select 
                      value={(item.data?.operator) || undefined} 
                      onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), operator: value })}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Select comparison operator" />
                      </SelectTrigger>
                      <SelectContent>
                        {getAvailableOperators(getFieldByValue(item.data.field)?.type || 'text').map(op => (
                          <SelectItem key={op.value} value={op.value}>
                            {op.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {/* Value Input */}
                {item.data?.field && item.data?.operator && (
                  <div>
                    <label className="text-xs text-gray-500 font-medium">Value</label>
                    {(() => {
                      const field = getFieldByValue(item.data.field);
                      if (field?.options) {
                        return (
                          <Select 
                            value={(item.data?.value) || undefined} 
                            onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), value })}
                          >
                            <SelectTrigger className="w-full">
                              <SelectValue placeholder={`Select ${field.label.toLowerCase()}`} />
                            </SelectTrigger>
                            <SelectContent>
                              {(field.options || []).filter(option => option && option.trim() !== '').map(option => (
                                <SelectItem key={option} value={option}>
                                  {option.charAt(0).toUpperCase() + option.slice(1)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        );
                      } else if (field?.type === 'boolean') {
                        return (
                          <Select 
                            value={(item.data?.value) || undefined} 
                            onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), value })}
                          >
                            <SelectTrigger className="w-full">
                              <SelectValue placeholder="Select true/false" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="true">True</SelectItem>
                              <SelectItem value="false">False</SelectItem>
                            </SelectContent>
                          </Select>
                        );
                      } else if (field?.type === 'number') {
                        return (
                          <Input
                            type="number"
                            placeholder="Enter numeric value"
                            value={(item.data?.value) || ''}
                            onChange={(e) => onDataChange(item.id, { ...(item.data || {}), value: e.target.value })}
                            className="w-full"
                          />
                        );
                      } else if (field?.type === 'date') {
                        return (
                          <Input
                            type="date"
                            value={(item.data?.value) || ''}
                            onChange={(e) => onDataChange(item.id, { ...(item.data || {}), value: e.target.value })}
                            className="w-full"
                          />
                        );
                      } else {
                        return (
                          <Input
                            placeholder="Enter value or pattern"
                            value={(item.data?.value) || ''}
                            onChange={(e) => onDataChange(item.id, { ...(item.data || {}), value: e.target.value })}
                            className="w-full"
                          />
                        );
                      }
                    })()}
                  </div>
                )}

                {/* Advanced Configuration */}
                {item.data?.field && (
                  <div className="border-t pt-2 space-y-2">
                    <div>
                      <label className="text-xs text-gray-500 font-medium">Description (Optional)</label>
                      <Textarea
                        placeholder="Describe this condition..."
                        value={(item.data?.description) || ''}
                        onChange={(e) => onDataChange(item.id, { ...(item.data || {}), description: e.target.value })}
                        className="w-full text-xs"
                        rows={2}
                      />
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-xs text-gray-600 space-y-1">
                {item.data?.field && item.data?.operator && item.data?.value ? (
                  <>
                    <div><strong>Field:</strong> {getFieldByValue(item.data.field)?.label}</div>
                    <div><strong>Condition:</strong> {OPERATORS.find(op => op.value === item.data.operator)?.label} "{item.data.value}"</div>
                    {item.data.description && (
                      <div className="text-gray-500 italic">{item.data.description}</div>
                    )}
                  </>
                ) : (
                  <div className="text-orange-600 font-medium">⚠️ Configuration required</div>
                )}
              </div>
            )}
          </div>
        );

      case 'ACTION':
        return (
          <div className="space-y-3">
            <div className="text-sm font-medium">Action</div>
            {isEditing ? (
              <div className="space-y-3">
                {/* Action Type */}
                <div>
                  <label className="text-xs text-gray-500 font-medium">Action Type</label>
                  <Select 
                    value={(item.data?.actionType) || undefined} 
                    onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), actionType: value })}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Select action to perform" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="update_field">Update Field</SelectItem>
                      <SelectItem value="assign_user">Assign to User</SelectItem>
                      <SelectItem value="assign_team">Assign to Team</SelectItem>
                      <SelectItem value="send_notification">Send Notification</SelectItem>
                      <SelectItem value="create_subtask">Create Subtask</SelectItem>
                      <SelectItem value="escalate">Escalate Ticket</SelectItem>
                      <SelectItem value="close_ticket">Close Ticket</SelectItem>
                      <SelectItem value="add_comment">Add Comment</SelectItem>
                      <SelectItem value="set_sla">Set SLA</SelectItem>
                      <SelectItem value="webhook">Call Webhook</SelectItem>
                      <SelectItem value="approval_request">Request Approval</SelectItem>
                      <SelectItem value="schedule_task">Schedule Task</SelectItem>
                      {ACTION_CATALOG.filter((a) => !INLINE_ACTIONS.includes(a.value)).map((a) => (
                        <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {/* Dynamic Configuration Based on Action Type */}
                {item.data?.actionType === 'update_field' && (
                  <>
                    <div>
                      <label className="text-xs text-gray-500 font-medium">Field to Update</label>
                      <Select 
                        value={(item.data?.targetField) || undefined} 
                        onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), targetField: value })}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="Select field to update" />
                        </SelectTrigger>
                        <SelectContent className="max-h-60">
                          {TICKET_FIELDS.filter(f => f.type !== 'header' && f.value && f.value.trim() !== '').map(field => (
                            <SelectItem key={field.value} value={field.value}>
                              {field.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <label className="text-xs text-gray-500 font-medium">New Value</label>
                      <Input
                        placeholder="Enter new field value"
                        value={(item.data?.newValue) || ''}
                        onChange={(e) => onDataChange(item.id, { ...(item.data || {}), newValue: e.target.value })}
                        className="w-full"
                      />
                    </div>
                  </>
                )}

                {(item.data?.actionType === 'assign_user' || item.data?.actionType === 'assign_team') && (
                  <div>
                    <label className="text-xs text-gray-500 font-medium">
                      {item.data.actionType === 'assign_user' ? 'Assign to User' : 'Assign to Team'}
                    </label>
                    <Select 
                      value={(item.data?.assignee) || undefined} 
                      onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), assignee: value })}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder={`Select ${item.data.actionType === 'assign_user' ? 'user' : 'team'}`} />
                      </SelectTrigger>
                      <SelectContent>
                        {item.data.actionType === 'assign_user' ? (
                          <>
                            <SelectItem value="current_user">Current User</SelectItem>
                            <SelectItem value="reporter">Ticket Reporter</SelectItem>
                            <SelectItem value="manager">Manager</SelectItem>
                            <SelectItem value="team_lead">Team Lead</SelectItem>
                            <SelectItem value="admin">System Admin</SelectItem>
                          </>
                        ) : (
                          <>
                            <SelectItem value="support">Support Team</SelectItem>
                            <SelectItem value="engineering">Engineering Team</SelectItem>
                            <SelectItem value="product">Product Team</SelectItem>
                            <SelectItem value="security">Security Team</SelectItem>
                            <SelectItem value="escalation">Escalation Team</SelectItem>
                          </>
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {item.data?.actionType === 'send_notification' && (
                  <>
                    <div>
                      <label className="text-xs text-gray-500 font-medium">Notification Type</label>
                      <Select 
                        value={(item.data?.notificationType) || undefined} 
                        onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), notificationType: value })}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="Select notification method" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="email">Email</SelectItem>
                          <SelectItem value="slack">Slack</SelectItem>
                          <SelectItem value="teams">Microsoft Teams</SelectItem>
                          <SelectItem value="sms">SMS</SelectItem>
                          <SelectItem value="webhook">Webhook</SelectItem>
                          <SelectItem value="in_app">In-App Notification</SelectItem>
                          <SelectItem value="push">Push (in-app and live pop-up)</SelectItem>
                          <SelectItem value="all">All channels</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <label className="text-xs text-gray-500 font-medium">Recipients</label>
                      <Input
                        placeholder="email@domain.com or @channel"
                        value={(item.data?.recipients) || ''}
                        onChange={(e) => onDataChange(item.id, { ...(item.data || {}), recipients: e.target.value })}
                        className="w-full"
                      />
                    </div>
                    <div>
                      <label className="text-xs text-gray-500 font-medium">Message Template</label>
                      <Textarea
                        placeholder="Notification message template..."
                        value={(item.data?.message) || ''}
                        onChange={(e) => onDataChange(item.id, { ...(item.data || {}), message: e.target.value })}
                        rows={3}
                        className="w-full text-xs"
                      />
                    </div>
                  </>
                )}

                {item.data?.actionType === 'webhook' && (
                  <>
                    <div>
                      <label className="text-xs text-gray-500 font-medium">Webhook URL</label>
                      <Input
                        placeholder="https://api.example.com/webhook"
                        value={(item.data?.webhookUrl) || ''}
                        onChange={(e) => onDataChange(item.id, { ...(item.data || {}), webhookUrl: e.target.value })}
                        className="w-full"
                      />
                    </div>
                    <div>
                      <label className="text-xs text-gray-500 font-medium">HTTP Method</label>
                      <Select 
                        value={(item.data?.httpMethod) || 'POST'} 
                        onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), httpMethod: value })}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="POST">POST</SelectItem>
                          <SelectItem value="PUT">PUT</SelectItem>
                          <SelectItem value="PATCH">PATCH</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </>
                )}

                {item.data?.actionType && !INLINE_ACTIONS.includes(item.data.actionType) && getActionDefinition(item.data.actionType) && (() => {
                  const def = getActionDefinition(item.data.actionType)!;
                  const { actionType: _a, description: _d, ...values } = item.data as Record<string, any>;
                  return (
                    <ActionConfigFields
                      definition={def}
                      values={{ ...defaultActionConfig(def.value), ...values }}
                      errors={validateActionConfig(def.value, { ...defaultActionConfig(def.value), ...values })}
                      showErrors
                      idPrefix={`${item.id}-ent`}
                      onChange={(k, v) => onDataChange(item.id, { ...(item.data || {}), [k]: v })}
                    />
                  );
                })()}

                <div className="border-t pt-2">
                  <label className="text-xs text-gray-500 font-medium">Description (Optional)</label>
                  <Textarea
                    placeholder="Describe this action..."
                    value={(item.data?.description) || ''}
                    onChange={(e) => onDataChange(item.id, { ...(item.data || {}), description: e.target.value })}
                    className="w-full text-xs"
                    rows={2}
                  />
                </div>
              </div>
            ) : (
              <div className="text-xs text-gray-600 space-y-1">
                {item.data?.actionType ? (
                  <>
                    <div><strong>Action:</strong> {item.data.actionType.replace('_', ' ').replace(/\b\w/g, l => l.toUpperCase())}</div>
                    {item.data?.targetField && <div><strong>Target:</strong> {getFieldByValue(item.data.targetField)?.label}</div>}
                    {item.data?.newValue && <div><strong>Value:</strong> {item.data.newValue}</div>}
                    {item.data?.assignee && <div><strong>Assignee:</strong> {item.data.assignee}</div>}
                    {item.data?.recipients && <div><strong>Recipients:</strong> {item.data.recipients}</div>}
                    {item.data?.webhookUrl && <div><strong>Webhook:</strong> {item.data.webhookUrl}</div>}
                    {item.data.description && (
                      <div className="text-gray-500 italic">{item.data.description}</div>
                    )}
                  </>
                ) : (
                  <div className="text-orange-600 font-medium">⚠️ Configuration required</div>
                )}
              </div>
            )}
          </div>
        );

      case 'TRIGGER':
        return (
          <div className="space-y-3">
            <div className="text-sm font-medium">Workflow Trigger</div>
            {isEditing ? (
              <div className="space-y-3">
                {/* Trigger Type */}
                <div>
                  <label className="text-xs text-gray-500 font-medium">Trigger Type</label>
                  <Select 
                    value={(item.data?.triggerType) || undefined} 
                    onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), triggerType: value })}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Select trigger event" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ticket_created">Ticket Created</SelectItem>
                      <SelectItem value="ticket_updated">Ticket Updated</SelectItem>
                      <SelectItem value="status_changed">Status Changed</SelectItem>
                      <SelectItem value="priority_changed">Priority Changed</SelectItem>
                      <SelectItem value="assignee_changed">Assignee Changed</SelectItem>
                      <SelectItem value="comment_added">Comment Added</SelectItem>
                      <SelectItem value="escalation_due">Escalation Due</SelectItem>
                      <SelectItem value="sla_breach">SLA Breach</SelectItem>
                      <SelectItem value="customer_tier_changed">Customer Tier Changed</SelectItem>
                      <SelectItem value="scheduled">Scheduled Trigger</SelectItem>
                      <SelectItem value="manual">Manual Trigger</SelectItem>
                      <SelectItem value="webhook">Webhook Trigger</SelectItem>
                      <SelectItem value="api_call">API call trigger</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {/* Conditional fields based on trigger type */}
                {item.data?.triggerType === 'scheduled' && (
                  <div>
                    <label className="text-xs text-gray-500 font-medium">Schedule</label>
                    <Select 
                      value={(item.data?.schedule) || undefined} 
                      onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), schedule: value })}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Select schedule frequency" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="every_5_minutes">Every 5 Minutes</SelectItem>
                        <SelectItem value="every_15_minutes">Every 15 Minutes</SelectItem>
                        <SelectItem value="every_hour">Every Hour</SelectItem>
                        <SelectItem value="daily">Daily</SelectItem>
                        <SelectItem value="weekly">Weekly</SelectItem>
                        <SelectItem value="monthly">Monthly</SelectItem>
                        <SelectItem value="custom_cron">Custom Cron</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {item.data?.triggerType === 'webhook' && (
                  <>
                    <div>
                      <label className="text-xs text-gray-500 font-medium">Webhook Path</label>
                      <Input
                        placeholder="/webhook/ticket-updates"
                        value={(item.data?.webhookPath) || ''}
                        onChange={(e) => onDataChange(item.id, { ...(item.data || {}), webhookPath: e.target.value })}
                        className="w-full"
                      />
                    </div>
                    <div>
                      <label className="text-xs text-gray-500 font-medium">Authentication</label>
                      <Select 
                        value={(item.data?.auth) || 'none'} 
                        onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), auth: value })}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">No Authentication</SelectItem>
                          <SelectItem value="api_key">API Key</SelectItem>
                          <SelectItem value="bearer_token">Bearer Token</SelectItem>
                          <SelectItem value="basic_auth">Basic Auth</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </>
                )}

                {item.data?.schedule === 'custom_cron' && (
                  <div>
                    <label className="text-xs text-gray-500 font-medium">Cron Expression</label>
                    <Input
                      placeholder="0 */6 * * *"
                      value={(item.data?.cronExpression) || ''}
                      onChange={(e) => onDataChange(item.id, { ...(item.data || {}), cronExpression: e.target.value })}
                      className="w-full"
                    />
                    <p className="text-xs text-gray-400 mt-1">Example: 0 */6 * * * (every 6 hours)</p>
                  </div>
                )}

                {/* Filter Conditions */}
                <div>
                  <label className="text-xs text-gray-500 font-medium">Filter Conditions (Optional)</label>
                  <Select 
                    value={(item.data?.filterField) || undefined} 
                    onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), filterField: value })}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Filter by field (optional)" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No Filter</SelectItem>
                      <SelectItem value="priority">Priority</SelectItem>
                      <SelectItem value="category">Category</SelectItem>
                      <SelectItem value="customer_tier">Customer Tier</SelectItem>
                      <SelectItem value="environment">Environment</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="border-t pt-2">
                  <label className="text-xs text-gray-500 font-medium">Description (Optional)</label>
                  <Textarea
                    placeholder="Describe when this trigger activates..."
                    value={(item.data?.description) || ''}
                    onChange={(e) => onDataChange(item.id, { ...(item.data || {}), description: e.target.value })}
                    className="w-full text-xs"
                    rows={2}
                  />
                </div>
              </div>
            ) : (
              <div className="text-xs text-gray-600 space-y-1">
                {item.data?.triggerType ? (
                  <>
                    <div><strong>Trigger:</strong> {item.data.triggerType.replace('_', ' ').replace(/\b\w/g, l => l.toUpperCase())}</div>
                    {item.data?.schedule && <div><strong>Schedule:</strong> {item.data.schedule}</div>}
                    {item.data?.webhookPath && <div><strong>Webhook:</strong> {item.data.webhookPath}</div>}
                    {item.data?.cronExpression && <div><strong>Cron:</strong> {item.data.cronExpression}</div>}
                    {item.data?.filterField && <div><strong>Filter:</strong> {item.data.filterField}</div>}
                    {item.data.description && (
                      <div className="text-gray-500 italic">{item.data.description}</div>
                    )}
                  </>
                ) : (
                  <div className="text-orange-600 font-medium">⚠️ Configuration required</div>
                )}
              </div>
            )}
          </div>
        );

      case 'BRANCH':
        return (
          <div className="space-y-3">
            <div className="text-sm font-medium">Branch Logic</div>
            {isEditing ? (
              <div className="space-y-3">
                <div>
                  <label className="text-xs text-gray-500 font-medium">Branch Type</label>
                  <Select 
                    value={(item.data?.branchType) || undefined} 
                    onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), branchType: value })}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Select branch logic type" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="if_else">If/Else</SelectItem>
                      <SelectItem value="switch">Switch/Case</SelectItem>
                      <SelectItem value="parallel">Parallel Execution</SelectItem>
                      <SelectItem value="approval">Approval Gate</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            ) : (
              <div className="text-xs text-gray-600">
                {item.data?.branchType ? (
                  <div><strong>Type:</strong> {item.data.branchType}</div>
                ) : (
                  <div className="text-orange-600 font-medium">⚠️ Configuration required</div>
                )}
              </div>
            )}
          </div>
        );

      case 'LOOP':
        return (
          <div className="space-y-3">
            <div className="text-sm font-medium">Loop Control</div>
            {isEditing ? (
              <div className="space-y-3">
                <div>
                  <label className="text-xs text-gray-500 font-medium">Loop Type</label>
                  <Select 
                    value={(item.data?.loopType) || undefined} 
                    onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), loopType: value })}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Select loop type" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="while">While Condition</SelectItem>
                      <SelectItem value="for_each">For Each Item</SelectItem>
                      <SelectItem value="retry">Retry Logic</SelectItem>
                      <SelectItem value="timer">Timer Based</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            ) : (
              <div className="text-xs text-gray-600">
                {item.data?.loopType ? (
                  <div><strong>Type:</strong> {item.data.loopType}</div>
                ) : (
                  <div className="text-orange-600 font-medium">⚠️ Configuration required</div>
                )}
              </div>
            )}
          </div>
        );

      case 'NOTIFICATION':
        return (
          <div className="space-y-3">
            <div className="text-sm font-medium">Notification</div>
            {isEditing ? (
              <div className="space-y-3">
                <div>
                  <label className="text-xs text-gray-500 font-medium">Notification Type</label>
                  <Select 
                    value={(item.data?.notificationType) || undefined} 
                    onValueChange={(value) => onDataChange(item.id, { ...(item.data || {}), notificationType: value })}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Select notification method" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="email">Email</SelectItem>
                      <SelectItem value="slack">Slack</SelectItem>
                      <SelectItem value="teams">Microsoft Teams</SelectItem>
                      <SelectItem value="sms">SMS</SelectItem>
                      <SelectItem value="webhook">Webhook</SelectItem>
                      <SelectItem value="in_app">In-App Notification</SelectItem>
                          <SelectItem value="push">Push (in-app and live pop-up)</SelectItem>
                          <SelectItem value="all">All channels</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <label className="text-xs text-gray-500 font-medium">Recipients</label>
                  <Input
                    placeholder="email@domain.com or @channel"
                    value={(item.data?.recipients) || ''}
                    onChange={(e) => onDataChange(item.id, { ...(item.data || {}), recipients: e.target.value })}
                    className="w-full"
                  />
                </div>
              </div>
            ) : (
              <div className="text-xs text-gray-600">
                {item.data?.notificationType ? (
                  <>
                    <div><strong>Type:</strong> {item.data.notificationType}</div>
                    {item.data?.recipients && <div><strong>To:</strong> {item.data.recipients}</div>}
                  </>
                ) : (
                  <div className="text-orange-600 font-medium">⚠️ Configuration required</div>
                )}
              </div>
            )}
          </div>
        );

      default:
        return (
          <div className="space-y-2">
            <div className="text-sm font-medium">{item.type}</div>
            <div className="text-xs text-gray-600">{item.name}</div>
            {isEditing && (
              <div className="text-xs text-orange-600">Click the settings icon to configure this node</div>
            )}
          </div>
        );
    }
  };

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.target === e.currentTarget || (e.target as HTMLElement).closest('.drag-handle')) {
      e.preventDefault();
      e.stopPropagation();
      
      const rect = nodeRef.current?.getBoundingClientRect();
      if (!rect) return;
      
      const zoom = canvasState?.zoom || 1;
      const offsetX = (e.clientX - rect.left) / zoom;
      const offsetY = (e.clientY - rect.top) / zoom;
      
      setIsDragging(true);
      onSelect();
      
      const handleMouseMove = (moveEvent: MouseEvent) => {
        if (!canvasState) return;
        
        const canvasRect = document.querySelector('.workflow-canvas')?.getBoundingClientRect();
        if (!canvasRect) return;
        
        const x = (moveEvent.clientX - canvasRect.left - canvasState.pan.x) / zoom - offsetX;
        const y = (moveEvent.clientY - canvasRect.top - canvasState.pan.y) / zoom - offsetY;
        
        onPositionChange(item.id, { x: Math.max(0, x), y: Math.max(0, y) });
      };
      
      const handleMouseUp = () => {
        setIsDragging(false);
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
      };
      
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
    }
  }, [item.id, onPositionChange, onSelect, canvasState]);

  const IconComponent = nodeIcons[item.type] || Settings;
  const colorClass = nodeColors[item.type] || 'border-gray-500 bg-gray-50';

  return (
    <div
      ref={nodeRef}
      className={`absolute select-none ${isDragging ? 'cursor-grabbing z-50' : 'cursor-grab'}`}
      style={{ 
        left: item.position.x, 
        top: item.position.y,
        zIndex: isSelected ? 20 : (isDragging ? 50 : 10)
      }}
      onMouseDown={handleMouseDown}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
    >
      <Card className={`min-w-[280px] max-w-[320px] border-2 transition-all duration-200 ${colorClass} ${
        isSelected ? 'ring-2 ring-blue-400 shadow-lg' : 'hover:shadow-md'
      } ${isConnecting ? 'ring-2 ring-green-400' : ''}`}>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="drag-handle cursor-grab active:cursor-grabbing">
                <GripVertical className="w-4 h-4 text-gray-400" />
              </div>
              <IconComponent className="w-4 h-4" />
              <Badge variant="outline" className="text-xs">
                {item.type}
              </Badge>
            </div>
            <div className="flex gap-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsEditing(!isEditing);
                }}
                className="h-6 w-6 p-0"
              >
                <Settings className="w-3 h-3" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(item.id);
                }}
                className="h-6 w-6 p-0 text-red-600 hover:text-red-700"
              >
                <X className="w-3 h-3" />
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          {renderNodeContent()}
          {isEditing && (
            <div className="mt-3 pt-3 border-t flex justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsEditing(false)}
              >
                Done
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

export default WorkflowNode;
