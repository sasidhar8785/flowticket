import React, { useCallback, useEffect, useState } from 'react';
import ReactFlow, {
  Node,
  Edge,
  addEdge,
  useNodesState,
  useEdgesState,
  Connection,
  ConnectionMode,
  Controls,
  Background,
  MiniMap,
  Panel,
  ReactFlowProvider,
  MarkerType,
  Position,
} from 'reactflow';
import 'reactflow/dist/style.css';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { TestRunDialog } from './TestRunDialog';
import { buildWorkflowDefinition } from './canvasDefinition';
import { validateCanvasSettings } from './nodeValidation';
import { defaultActionConfig } from './actionCatalog';
import { WorkflowIdProvider } from './WorkflowIdContext';

// Import custom node types
import TriggerNode from './nodes/TriggerNode';
import ConditionNode from './nodes/ConditionNode';
import ActionNode from './nodes/ActionNode';
import DelayNode from './nodes/DelayNode';
import ParallelNode from './nodes/ParallelNode';
import LoopNode from './nodes/LoopNode';
import MergeNode from './nodes/MergeNode';
import EndNode from './nodes/EndNode';

import { Play, Save, TestTube, Eye, Zap, Share2, Download, Upload, Merge, CircleStop } from 'lucide-react';
import { getErrorMessage } from '@/lib/form-errors';

// Define custom node types
const nodeTypes = {
  trigger: TriggerNode,
  condition: ConditionNode,
  action: ActionNode,
  delay: DelayNode,
  parallel: ParallelNode,
  loop: LoopNode,
  merge: MergeNode,
  end: EndNode,
};

// Define edge styles
const defaultEdgeOptions = {
  animated: true,
  type: 'smoothstep',
  markerEnd: {
    type: MarkerType.ArrowClosed,
    width: 20,
    height: 20,
  },
  style: {
    stroke: '#0ea5e9',
    strokeWidth: 2,
  },
};

interface EnterpriseWorkflowCanvasProps {
  workflowId?: string;
  initialNodes?: Node[];
  initialEdges?: Edge[];
  onSave?: (nodes: Node[], edges: Edge[]) => void;
  onExecute?: (nodes: Node[], edges: Edge[]) => void;
  isReadOnly?: boolean;
}

