import React from 'react';
import { useDrag } from 'react-dnd';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  AlertTriangle, Flag, Bell, Zap, GitBranch, RotateCcw, Workflow, Brain, Sparkles, FileText, Star, BarChart3, Users, Archive,
  RefreshCw, Code2, Server, Webhook, ShieldCheck, Clock, TrendingUp, Mail, Plug
} from 'lucide-react';
import { defaultActionConfig } from './actionCatalog';

interface WorkflowComponent {
  id: string;
  name: string;
  /** Drop type the canvases accept (TRIGGER, CONDITION, ACTION, NOTIFICATION, BRANCH, LOOP) */
  type: string;
  icon: React.FC<any>;
  description: string;
  category: string;
  defaultData: Record<string, any>;
}

const action = (id: string, name: string, icon: React.FC<any>, description: string, category: string, actionType: string): WorkflowComponent => ({
  id, name, type: 'ACTION', icon, description, category, defaultData: { actionType, ...defaultActionConfig(actionType) }
});

/**
 * Everything the engine can do, as drag-and-drop items. The generic "Action" opens the full list of actions;
 * the shortcuts below it drop an action that is already set to the right type.
 */
export const workflowComponents: WorkflowComponent[] = [
  { id: 'trigger', name: 'Trigger', type: 'TRIGGER', icon: Zap, description: 'When the workflow starts: ticket events, comments, assignment, SLA breaches, a schedule, an incoming webhook, an API call or manually', category: 'Flow control', defaultData: { triggerType: 'ticket_created' } },
  { id: 'branch', name: 'Branch', type: 'BRANCH', icon: GitBranch, description: 'Split the workflow into paths that run side by side', category: 'Flow control', defaultData: { name: 'Branch', paths: 2 } },
  { id: 'loop', name: 'Loop', type: 'LOOP', icon: RotateCcw, description: 'Repeat steps while a condition holds', category: 'Flow control', defaultData: { condition: 'counter < 3', maxIterations: 10 } },
  action('wait', 'Wait', Clock, 'Pause for a while; waits over one minute survive restarts', 'Flow control', 'wait'),
  action('approval', 'Approval', ShieldCheck, 'Pause until someone approves or rejects', 'Flow control', 'approval_request'),

  { id: 'condition', name: 'Condition', type: 'CONDITION', icon: AlertTriangle, description: 'Check a ticket field and choose a path', category: 'Logic', defaultData: { field: 'priority', operator: 'equals', value: '' } },

  { id: 'action', name: 'Action', type: 'ACTION', icon: Flag, description: 'Any action: update the ticket, assign, escalate, call an API and more', category: 'Operations', defaultData: { actionType: 'update_ticket', ...defaultActionConfig('update_ticket') } },
  action('escalation', 'Escalation', TrendingUp, 'Raise priority, reassign and notify', 'Operations', 'escalate'),
  action('transform', 'Transform data', RefreshCw, 'Extract, format, calculate or map values into a variable', 'Operations', 'data_transform'),
  action('script', 'Custom script', Code2, 'Run a sandboxed script (a workspace admin must enable scripts)', 'Operations', 'custom_script'),
  action('api', 'API call', Webhook, 'Call an external REST API or webhook', 'Operations', 'api_call'),

  { id: 'notification', name: 'Notification', type: 'NOTIFICATION', icon: Bell, description: 'Send in-app, email, chat, webhook or SMS notifications', category: 'Communication', defaultData: { method: 'email', recipients: '', message: '' } },
  action('message', 'Message', Mail, 'Send a custom email', 'Communication', 'send_email'),
  action('create-channel', 'Create channel', Users, 'Open a Slack channel, Teams channel or conference bridge', 'Communication', 'create_channel'),
  action('archive-channel', 'Archive channel', Archive, 'Archive a channel and keep its history', 'Communication', 'archive_channel'),

  action('ai-classify', 'AI classification', Brain, 'Predict category, priority and tags', 'AI and knowledge', 'ai_classify'),
  action('ai-suggest', 'AI suggestions', Sparkles, 'Draft a reply, summary or next steps', 'AI and knowledge', 'ai_suggest'),

  action('cmdb-update', 'Update configuration item', Server, 'Change a CMDB item', 'Analytics and documents', 'cmdb_update'),
  action('metrics', 'Update metrics', BarChart3, 'Record a counter, gauge or timer', 'Analytics and documents', 'update_metrics'),
  action('document', 'Generate document', FileText, 'Report, post-mortem, summary or timeline', 'Analytics and documents', 'create_document'),
  action('survey', 'Send survey', Star, 'CSAT, NPS or CES survey by email', 'Analytics and documents', 'send_survey'),

  action('mcp-tool', 'Call MCP tool', Plug, 'Run a tool on a connected MCP server', 'Integrations', 'mcp_call_tool')
];

interface DraggableComponentProps {
  component: WorkflowComponent;
}

const DraggableComponent: React.FC<DraggableComponentProps> = ({ component }) => {
  const [{ isDragging }, drag] = useDrag(() => ({
    type: component.type,
    item: { ...component },
    collect: (monitor) => ({
      isDragging: !!monitor.isDragging(),
    }),
  }));

  const IconComponent = component.icon;

  return (
    <div
      ref={drag}
      className={`group mb-2 min-h-[44px] cursor-grab rounded-lg border bg-card p-3 transition-all duration-200 hover:border-primary/50 hover:shadow-md active:cursor-grabbing
        ${isDragging ? 'scale-95 border-primary opacity-50 shadow-lg' : 'opacity-100'}
      `}
    >
      <div className="flex items-start space-x-3">
        <div className="flex-shrink-0 rounded-lg bg-primary/10 p-2 transition-colors group-hover:bg-primary/20">
          <IconComponent className="h-5 w-5 text-primary" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-medium">{component.name}</h4>
            <Badge variant="outline" className="text-xs capitalize">{component.type.toLowerCase()}</Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{component.description}</p>
          {isDragging && <div className="mt-1 text-xs font-medium text-primary">Drop on the canvas to add</div>}
        </div>
      </div>
    </div>
  );
};

export const WorkflowSidebar: React.FC = () => {
  const categories = [...new Set(workflowComponents.map(c => c.category))];

  return (
    <div className="h-full w-80 overflow-y-auto border-r bg-card">
      <div className="border-b bg-muted/40 p-4">
        <div className="flex items-center space-x-2">
          <Workflow className="h-5 w-5 text-primary" />
          <h2 className="font-semibold">Workflow components</h2>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">Drag components onto the canvas, then use the settings button on a component to configure it.</p>
      </div>

      <div className="space-y-6 p-4">
        {categories.map(category => (
          <div key={category}>
            <h3 className="mb-3 text-sm font-medium text-muted-foreground">{category}</h3>
            <div className="space-y-2">
              {workflowComponents
                .filter(component => component.category === category)
                .map(component => (
                  <DraggableComponent key={component.id} component={component} />
                ))}
            </div>
          </div>
        ))}
      </div>

      <Card className="m-4 mt-6">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Tips</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-xs text-muted-foreground">
          <p>Start with a trigger to define when the workflow runs.</p>
          <p>Use conditions to create decision points: the first link is the yes path, the second the no path.</p>
          <p>Connect actions to automate ticket operations, and add notifications to keep people informed.</p>
        </CardContent>
      </Card>
    </div>
  );
};
