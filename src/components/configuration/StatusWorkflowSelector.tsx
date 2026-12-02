import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertCircle, CheckCircle, Clock, XCircle } from 'lucide-react';
import { apiClient } from '@/lib/api-client';

interface StatusState {
  id: string;
  name: string;
  color: string;
  type: 'open' | 'in_progress' | 'resolved' | 'closed';
}

interface StatusTransition {
  id: string;
  from: string;
  to: string;
  name: string;
  allowedRoles: string[];
  requiresComment?: boolean;
}

interface StatusWorkflow {
  name: string;
  states: StatusState[];
  transitions: StatusTransition[];
  defaultState: string;
}

interface StatusWorkflowSelectorProps {
  currentStatus?: string;
  ticketCategory?: string;
  userRole?: string;
  onStatusChange?: (newStatus: string, transition: StatusTransition) => void;
  readOnly?: boolean;
}

const StatusIcons = {
  open: AlertCircle,
  in_progress: Clock,
  resolved: CheckCircle,
  closed: XCircle
};

// Configured workflows use the legacy role names (admin, editor, customer) next to the stored ones.
const roleAliases = (role: string): string[] => {
  switch (role) {
    case 'tenant_admin': return [role, 'admin'];
    case 'agent': return [role, 'editor'];
    case 'viewer': return [role, 'customer'];
    default: return [role];
  }
};

