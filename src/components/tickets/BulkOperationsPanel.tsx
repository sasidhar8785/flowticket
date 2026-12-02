import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { 
  DropdownMenu, 
  DropdownMenuContent, 
  DropdownMenuItem, 
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuGroup
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { TextPromptDialog } from '@/components/ui-patterns/TextPromptDialog';
import { 
  CheckSquare, 
  ChevronDown, 
  Edit3, 
  Trash2, 
  Archive, 
  UserPlus, 
  Tag, 
  Flag, 
  Clock,
  Download,
  Mail,
  MessageSquare,
  X,
  AlertTriangle,
  CheckCircle,
  Copy,
  Move,
  Calendar
} from 'lucide-react';

export interface BulkOperation {
  id: string;
  label: string;
  icon: React.ReactNode;
  variant?: 'default' | 'destructive' | 'secondary' | 'ghost' | 'outline';
  description: string;
  requiresInput?: boolean;
  category: 'status' | 'assignment' | 'priority' | 'actions' | 'workflow';
}

interface BulkOperationsPanelProps {
  selectedCount: number;
  onBulkAction: (operation: BulkOperation, params?: any) => void;
  onClearSelection: () => void;
  className?: string;
  disabled?: boolean;
  /** Deleting tickets is for admins (the server refuses it for agents): hide the action otherwise */
  canDelete?: boolean;
}

export const BulkOperationsPanel: React.FC<BulkOperationsPanelProps> = ({
  selectedCount,
  onBulkAction,
  onClearSelection,
  className,
  disabled = false,
  canDelete = true
}) => {
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false);
  const [comment, setComment] = useState('');
  // Tags and assignee are asked for in a dialog (never window.prompt)
  const [textPrompt, setTextPrompt] = useState<{ operation: BulkOperation; kind: 'tags' | 'user' } | null>(null);

  // Define bulk operations by category
  const bulkOperations: BulkOperation[] = [
    // Status Operations
    {
      id: 'set-status-open',
      label: 'Set to Open',
      icon: <CheckCircle className="h-4 w-4" />,
      description: 'Change status to Open',
      category: 'status'
    },
    {
      id: 'set-status-in-progress',
      label: 'Set to In Progress',
      icon: <Clock className="h-4 w-4" />,
      description: 'Change status to In Progress',
      category: 'status'
    },
    {
      id: 'set-status-resolved',
      label: 'Mark as Resolved',
      icon: <CheckCircle className="h-4 w-4" />,
      variant: 'secondary',
      description: 'Mark tickets as resolved',
      category: 'status'
    },
    {
      id: 'set-status-closed',
      label: 'Close Tickets',
      icon: <X className="h-4 w-4" />,
      variant: 'outline',
      description: 'Close selected tickets',
      category: 'status'
    },

    // Priority Operations
    {
      id: 'set-priority-high',
      label: 'Set High Priority',
      icon: <Flag className="h-4 w-4" />,
      variant: 'destructive',
      description: 'Change priority to High',
      category: 'priority'
    },
    {
      id: 'set-priority-medium',
      label: 'Set Medium Priority',
      icon: <Flag className="h-4 w-4" />,
      description: 'Change priority to Medium',
      category: 'priority'
    },
    {
      id: 'set-priority-low',
      label: 'Set Low Priority',
      icon: <Flag className="h-4 w-4" />,
      variant: 'secondary',
      description: 'Change priority to Low',
      category: 'priority'
    },

    // Assignment Operations
    {
      id: 'assign-to-me',
      label: 'Assign to Me',
      icon: <UserPlus className="h-4 w-4" />,
      description: 'Assign all selected tickets to yourself',
      category: 'assignment'
    },
    {
      id: 'assign-to-user',
      label: 'Assign to User',
      icon: <UserPlus className="h-4 w-4" />,
      description: 'Assign tickets to a specific user',
      requiresInput: true,
      category: 'assignment'
    },
    {
      id: 'unassign',
      label: 'Unassign',
      icon: <UserPlus className="h-4 w-4" />,
      variant: 'outline',
      description: 'Remove assignee from tickets',
      category: 'assignment'
    },

    // Workflow Actions
    {
      id: 'add-comment',
      label: 'Add Comment',
      icon: <MessageSquare className="h-4 w-4" />,
      description: 'Add a comment to all selected tickets',
      requiresInput: true,
      category: 'workflow'
    },
    {
      id: 'add-tags',
      label: 'Add Tags',
      icon: <Tag className="h-4 w-4" />,
      description: 'Add tags to selected tickets',
      requiresInput: true,
      category: 'workflow'
    },

    // Actions
    {
      id: 'export',
      label: 'Export',
      icon: <Download className="h-4 w-4" />,
      description: 'Export selected tickets to CSV',
      category: 'actions'
    },
    {
      id: 'duplicate',
      label: 'Duplicate',
      icon: <Copy className="h-4 w-4" />,
      description: 'Create open copies of the selected tickets (title, description, category and priority)',
      category: 'actions'
    },
    {
      id: 'archive',
      label: 'Archive',
      icon: <Archive className="h-4 w-4" />,
      variant: 'outline',
      description: 'Close the selected tickets and tag them “archived” so they are easy to find again',
      category: 'actions'
    },
    {
      id: 'delete',
      label: 'Delete',
      icon: <Trash2 className="h-4 w-4" />,
      variant: 'destructive',
      description: 'Permanently delete selected tickets',
      category: 'actions'
    }
  ];

  const handleQuickAction = (operation: BulkOperation) => {
    // these two ask one short question in a dialog right away (the advanced panel below is for the comment)
    if (operation.id === 'add-tags') {
      setTextPrompt({ operation, kind: 'tags' });
      return;
    }
    if (operation.id === 'assign-to-user') {
      setTextPrompt({ operation, kind: 'user' });
      return;
    }
    if (operation.requiresInput) {
      setShowAdvancedOptions(true);
      return;
    }
    
    onBulkAction(operation);
  };

  const handleAdvancedAction = (operation: BulkOperation) => {
    
    if (operation.id === 'add-comment') {
      onBulkAction(operation, { comment });
    } else if (operation.id === 'add-tags') {
      setTextPrompt({ operation, kind: 'tags' });
    } else if (operation.id === 'assign-to-user') {
      setTextPrompt({ operation, kind: 'user' });
    }
    setComment('');
    setShowAdvancedOptions(false);
  };

  const availableOperations = bulkOperations.filter(op => canDelete || op.id !== 'delete');
  const quickActions = availableOperations.filter(op => ['set-status-resolved', 'assign-to-me', 'set-priority-high', 'export'].includes(op.id));
  const statusActions = availableOperations.filter(op => op.category === 'status');
  const assignmentActions = availableOperations.filter(op => op.category === 'assignment');
  const priorityActions = availableOperations.filter(op => op.category === 'priority');
  const workflowActions = availableOperations.filter(op => op.category === 'workflow');
  const otherActions = availableOperations.filter(op => op.category === 'actions');

  if (selectedCount === 0) {
    return null;
  }

  return (
    <Card className={cn("border-l-4 border-l-primary", className)}>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <CheckSquare className="h-5 w-5 text-primary" />
            <div>
              <CardTitle className="text-lg">Bulk Actions</CardTitle>
              <p className="text-sm text-muted-foreground">
                {selectedCount} ticket{selectedCount !== 1 ? 's' : ''} selected
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="px-2 py-1">
              {selectedCount}
            </Badge>
            <Button
              variant="ghost"
              size="sm"
              onClick={onClearSelection}
              className="h-8 w-8 p-0"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </CardHeader>
      
      <CardContent>
        {/* Quick Actions */}
        <div className="space-y-4">
          <div>
            <Label className="text-sm font-medium">Quick Actions</Label>
            <div className="flex flex-wrap gap-2 mt-2">
              {quickActions.map((action) => (
                <Button
                  key={action.id}
                  variant={action.variant || 'outline'}
                  size="sm"
                  onClick={() => handleQuickAction(action)}
                  disabled={disabled}
                  className="flex items-center gap-2"
                  title={action.description}
                >
                  {action.icon}
                  {action.label}
                </Button>
              ))}
            </div>
          </div>

          <Separator />

          {/* Advanced Operations */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Status Operations */}
            <div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" className="w-full justify-between">
                    <span className="flex items-center gap-2">
                      <CheckCircle className="h-4 w-4" />
                      Status
                    </span>
                    <ChevronDown className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-48">
                  <DropdownMenuLabel>Change Status</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {statusActions.map((action) => (
                    <DropdownMenuItem
                      key={action.id}
                      onClick={() => handleQuickAction(action)}
                      disabled={disabled}
                      className="flex items-center gap-2"
                    >
                      {action.icon}
                      {action.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {/* Assignment Operations */}
            <div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" className="w-full justify-between">
                    <span className="flex items-center gap-2">
                      <UserPlus className="h-4 w-4" />
                      Assignment
                    </span>
                    <ChevronDown className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-48">
                  <DropdownMenuLabel>Manage Assignment</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {assignmentActions.map((action) => (
                    <DropdownMenuItem
                      key={action.id}
                      onClick={() => handleQuickAction(action)}
                      disabled={disabled}
                      className="flex items-center gap-2"
                    >
                      {action.icon}
                      {action.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {/* Priority Operations */}
            <div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" className="w-full justify-between">
                    <span className="flex items-center gap-2">
                      <Flag className="h-4 w-4" />
                      Priority
                    </span>
                    <ChevronDown className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-48">
                  <DropdownMenuLabel>Change Priority</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {priorityActions.map((action) => (
                    <DropdownMenuItem
                      key={action.id}
                      onClick={() => handleQuickAction(action)}
                      disabled={disabled}
                      className="flex items-center gap-2"
                    >
                      {action.icon}
                      {action.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {/* More Actions */}
            <div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" className="w-full justify-between">
                    <span className="flex items-center gap-2">
                      <Edit3 className="h-4 w-4" />
                      More
                    </span>
                    <ChevronDown className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-56">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>Workflow Actions</DropdownMenuLabel>
                    {workflowActions.map((action) => (
                      <DropdownMenuItem
                        key={action.id}
                        onClick={() => handleQuickAction(action)}
                        disabled={disabled}
                        className="flex items-center gap-2"
                      >
                        {action.icon}
                        {action.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>Other Actions</DropdownMenuLabel>
                    {otherActions.map((action) => (
                      <DropdownMenuItem
                        key={action.id}
                        onClick={() => handleQuickAction(action)}
                        disabled={disabled}
                        className={cn(
                          "flex items-center gap-2",
                          action.variant === 'destructive' && "text-destructive focus:text-destructive"
                        )}
                      >
                        {action.icon}
                        {action.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {/* Advanced Options Popup */}
          {showAdvancedOptions && (
            <Popover open={showAdvancedOptions} onOpenChange={setShowAdvancedOptions}>
              <PopoverTrigger asChild>
                <div></div>
              </PopoverTrigger>
              <PopoverContent className="w-80">
                <div className="space-y-4">
                  <div>
                    <h4 className="font-medium">Add Comment</h4>
                    <p className="text-sm text-muted-foreground">
                      This comment will be added to all {selectedCount} selected tickets.
                    </p>
                  </div>
                  <Textarea
                    placeholder="Enter your comment..."
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    className="min-h-[80px]"
                  />
                  <div className="flex justify-end gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setShowAdvancedOptions(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => handleAdvancedAction({ id: 'add-comment', label: 'Add Comment', icon: <MessageSquare className="h-4 w-4" />, description: '', category: 'workflow' })}
                      disabled={!comment.trim()}
                    >
                      Add Comment
                    </Button>
                  </div>
                </div>
              </PopoverContent>
            </Popover>
          )}
        </div>
      </CardContent>
      <TextPromptDialog
        open={textPrompt !== null}
        title={textPrompt?.kind === 'tags' ? 'Add tags' : 'Assign to a person'}
        description={textPrompt?.kind === 'tags'
          ? `Added to ${selectedCount} selected ticket${selectedCount !== 1 ? 's' : ''}.`
          : `${selectedCount} selected ticket${selectedCount !== 1 ? 's' : ''} will be assigned to this person.`}
        label={textPrompt?.kind === 'tags' ? 'Tags' : 'User ID or email'}
        placeholder={textPrompt?.kind === 'tags' ? 'billing, urgent' : 'name@company.com or full name'}
        submitLabel={textPrompt?.kind === 'tags' ? 'Add tags' : 'Assign'}
        maxLength={500}
        requiredMessage={textPrompt?.kind === 'tags' ? 'Enter at least one tag, separated by commas.' : 'Enter the e-mail address or full name of a team member.'}
        onCancel={() => setTextPrompt(null)}
        onSubmit={(value) => {
          if (textPrompt?.kind === 'tags') {
            const tags = Array.from(new Set(value.split(',').map((t) => t.trim()).filter(Boolean)));
            if (tags.length) onBulkAction(textPrompt.operation, { tags });
          } else if (textPrompt) {
            onBulkAction(textPrompt.operation, { userId: value });
          }
          setTextPrompt(null);
        }}
      />
    </Card>
  );
};