export const EnterpriseWorkflowCanvas: React.FC<EnterpriseWorkflowCanvasProps> = ({
  workflowId,
  initialNodes = [],
  initialEdges = [],
  onSave,
  onExecute,
  isReadOnly = false,
}) => {
  const { toast } = useToast();
  const { confirm: confirmAction, confirmDialog } = useConfirm();
  const [isTestOpen, setIsTestOpen] = useState(false);
  
  // Helper functions for node callbacks - defined before they're used
  const handleNodeEdit = useCallback((nodeId: string, newConfig: any) => {
    setNodes(nds => nds.map(node => 
      node.id === nodeId 
        ? { ...node, data: { ...node.data, config: newConfig } }
        : node
    ));
  }, []);

  const handleNodeDelete = useCallback((nodeId: string) => {
    setNodes(nds => nds.filter(node => node.id !== nodeId));
    setEdges(eds => eds.filter(edge => 
      edge.source !== nodeId && edge.target !== nodeId
    ));
  }, []);

  // Transform nodes to add callbacks and normalize config structure
  const transformNodes = useCallback((nodes: Node[]): Node[] => {
    // Calculate proper spacing - nodes from DB might have cramped positions
    const NODE_HEIGHT = 120; // Approximate height of a node card
    const MIN_VERTICAL_GAP = 80; // Minimum gap between nodes
    const MIN_HORIZONTAL_GAP = 100; // Minimum horizontal gap
    const SCALE_FACTOR = 1.5; // Scale up positions if they're too cramped
    
    // Check if positions need scaling (if average Y gap is less than MIN_VERTICAL_GAP + NODE_HEIGHT)
    let needsScaling = false;
    if (nodes.length > 1) {
      const sortedByY = [...nodes].sort((a, b) => (a.position?.y || 0) - (b.position?.y || 0));
      let totalGap = 0;
      let gapCount = 0;
      for (let i = 1; i < sortedByY.length; i++) {
        const gap = (sortedByY[i].position?.y || 0) - (sortedByY[i-1].position?.y || 0);
        if (gap > 0 && gap < 500) { // Only count reasonable gaps
          totalGap += gap;
          gapCount++;
        }
      }
      const avgGap = gapCount > 0 ? totalGap / gapCount : 200;
      needsScaling = avgGap < (NODE_HEIGHT + MIN_VERTICAL_GAP);
    }
    
    return nodes.map(node => {
      // Get existing config or create default
      const existingConfig = node.data?.config || {};
      
      // For action nodes, normalize the config structure
      let normalizedConfig = existingConfig;
      if (node.type === 'action') {
        // Database stores: { actionType: 'send_notification', channel: 'pagerduty' }
        // Component expects: { actionType: 'send_notification', config: { channel: 'pagerduty' } }
        const { actionType, name, description, ...restConfig } = existingConfig;
        normalizedConfig = {
          actionType: actionType || 'send_notification',
          name: name || node.data?.label || '',
          description: description || '',
          config: Object.keys(restConfig).length > 0 ? restConfig : (existingConfig.config || {}),
        };
      }
      
      // Scale positions if needed for better spacing
      const scaledPosition = needsScaling ? {
        x: (node.position?.x || 0) * SCALE_FACTOR,
        y: (node.position?.y || 0) * SCALE_FACTOR,
      } : node.position;
      
      return {
        ...node,
        position: scaledPosition,
        data: {
          ...node.data,
          label: node.data?.label || getNodeLabel(node.type || 'action'),
          config: normalizedConfig,
          onEdit: handleNodeEdit,
          onDelete: handleNodeDelete,
        },
      };
    });
  }, [handleNodeEdit, handleNodeDelete]);

  // Initialize with transformed nodes
  const [nodes, setNodes, onNodesChange] = useNodesState(transformNodes(initialNodes));
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);
  const [isExecuting, setIsExecuting] = useState(false);
  const [selectedNode, setSelectedNode] = useState<Node | null>(null);

  // Update nodes when initialNodes change (e.g., when loading a different workflow)
  useEffect(() => {
    if (initialNodes.length > 0) {
      setNodes(transformNodes(initialNodes));
    }
    if (initialEdges.length > 0) {
      setEdges(initialEdges);
    }
  }, [initialNodes, initialEdges, transformNodes, setNodes, setEdges]);

  // Handle new connections between nodes
  const onConnect = useCallback(
    (params: Connection) => {
      // Validate connection rules
      if (!validateConnection(params, nodes)) {
        toast({
          title: "Invalid Connection",
          description: "This connection is not allowed by workflow rules",
          variant: "destructive",
        });
        return;
      }

      setEdges((eds) => addEdge({ ...params, ...defaultEdgeOptions }, eds));
    },
    [nodes, setEdges, toast]
  );

  // Validate connection rules
  const validateConnection = (connection: Connection, nodes: Node[]): boolean => {
    const sourceNode = nodes.find(n => n.id === connection.source);
    const targetNode = nodes.find(n => n.id === connection.target);

    if (!sourceNode || !targetNode) return false;

    // Business rules for connections
    switch (sourceNode.type) {
      case 'trigger':
        // Triggers can connect to any node except other triggers
        return targetNode.type !== 'trigger';
      case 'condition':
        // Conditions can connect to any node
        return true;
      case 'action':
        // Actions can connect to conditions, other actions, or control flow
        return ['condition', 'action', 'delay', 'parallel', 'loop'].includes(targetNode.type || '');
      case 'delay':
        // Delays can connect to any node except triggers
        return targetNode.type !== 'trigger';
      default:
        return true;
    }
  };

  // Add new node to canvas
  const addNode = useCallback((type: string) => {
    const newNode: Node = {
      id: `${type}-${Date.now()}`,
      type,
      position: {
        x: Math.random() * 400 + 100,
        y: Math.random() * 300 + 100,
      },
      data: {
        label: getNodeLabel(type),
        config: getDefaultNodeConfig(type),
        onEdit: (nodeId: string, config: any) => {
          setNodes(nds => nds.map(node => 
            node.id === nodeId 
              ? { ...node, data: { ...node.data, config } }
              : node
          ));
        },
        onDelete: (nodeId: string) => {
          setNodes(nds => nds.filter(node => node.id !== nodeId));
          setEdges(eds => eds.filter(edge => 
            edge.source !== nodeId && edge.target !== nodeId
          ));
        },
      },
    };

    setNodes(nds => [...nds, newNode]);
  }, [setNodes, setEdges]);

  const getNodeLabel = (type: string): string => {
    switch (type) {
      case 'trigger': return 'Trigger';
      case 'condition': return 'Condition';
      case 'action': return 'Action';
      case 'delay': return 'Delay';
      case 'parallel': return 'Parallel';
      case 'loop': return 'Loop';
      case 'merge': return 'Merge';
      case 'end': return 'End';
      default: return 'Node';
    }
  };

  const getDefaultNodeConfig = (type: string): any => {
    switch (type) {
      case 'trigger':
        return {
          triggerType: 'ticket_created',
          conditions: {},
        };
      case 'condition':
        return {
          condition: 'ticket.priority === "high"',
          conditionType: 'simple',
          trueLabel: 'Yes',
          falseLabel: 'No',
        };
      case 'action':
        return {
          actionType: 'send_notification',
          config: defaultActionConfig('send_notification'),
        };
      case 'delay':
        return {
          duration: 5,
          unit: 'minutes',
        };
      case 'parallel':
        return {
          branches: 2,
          waitForAll: true,
        };
      case 'loop':
        return {
          loopType: 'while',
          condition: 'counter < 5',
          maxIterations: 10,
        };
      case 'merge':
        return {
          waitFor: 'all',
        };
      case 'end':
        return {
          status: 'success',
          message: 'Workflow completed',
        };
      default:
        return {};
    }
  };

  // Handle workflow execution
  const handleExecute = async () => {
    if (!onExecute) return;

    const problems = validateCanvasSettings(nodes);
    if (problems.length > 0) {
      toast({ title: 'Some steps are not set up', description: problems.slice(0, 3).join('. '), variant: 'destructive' });
      return;
    }
    const go = await confirmAction({
      title: 'Run this workflow now?',
      description: 'The workflow is saved and runs for real: tickets, emails and other changes it makes are not undone. Use Test run to preview first.',
      confirmLabel: 'Run workflow',
    });
    if (!go) return;

    setIsExecuting(true);
    try {
      await onExecute(nodes, edges);
    } catch (error) {
      toast({
        title: "Couldn't run the workflow",
        description: getErrorMessage(error, "Something went wrong. Try again."),
        variant: "destructive",
      });
    } finally {
      setIsExecuting(false);
    }
  };

  // Handle workflow save
  const handleSave = () => {
    if (!onSave) return;

    try {
      onSave(nodes, edges);
      const unfinished = validateCanvasSettings(nodes);
      toast(unfinished.length > 0
        ? { title: 'Workflow saved with unfinished steps', description: `${unfinished.length} setting${unfinished.length === 1 ? '' : 's'} still need attention, so those steps will fail until you finish them. Open Test run to see which.` }
        : { title: 'Workflow saved' });
    } catch (error) {
      toast({
        title: "Save Failed",
        description: "Failed to save workflow",
        variant: "destructive",
      });
    }
  };

  // Test run: structure + settings problems are shown in the dialog, the engine evaluates the rest
  const testWorkflow = () => {
    setIsTestOpen(true);
  };

  const settingsProblems = (): string[] => [...validateWorkflow(nodes, edges), ...validateCanvasSettings(nodes)];

  const validateWorkflow = (nodes: Node[], edges: Edge[]): string[] => {
    const errors: string[] = [];

    // Check for trigger nodes
    const triggerNodes = nodes.filter(n => n.type === 'trigger');
    if (triggerNodes.length === 0) {
      errors.push("At least one trigger node is required");
    }
    if (triggerNodes.length > 1) {
      errors.push("Only one trigger node is allowed");
    }

    // Check for orphaned nodes
    const orphanedNodes = nodes.filter(node => {
      const isConnected = edges.some(edge => 
        edge.source === node.id || edge.target === node.id
      );
      return !isConnected && node.type !== 'trigger';
    });

    if (orphanedNodes.length > 0) {
      errors.push(`${orphanedNodes.length} nodes are not connected`);
    }

    // Check for cycles (simplified check)
    const hasInfiniteLoop = checkForCycles(nodes, edges);
    if (hasInfiniteLoop) {
      errors.push("Workflow contains potential infinite loops");
    }

    return errors;
  };

  const checkForCycles = (nodes: Node[], edges: Edge[]): boolean => {
    // Simplified cycle detection - you might want to implement a proper DFS cycle detection
    const nodeConnections: { [key: string]: string[] } = {};
    
    edges.forEach(edge => {
      if (!nodeConnections[edge.source]) {
        nodeConnections[edge.source] = [];
      }
      nodeConnections[edge.source].push(edge.target);
    });

    // Basic check: if any node has more than 3 outgoing connections to the same target type
    for (const nodeId in nodeConnections) {
      const connections = nodeConnections[nodeId];
      const connectionCounts: { [key: string]: number } = {};
      
      connections.forEach(targetId => {
        const targetNode = nodes.find(n => n.id === targetId);
        if (targetNode) {
          connectionCounts[targetNode.type || 'unknown'] = 
            (connectionCounts[targetNode.type || 'unknown'] || 0) + 1;
        }
      });

      if (Object.values(connectionCounts).some(count => count > 3)) {
        return true;
      }
    }

    return false;
  };

  return (
    <div className="w-full h-full bg-background">
      {confirmDialog}
      <TestRunDialog
        open={isTestOpen}
        onOpenChange={setIsTestOpen}
        definition={buildWorkflowDefinition(nodes, edges)}
        settingsProblems={isTestOpen ? settingsProblems() : []}
      />
      <WorkflowIdProvider workflowId={workflowId}>
      <ReactFlowProvider>
        <div className="flex h-full">
          {/* Node Palette */}
          {!isReadOnly && (
            <div className="w-64 bg-muted/50 border-r p-4 space-y-4">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm">Add a step</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full justify-start"
                    onClick={() => addNode('trigger')}
                  >
                    <Zap className="w-4 h-4 mr-2" />
                    Trigger
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full justify-start"
                    onClick={() => addNode('condition')}
                  >
                    <Share2 className="w-4 h-4 mr-2" />
                    Condition
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full justify-start"
                    onClick={() => addNode('action')}
                  >
                    <Play className="w-4 h-4 mr-2" />
                    Action
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full justify-start"
                    onClick={() => addNode('delay')}
                  >
                    <Eye className="w-4 h-4 mr-2" />
                    Delay
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full justify-start"
                    onClick={() => addNode('parallel')}
                  >
                    <Share2 className="w-4 h-4 mr-2" />
                    Parallel
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full justify-start"
                    onClick={() => addNode('merge')}
                  >
                    <Merge className="w-4 h-4 mr-2" />
                    Merge
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full justify-start"
                    onClick={() => addNode('loop')}
                  >
                    <Share2 className="w-4 h-4 mr-2" />
                    Loop
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full justify-start"
                    onClick={() => addNode('end')}
                  >
                    <CircleStop className="w-4 h-4 mr-2" />
                    End
                  </Button>
                </CardContent>
              </Card>

              {/* Workflow Stats */}
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm">Summary</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  <div className="flex justify-between text-sm">
                    <span>Nodes:</span>
                    <Badge variant="secondary">{nodes.length}</Badge>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span>Connections:</span>
                    <Badge variant="secondary">{edges.length}</Badge>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span>Triggers:</span>
                    <Badge variant="secondary">
                      {nodes.filter(n => n.type === 'trigger').length}
                    </Badge>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span>Actions:</span>
                    <Badge variant="secondary">
                      {nodes.filter(n => n.type === 'action').length}
                    </Badge>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}

          {/* Main Canvas */}
          <div className="flex-1 relative">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              nodeTypes={nodeTypes}
              defaultEdgeOptions={defaultEdgeOptions}
              connectionMode={ConnectionMode.Strict}
              fitView
              fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
              minZoom={0.2}
              attributionPosition="bottom-left"
            >
              <Background />
              <Controls />
              <MiniMap
                nodeStrokeColor="#0ea5e9"
                nodeColor="#e2e8f0"
                nodeBorderRadius={8}
                position="top-right"
              />
              
              {/* Action Panel */}
              <Panel position="top-left" className="space-x-2">
                {!isReadOnly && (
                  <>
                    <Button size="sm" className="h-11" onClick={handleSave}>
                      <Save className="w-4 h-4 mr-2" />
                      Save
                    </Button>
                    <Button size="sm" className="h-11" variant="outline" onClick={testWorkflow}>
                      <TestTube className="w-4 h-4 mr-2" />
                      Test run
                    </Button>
                  </>
                )}
                <Button 
                  size="sm" 
                  className="h-11"
                  variant="outline"
                  onClick={handleExecute}
                  disabled={isExecuting || !onExecute}
                >
                  <Play className="w-4 h-4 mr-2" />
                  {isExecuting ? 'Running...' : 'Run now'}
                </Button>
              </Panel>
            </ReactFlow>
          </div>
        </div>
      </ReactFlowProvider>
      </WorkflowIdProvider>
    </div>
  );
};

export default EnterpriseWorkflowCanvas;