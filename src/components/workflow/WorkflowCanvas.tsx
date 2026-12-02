
import React, { useCallback, useState, useRef, useEffect } from 'react';
import { useDrop } from 'react-dnd';
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Plus, Play, Save, History, Settings, Layers, Trash, RotateCcw } from 'lucide-react';
import { WorkflowNode } from './WorkflowNode';
import { WorkflowConnection } from './WorkflowConnection';
import { WorkflowTemplates, workflowTemplates } from './WorkflowTemplates';
import { WorkflowHistoryDialog } from './WorkflowHistoryDialog';
import { WorkflowSettingsDialog } from './WorkflowSettingsDialog';
import { WorkflowExecutionDialog } from './WorkflowExecutionDialog';
import { WorkflowStorageService } from '../../services/workflowStorage';
import { useToast } from '@/hooks/use-toast';
import './WorkflowAnimations.css';

export interface WorkflowItem {
  id: string;
  type: string;
  name: string;
  position: { x: number; y: number };
  data: Record<string, any>;
  connections: string[];
}

interface Connection {
  from: string;
  to: string;
}

interface WorkflowCanvasProps {
  workflowItems: WorkflowItem[];
  setWorkflowItems: React.Dispatch<React.SetStateAction<WorkflowItem[]>>;
  onSave: () => void;
  onExecute: () => void;
  isExecuting?: boolean;
}