export const StatusWorkflowSelector: React.FC<StatusWorkflowSelectorProps> = ({
  currentStatus = 'open',
  ticketCategory,
  userRole = 'agent',
  onStatusChange,
  readOnly = false
}) => {
  const [workflow, setWorkflow] = useState<StatusWorkflow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [availableTransitions, setAvailableTransitions] = useState<StatusTransition[]>([]);

  // Load workflow configuration
  useEffect(() => {
    const loadWorkflow = async () => {
      try {
        setLoading(true);
        setError(null); // Clear any previous errors
        
        const categoryParam = ticketCategory ? `?category=${encodeURIComponent(ticketCategory)}` : '';
        // apiClient unwraps the {success, data} envelope; tolerate both shapes.
        const raw = await apiClient.request<StatusWorkflow | { data?: StatusWorkflow }>(`/api/configurations/status-workflow${categoryParam}`);
        const loaded = (raw && 'data' in raw && raw.data ? raw.data : raw) as StatusWorkflow | undefined;

        if (loaded && Array.isArray(loaded.states) && Array.isArray(loaded.transitions)) {
          setWorkflow(loaded);
          setLoading(false);
          return; // Successfully loaded, exit early
        }
        
        // If data is not in expected format, fall through to fallback
        console.warn('API returned unexpected format, using fallback workflow');
      } catch (err) {
        console.warn('API unavailable, using fallback workflow:', err.message);
      }
      
      // Fallback workflow (used for both API errors and invalid responses)
      const defaultWorkflow: StatusWorkflow = {
        name: 'Default Status Workflow',
        states: [
          { id: 'open', name: 'Open', color: '#ef4444', type: 'open' },
          { id: 'in_progress', name: 'In Progress', color: '#f59e0b', type: 'in_progress' },
          { id: 'resolved', name: 'Resolved', color: '#10b981', type: 'resolved' },
          { id: 'closed', name: 'Closed', color: '#6b7280', type: 'closed' }
        ],
        transitions: [
          { id: 't1', from: 'open', to: 'in_progress', name: 'Start Work', allowedRoles: ['editor', 'tenant_admin', 'global_admin'], requiresComment: false },
          { id: 't2', from: 'in_progress', to: 'resolved', name: 'Mark Resolved', allowedRoles: ['editor', 'tenant_admin', 'global_admin'], requiresComment: true },
          { id: 't3', from: 'resolved', to: 'closed', name: 'Close Ticket', allowedRoles: ['tenant_admin', 'global_admin'], requiresComment: false },
          { id: 't4', from: 'resolved', to: 'open', name: 'Reopen', allowedRoles: ['editor', 'tenant_admin', 'global_admin'], requiresComment: true }
        ],
        defaultState: 'open'
      };
      setWorkflow(defaultWorkflow);
      setError('Using default workflow (API unavailable)');
      setLoading(false);
    };

    loadWorkflow();
  }, [ticketCategory]);

  // Calculate available transitions
  useEffect(() => {
    if (!workflow || !currentStatus) return;

    const transitions = workflow.transitions.filter(t => 
      (t.from === currentStatus || t.from === '*') &&
      (t.allowedRoles.includes('*') || roleAliases(userRole).some((r) => t.allowedRoles.includes(r)))
    );

    setAvailableTransitions(transitions);
  }, [workflow, currentStatus, userRole]);

  const handleStatusChange = async (newStatus: string) => {
    if (!workflow || readOnly) return;

    // Find the transition
    const transition = availableTransitions.find(t => t.to === newStatus);
    if (!transition) {
      console.error('No valid transition found');
      return;
    }

    // Validate the transition with backend
    try {
      // apiClient unwraps the {success, data} envelope: what comes back is {isValid, reason, transition}
      const validation = await apiClient.post<{ isValid?: boolean; reason?: string }>(
        '/api/configurations/validate-status-transition',
        { fromStatus: currentStatus, toStatus: newStatus, category: ticketCategory }
      );
      if (validation?.isValid) {
        setError(null);
        onStatusChange?.(newStatus, transition);
      } else {
        setError(validation?.reason || 'Transition not allowed');
      }
    } catch (err) {
      setError('Failed to validate transition');
      console.error('Transition validation error:', err);
    }
  };

  const getCurrentState = () => {
    return workflow?.states.find(state => state.id === currentStatus);
  };

  const getAvailableStates = () => {
    return availableTransitions.map(t => 
      workflow?.states.find(state => state.id === t.to)
    ).filter(Boolean) as StatusState[];
  };

  if (loading) {
    return (
      <Card>
        <CardContent className="p-4">
          <div className="flex items-center space-x-2">
            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600"></div>
            <span className="text-sm text-muted-foreground">Loading workflow...</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (error || !workflow) {
    return (
      <Card>
        <CardContent className="p-4">
          <div className="flex items-center space-x-2 text-red-600">
            <AlertCircle className="h-4 w-4" />
            <span className="text-sm">{error || 'Failed to load workflow'}</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  const currentState = getCurrentState();
  const availableStates = getAvailableStates();
  const StatusIcon = currentState ? StatusIcons[currentState.type] : AlertCircle;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium">Status Workflow</CardTitle>
        <div className="text-xs text-muted-foreground">
          Workflow: {workflow.name}
        </div>
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          {/* Current Status */}
          <div className="flex items-center space-x-3">
            <div className="flex items-center space-x-2">
              <StatusIcon 
                className="h-4 w-4" 
                style={{ color: currentState?.color || '#6b7280' }} 
              />
              <Badge 
                variant="outline" 
                style={{ 
                  borderColor: currentState?.color || '#6b7280',
                  color: currentState?.color || '#6b7280'
                }}
              >
                {currentState?.name || 'Unknown'}
              </Badge>
            </div>
          </div>

          {/* Status Change Selector */}
          {!readOnly && availableStates.length > 0 && (
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-2 block">
                Change Status
              </label>
              <Select onValueChange={handleStatusChange}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Select new status..." />
                </SelectTrigger>
                <SelectContent>
                  {availableStates.filter(state => state.id && state.name).map((state) => {
                    const transition = availableTransitions.find(t => t.to === state.id);
                    const StateIcon = StatusIcons[state.type];
                    
                    return (
                      <SelectItem key={state.id} value={state.id}>
                        <div className="flex items-center space-x-2">
                          <StateIcon 
                            className="h-3 w-3" 
                            style={{ color: state.color }} 
                          />
                          <span>{transition?.name || state.name}</span>
                          {transition?.requiresComment && (
                            <span className="text-xs text-orange-600">(requires comment)</span>
                          )}
                        </div>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
          )}

          {/* No transitions available */}
          {!readOnly && availableStates.length === 0 && (
            <div className="text-xs text-muted-foreground p-2 bg-muted/50 rounded">
              No status transitions available for your role ({userRole})
            </div>
          )}

          {/* All available states (for reference) */}
          <div>
            <label className="text-xs font-medium text-muted-foreground mb-2 block">
              Available States
            </label>
            <div className="flex flex-wrap gap-1">
              {workflow.states.map((state) => {
                const StateIcon = StatusIcons[state.type];
                const isCurrent = state.id === currentStatus;
                
                return (
                  <Badge 
                    key={state.id}
                    variant={isCurrent ? "default" : "outline"}
                    className="text-xs"
                    style={{ 
                      borderColor: state.color,
                      backgroundColor: isCurrent ? state.color : 'transparent',
                      color: isCurrent ? 'white' : state.color
                    }}
                  >
                    <StateIcon className="h-3 w-3 mr-1" />
                    {state.name}
                  </Badge>
                );
              })}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
};

export default StatusWorkflowSelector;
