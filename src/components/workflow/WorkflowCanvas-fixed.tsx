import React, { useCallback, useState, useRef, useEffect } from 'react';
import { useDrop } from 'react-dnd';
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Plus, Play, Save, History, Settings, Layers, Trash, RotateCcw, ZoomIn, ZoomOut, Move } from 'lucide-react';
import { WorkflowNode } from './WorkflowNode';
import { WorkflowConnection } from './WorkflowConnection';
import { WorkflowTemplates, workflowTemplates } from './WorkflowTemplates';
import { WorkflowSidebar } from './WorkflowSidebar';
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

interface CanvasState {
  zoom: number;
  pan: { x: number; y: number };
  isDragging: boolean;
  dragStart: { x: number; y: number };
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
  
  // State management
  const [connections, setConnections] = useState<Connection[]>([]);
  const [selectedItem, setSelectedItem] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [connectionStart, setConnectionStart] = useState<string | null>(null);
  const [mousePosition, setMousePosition] = useState({ x: 0, y: 0 });
  const [showHistory, setShowHistory] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showExecution, setShowExecution] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [workflowId, setWorkflowId] = useState<string | null>(null);
  const [settings, setSettings] = useState(WorkflowStorageService.getSettings());
  
  // Canvas state for zoom/pan
  const [canvasState, setCanvasState] = useState<CanvasState>({
    zoom: 1.0,
    pan: { x: 0, y: 0 },
    isDragging: false,
    dragStart: { x: 0, y: 0 }
  });
  
  const canvasRef = useRef<HTMLDivElement>(null);

  // Debug logging
  console.log('🎨 WorkflowCanvas render:', {
    workflowItemsCount: workflowItems.length,
    connectionsCount: connections.length,
    canvasState
  });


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

  // Drop functionality for sidebar elements
  const [{ isOver }, drop] = useDrop({
    accept: ['CONDITION', 'ACTION', 'NOTIFICATION', 'TRIGGER', 'BRANCH', 'LOOP'],
    drop: (item: any, monitor) => {
      const offset = monitor.getClientOffset();
      const canvasRect = canvasRef.current?.getBoundingClientRect();
      
      if (offset && canvasRect) {
        const position = {
          x: (offset.x - canvasRect.left - canvasState.pan.x) / canvasState.zoom,
          y: (offset.y - canvasRect.top - canvasState.pan.y) / canvasState.zoom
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
        
        toast({
          title: "Node Added",
          description: `${item.name} node added to workflow`,
        });
      }
    },
    collect: (monitor) => ({
      isOver: !!monitor.isOver(),
    }),
  });

  // Canvas event handlers
  const handleCanvasMouseDown = (e: React.MouseEvent) => {
    if (e.button === 1 || (e.button === 0 && e.altKey)) { // Middle click or Alt+Left click
      e.preventDefault();
      setCanvasState(prev => ({
        ...prev,
        isDragging: true,
        dragStart: { x: e.clientX - prev.pan.x, y: e.clientY - prev.pan.y }
      }));
    }
  };

  const handleCanvasMouseMove = (e: React.MouseEvent) => {
    setMousePosition({ x: e.clientX, y: e.clientY });
    
    if (canvasState.isDragging) {
      setCanvasState(prev => ({
        ...prev,
        pan: {
          x: e.clientX - prev.dragStart.x,
          y: e.clientY - prev.dragStart.y
        }
      }));
    }
  };

  const handleCanvasMouseUp = () => {
    setCanvasState(prev => ({ ...prev, isDragging: false }));
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey) {
      e.preventDefault();
      const zoomFactor = e.deltaY > 0 ? 0.9 : 1.1;
      setCanvasState(prev => ({
        ...prev,
        zoom: Math.min(Math.max(prev.zoom * zoomFactor, 0.1), 3.0)
      }));
    }
  };

  // Node management functions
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
    if (selectedItem === id) {
      setSelectedItem(null);
    }
  }, [setWorkflowItems, selectedItem]);

  // Connection management
  const startConnection = useCallback((nodeId: string) => {
    setIsConnecting(true);
    setConnectionStart(nodeId);
  }, []);

  const endConnection = useCallback((nodeId: string) => {
    if (connectionStart && connectionStart !== nodeId) {
      const newConnection = { from: connectionStart, to: nodeId };
      setConnections(prev => [...prev, newConnection]);
      
      toast({
        title: "Nodes Connected",
        description: "Successfully connected workflow nodes",
      });
    }
    setIsConnecting(false);
    setConnectionStart(null);
  }, [connectionStart, toast]);

  // Template handling
  const handleTemplateSelect = useCallback((template: any) => {
    setWorkflowItems(template.nodes);
    setConnections(template.connections);
    setShowTemplates(false);
    
    toast({
      title: "Template Applied",
      description: `Applied ${template.name} template`,
    });
  }, [setWorkflowItems]);

  // Execution handling
  const handleExecute = useCallback(() => {
    if (workflowItems.length === 0) {
      toast({
        title: "Nothing to Execute",
        description: "Add some nodes to your workflow first",
        variant: "destructive"
      });
      return;
    }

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
    onExecute();
  }, [workflowItems, onExecute, toast]);

  return (
    <div className="h-full flex">
      {/* Workflow Sidebar */}
      <div className="w-80 border-r border-gray-200 bg-white shadow-sm">
        <WorkflowSidebar />
      </div>
      
      {/* Main Canvas Area */}
      <div className="flex-1 flex flex-col">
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
                <WorkflowTemplates onSelectTemplate={handleTemplateSelect} onClose={() => setShowTemplates(false)} />
              </DialogContent>
            </Dialog>

            <Button variant="outline" size="sm" onClick={() => setShowHistory(true)}>
              <History className="h-4 w-4 mr-2" />
              History
            </Button>

            <Button variant="outline" size="sm" onClick={() => setShowSettings(true)}>
              <Settings className="h-4 w-4 mr-2" />
              Settings
            </Button>

            <Button variant="outline" size="sm" onClick={onSave}>
              <Save className="h-4 w-4 mr-2" />
              Save
            </Button>

            <Button 
              variant="default" 
              size="sm" 
              onClick={handleExecute}
              disabled={isExecuting}
            >
              <Play className="h-4 w-4 mr-2" />
              {isExecuting ? 'Running...' : 'Execute'}
            </Button>
          </div>
        </div>

        {/* Canvas Container */}
        <div 
          ref={(node) => {
            drop(node);
            canvasRef.current = node;
          }}
          className="flex-1 relative bg-gray-50 overflow-hidden select-none"
          style={{ 
            backgroundImage: settings.showGrid ? 'radial-gradient(circle, #e2e8f0 1px, transparent 1px)' : 'none',
            backgroundSize: '20px 20px',
            cursor: canvasState.isDragging ? 'grabbing' : (isOver ? 'copy' : 'grab'),
            backgroundColor: isOver ? '#f0f9ff' : 'rgb(249 250 251)'
          }}
          onMouseDown={handleCanvasMouseDown}
          onMouseMove={handleCanvasMouseMove}
          onMouseUp={handleCanvasMouseUp}
          onWheel={handleWheel}
        >
          {/* Canvas Controls */}
          <div className="absolute top-4 right-4 z-50 flex flex-col gap-2">
            <div className="bg-white border rounded-lg shadow-lg p-2 flex gap-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setCanvasState(prev => ({ 
                  ...prev, 
                  zoom: Math.min(prev.zoom + 0.1, 3.0) 
                }))}
                title="Zoom In"
              >
                <ZoomIn className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setCanvasState(prev => ({ 
                  ...prev, 
                  zoom: Math.max(prev.zoom - 0.1, 0.1) 
                }))}
                title="Zoom Out"
              >
                <ZoomOut className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setCanvasState({ 
                  zoom: 1.0, 
                  pan: { x: 0, y: 0 }, 
                  isDragging: false, 
                  dragStart: { x: 0, y: 0 } 
                })}
                title="Reset View"
              >
                <Move className="h-4 w-4" />
              </Button>
            </div>
            <div className="bg-white border rounded px-2 py-1 text-xs font-mono">
              {Math.round(canvasState.zoom * 100)}%
            </div>
          </div>

          {/* Help Instructions */}
          <div className="absolute bottom-4 left-4 z-50 bg-white/90 backdrop-blur-sm border rounded-lg p-3 text-xs text-gray-600">
            <div><strong>Controls:</strong></div>
            <div>• Ctrl + Scroll: Zoom</div>
            <div>• Alt + Drag: Pan canvas</div>
            <div>• Middle mouse: Pan</div>
            <div>• Click node ports to connect</div>
          </div>

          {/* Canvas Content */}
          <div
            style={{
              transform: `translate(${canvasState.pan.x}px, ${canvasState.pan.y}px) scale(${canvasState.zoom})`,
              transformOrigin: '0 0',
              width: '100%',
              height: '100%',
              position: 'relative',
              minWidth: '1200px',
              minHeight: '800px'
            }}
          >
            {workflowItems.length === 0 ? (
              <div className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2">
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
                {/* SVG Connections */}
                <svg
                  className="absolute inset-0 pointer-events-none z-10"
                  style={{ width: '100%', height: '100%' }}
                >
                  {connections.map((connection, index) => {
                    const fromItem = workflowItems.find(item => item.id === connection.from);
                    const toItem = workflowItems.find(item => item.id === connection.to);
                    
                    if (!fromItem || !toItem) return null;
                    
                    const fromX = fromItem.position.x + 200;
                    const fromY = fromItem.position.y + 50;
                    const toX = toItem.position.x;
                    const toY = toItem.position.y + 50;
                    const midX = (fromX + toX) / 2;
                    
                    return (
                      <g key={`connection-${index}`}>
                        <path
                          d={`M ${fromX} ${fromY} C ${midX} ${fromY}, ${midX} ${toY}, ${toX} ${toY}`}
                          stroke="#3b82f6"
                          strokeWidth="2"
                          fill="none"
                        />
                        <polygon
                          points={`${toX},${toY} ${toX-8},${toY-4} ${toX-8},${toY+4}`}
                          fill="#3b82f6"
                        />
                        <path
                          d={`M ${fromX} ${fromY} C ${midX} ${fromY}, ${midX} ${toY}, ${toX} ${toY}`}
                          stroke="transparent"
                          strokeWidth="10"
                          fill="none"
                          className="cursor-pointer hover:stroke-red-300 pointer-events-auto"
                          onClick={(e) => {
                            e.stopPropagation();
                            setConnections(prev => prev.filter((_, i) => i !== index));
                          }}
                        />
                      </g>
                    );
                  })}
                </svg>

                {/* Workflow Nodes */}
                {workflowItems.map((item) => {
                  if (!item || !item.id || !item.position) return null;
                  
                  return (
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
                  );
                })}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Dialogs */}
      <WorkflowHistoryDialog
        open={showHistory}
        onOpenChange={setShowHistory}
        workflowId={workflowId}
        onRestore={(workflow) => {
          setWorkflowItems(workflow.items || []);
          setConnections(workflow.connections || []);
          setWorkflowId(workflow.id);
          setSelectedItem(null);
        }}
      />

      <WorkflowSettingsDialog
        open={showSettings}
        onOpenChange={(open) => {
          setShowSettings(open);
          if (!open) {
            setSettings(WorkflowStorageService.getSettings());
          }
        }}
      />

      <WorkflowExecutionDialog
        open={showExecution}
        onOpenChange={setShowExecution}
        items={workflowItems}
        connections={connections}
        onExecutionComplete={() => {
          setShowExecution(false);
          toast({
            title: "Execution Complete",
            description: "Workflow executed successfully",
          });
        }}
      />
    </div>
  );
};

export default WorkflowCanvas;