export const WorkflowCanvas: React.FC<WorkflowCanvasProps> = ({
  workflowItems,
  setWorkflowItems,
  onSave,
  onExecute,
  isExecuting = false
}) => {
  const { toast } = useToast();
  
  const [selectedItem, setSelectedItem] = useState<string | null>(null);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [isConnecting, setIsConnecting] = useState(false);
  const [connectionStart, setConnectionStart] = useState<string | null>(null);
  const [mousePosition, setMousePosition] = useState({ x: 0, y: 0 });
  const [showTemplates, setShowTemplates] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showExecution, setShowExecution] = useState(false);
  const [workflowId, setWorkflowId] = useState<string | null>(null);
  const [settings, setSettings] = useState(WorkflowStorageService.getSettings());
  const canvasRef = useRef<HTMLDivElement>(null);

  // Auto-save functionality
  useEffect(() => {
    if (settings.autoSave && workflowItems.length > 0) {
      const autoSaveTimer = setTimeout(() => {
        handleQuickSave();
      }, 5000); // Auto-save after 5 seconds of inactivity

      return () => clearTimeout(autoSaveTimer);
    }
  }, [workflowItems, connections, settings.autoSave]);


  // Keep each item's `connections` and the connection list in step: saved workflows and the validation read
  // item.connections, the canvas draws `connections`.
  useEffect(() => {
    const fromItems = workflowItems.flatMap((i) => (i.connections || []).map((to) => ({ from: i.id, to })));
    setConnections((prev) => {
      const missing = fromItems.filter((c) => !prev.some((x) => x.from === c.from && x.to === c.to) && workflowItems.some((i) => i.id === c.to));
      return missing.length ? [...prev, ...missing] : prev;
    });
  }, [workflowItems]);

  useEffect(() => {
    setWorkflowItems((prev) => {
      let changed = false;
      const next = prev.map((i) => {
        const want = connections.filter((c) => c.from === i.id).map((c) => c.to);
        if (JSON.stringify(want) !== JSON.stringify(i.connections || [])) { changed = true; return { ...i, connections: want }; }
        return i;
      });
      return changed ? next : prev;
    });
  }, [connections, setWorkflowItems]);

  const [, drop] = useDrop({
    accept: ['CONDITION', 'ACTION', 'NOTIFICATION', 'TRIGGER', 'BRANCH', 'LOOP'],
    drop: (item: any, monitor) => {
      const offset = monitor.getClientOffset();
      const canvasRect = canvasRef.current?.getBoundingClientRect();
      
      if (offset && canvasRect) {
        const position = {
          x: offset.x - canvasRect.left - 100,
          y: offset.y - canvasRect.top - 50
        };

        const newItem: WorkflowItem = {
          id: `${item.type}-${Date.now()}`,
          type: item.type,
          name: item.name,
          position,
          data: { ...item.defaultData },
          connections: []
        };

        setWorkflowItems(prev => [...prev, newItem]);
      }
    }
  });

  const updateItemPosition = useCallback((id: string, position: { x: number; y: number }) => {
    setWorkflowItems(prev => 
      prev.map(item => 
        item.id === id ? { ...item, position } : item
      )
    );
  }, [setWorkflowItems]);

  const updateItemData = useCallback((id: string, data: Record<string, any>) => {
    setWorkflowItems(prev => 
      prev.map(item => 
        item.id === id ? { ...item, data: { ...item.data, ...data } } : item
      )
    );
  }, [setWorkflowItems]);

  const deleteItem = useCallback((id: string) => {
    setWorkflowItems(prev => prev.filter(item => item.id !== id));
    setConnections(prev => prev.filter(conn => conn.from !== id && conn.to !== id));
  }, [setWorkflowItems]);

  const startConnection = useCallback((nodeId: string) => {
    setIsConnecting(true);
    setConnectionStart(nodeId);
  }, []);

  const endConnection = useCallback((nodeId: string) => {
    if (connectionStart && connectionStart !== nodeId) {
      setConnections(prev => {
        const exists = prev.some(conn => conn.from === connectionStart && conn.to === nodeId);
        if (!exists) {
          return [...prev, { from: connectionStart, to: nodeId }];
        }
        return prev;
      });
    }
    setIsConnecting(false);
    setConnectionStart(null);
  }, [connectionStart]);

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (isConnecting && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      setMousePosition({
        x: e.clientX - rect.left,
        y: e.clientY - rect.top
      });
    }
  }, [isConnecting]);

  const handleCanvasClick = useCallback(() => {
    if (isConnecting) {
      setIsConnecting(false);
      setConnectionStart(null);
    }
    setSelectedItem(null);
  }, [isConnecting]);

  const handleTemplateSelect = useCallback((template: any) => {
    // Clear current workflow
    setWorkflowItems([]);
    setConnections([]);
    
    // Add template items
    setWorkflowItems(template.nodes);
    setConnections(template.connections);
    setShowTemplates(false);
  }, [setWorkflowItems]);

  const handleQuickSave = useCallback(() => {
    if (workflowItems.length === 0) return;

    try {
      const workflowData = {
        id: workflowId,
        name: `Workflow ${new Date().toLocaleString()}`,
        description: 'Auto-saved workflow',
        items: workflowItems,
        connections: connections
      };

      const savedWorkflow = WorkflowStorageService.saveWorkflow(workflowData);
      setWorkflowId(savedWorkflow.id);

      if (settings.notifications) {
        toast({
          title: "Auto-saved",
          description: "Workflow saved automatically",
        });
      }
    } catch (error) {
      console.error('Auto-save failed:', error);
    }
  }, [workflowItems, connections, workflowId, settings.notifications, toast]);

  const handleSave = useCallback(() => {
    if (workflowItems.length === 0) {
      toast({
        title: "Nothing to Save",
        description: "Add some nodes to your workflow first",
        variant: "destructive"
      });
      return;
    }

    try {
      const workflowData = {
        id: workflowId,
        name: `Workflow ${new Date().toLocaleString()}`,
        description: `Workflow with ${workflowItems.length} nodes`,
        items: workflowItems,
        connections: connections
      };

      const savedWorkflow = WorkflowStorageService.saveWorkflow(workflowData);
      setWorkflowId(savedWorkflow.id);

      toast({
        title: "Workflow Saved",
        description: `Saved as version ${savedWorkflow.version}`,
      });

      onSave();
    } catch (error) {
      toast({
        title: "Save Failed",
        description: "Failed to save workflow. Please try again.",
        variant: "destructive"
      });
    }
  }, [workflowItems, connections, workflowId, onSave, toast]);

  const handleClear = useCallback(() => {
    setWorkflowItems([]);
    setConnections([]);
    setSelectedItem(null);
    setWorkflowId(null);
    
    toast({
      title: "Workflow Cleared",
      description: "All nodes and connections have been removed",
    });
  }, [setWorkflowItems, toast]);

  const handleRestore = useCallback((workflow: any) => {
    setWorkflowItems(workflow.items || []);
    setConnections(workflow.connections || []);
    setWorkflowId(workflow.id);
    setSelectedItem(null);

    toast({
      title: "Workflow Restored",
      description: `Restored "${workflow.name}" version ${workflow.version}`,
    });
  }, [setWorkflowItems, toast]);

  const handleExecute = useCallback(() => {
    if (workflowItems.length === 0) {
      toast({
        title: "Nothing to Execute",
        description: "Add some nodes to your workflow first",
        variant: "destructive"
      });
      return;
    }

    // Check for trigger nodes
    const hasTrigger = workflowItems.some(item => item.type === 'TRIGGER');
    if (!hasTrigger) {
      toast({
        title: "No Trigger Found",
        description: "Add at least one trigger node to execute the workflow",
        variant: "destructive"
      });
      return;
    }

    setShowExecution(true);
  }, [workflowItems, toast]);

  const handleExecutionComplete = useCallback((result: any) => {
    if (workflowId) {
      // Add execution to history
      try {
        const workflow = {
          id: workflowId,
          name: `Workflow ${new Date().toLocaleString()}`,
          description: 'Executed workflow',
          items: workflowItems,
          connections: connections,
          version: 1
        };
        WorkflowStorageService.addToHistory(workflow as any, 'executed');
      } catch (error) {
        console.error('Failed to add execution to history:', error);
      }
    }

    onExecute();
  }, [workflowId, workflowItems, connections, onExecute]);

  return (
    <div className="h-full flex flex-col">
      {/* Toolbar */}
      <div className="flex justify-between items-center p-4 border-b bg-card">
        <div className="flex items-center space-x-2">
          <Badge variant="outline">{workflowItems.length} Nodes</Badge>
          <Badge variant="outline">{connections.length} Connections</Badge>
          {isConnecting && <Badge variant="default">Connecting...</Badge>}
          {workflowId && <Badge variant="secondary">Saved</Badge>}
        </div>
        
        <div className="flex items-center space-x-2">
          <Dialog open={showTemplates} onOpenChange={setShowTemplates}>
            <DialogTrigger asChild>
              <Button variant="outline" size="sm">
                <Layers className="h-4 w-4 mr-2" />
                Templates
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-6xl max-h-[80vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Choose a Template</DialogTitle>
              </DialogHeader>
              <WorkflowTemplates 
                onSelectTemplate={handleTemplateSelect}
                onClose={() => setShowTemplates(false)}
              />
            </DialogContent>
          </Dialog>
          
          <Button variant="outline" size="sm" onClick={handleClear}>
            <Trash className="h-4 w-4 mr-2" />
            Clear
          </Button>
          
          <Button variant="outline" size="sm" onClick={() => setShowHistory(true)}>
            <History className="h-4 w-4 mr-2" />
            History
          </Button>
          
          <Button variant="outline" size="sm" onClick={() => setShowSettings(true)}>
            <Settings className="h-4 w-4 mr-2" />
            Settings
          </Button>
          
          <Button variant="outline" size="sm" onClick={handleSave}>
            <Save className="h-4 w-4 mr-2" />
            Save
          </Button>
          
          <Button 
            size="sm" 
            onClick={handleExecute}
            disabled={isExecuting || workflowItems.length === 0}
          >
            <Play className="h-4 w-4 mr-2" />
            {isExecuting ? 'Running...' : 'Execute'}
          </Button>
        </div>
      </div>

      {/* Canvas */}
      <div 
        ref={(node) => {
          drop(node);
          canvasRef.current = node;
        }}
        className="flex-1 relative bg-grid-pattern overflow-auto cursor-crosshair"
        style={{ 
          backgroundImage: settings.showGrid ? 'radial-gradient(circle, #e2e8f0 1px, transparent 1px)' : 'none',
          backgroundSize: '20px 20px'
        }}
        onMouseMove={handleMouseMove}
        onClick={handleCanvasClick}
      >
        {workflowItems.length === 0 && !showTemplates ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <Card className="p-8 text-center">
              <CardContent>
                <Plus className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
                <h3 className="text-lg font-medium mb-2">Build Your Workflow</h3>
                <p className="text-muted-foreground mb-4">
                  Drag components from the sidebar or choose from templates
                </p>
                <div className="flex gap-2 justify-center">
                  <Button variant="outline" onClick={() => setShowTemplates(true)}>
                    <Layers className="h-4 w-4 mr-2" />
                    Browse Templates
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        ) : (
          <>
            {/* Render connections */}
            <svg className="absolute inset-0 pointer-events-none z-10" style={{ width: '100%', height: '100%' }}>
              {connections.map((connection, index) => {
                const fromItem = workflowItems.find(item => item.id === connection.from);
                const toItem = workflowItems.find(item => item.id === connection.to);
                
                if (!fromItem || !toItem) return null;
                
                return (
                  <WorkflowConnection
                    key={index}
                    id={`connection-${index}`}
                    sourceX={fromItem.position.x + 200}
                    sourceY={fromItem.position.y + 40}
                    targetX={toItem.position.x}
                    targetY={toItem.position.y + 40}
                  />
                );
              })}
              
              {/* Temporary connection line while connecting */}
              {isConnecting && connectionStart && (
                <WorkflowConnection
                  id="temp-connection"
                  sourceX={(workflowItems.find(item => item.id === connectionStart)?.position.x ?? 0) + 200}
                  sourceY={(workflowItems.find(item => item.id === connectionStart)?.position.y ?? 0) + 40}
                  targetX={mousePosition.x}
                  targetY={mousePosition.y}
                />
              )}
            </svg>

            {/* Render workflow nodes */}
            {workflowItems.map((item) => (
              <WorkflowNode
                key={item.id}
                item={item}
                isSelected={selectedItem === item.id}
                isConnecting={isConnecting}
                onSelect={() => setSelectedItem(item.id)}
                onPositionChange={updateItemPosition}
                onDataChange={updateItemData}
                onDelete={deleteItem}
                onStartConnection={startConnection}
                onEndConnection={endConnection}
              />
            ))}
          </>
        )}
      </div>

      {/* Dialogs */}
      <WorkflowHistoryDialog
        open={showHistory}
        onOpenChange={setShowHistory}
        workflowId={workflowId}
        onRestore={handleRestore}
      />

      <WorkflowSettingsDialog
        open={showSettings}
        onOpenChange={(open) => {
          setShowSettings(open);
          if (!open) {
            // Reload settings when dialog closes
            setSettings(WorkflowStorageService.getSettings());
          }
        }}
      />

      <WorkflowExecutionDialog
        open={showExecution}
        onOpenChange={setShowExecution}
        items={workflowItems}
        connections={connections}
        onExecutionComplete={handleExecutionComplete}
      />
    </div>
  );
};
