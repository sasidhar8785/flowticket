import React, { useCallback, useState, useRef, useEffect, useMemo } from 'react';
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ZoomIn, ZoomOut, Move, Square, Circle, Plus, Save, Play, Trash2, RotateCcw, Zap, GitBranch, Settings2, Flag } from 'lucide-react';

const NODE_ICONS: Record<string, React.ComponentType<{ className?: string }>> = { trigger: Zap, condition: GitBranch, action: Settings2, end: Flag };

export interface WorkflowNode {
  id: string;
  type: string;
  name: string;
  position: { x: number; y: number };
  size: { width: number; height: number };
  data: Record<string, any>;
}

export interface WorkflowConnection {
  id: string;
  from: string;
  to: string;
  fromPort: string;
  toPort: string;
}

interface ProfessionalWorkflowCanvasProps {
  nodes: WorkflowNode[];
  connections: WorkflowConnection[];
  onNodesChange: (nodes: WorkflowNode[] | ((prev: WorkflowNode[]) => WorkflowNode[])) => void;
  onConnectionsChange: (connections: WorkflowConnection[] | ((prev: WorkflowConnection[]) => WorkflowConnection[])) => void;
  onSave?: () => void;
  onExecute?: () => void;
  /** Called whenever the selection changes (ids of the selected nodes). */
  onSelectionChange?: (ids: string[]) => void;
}

const ProfessionalWorkflowCanvas: React.FC<ProfessionalWorkflowCanvasProps> = ({
  nodes,
  connections,
  onNodesChange,
  onConnectionsChange,
  onSave,
  onExecute,
  onSelectionChange
}) => {
  const canvasRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  
  // Canvas state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [selectedNodes, setSelectedNodes] = useState<Set<string>>(new Set());
  const [dragState, setDragState] = useState<{
    isDragging: boolean;
    dragType: 'node' | 'canvas' | 'connection';
    startPos: { x: number; y: number };
    currentPos: { x: number; y: number };
    nodeId?: string;
    connectionStart?: { nodeId: string; port: string };
  } | null>(null);
  
  // Temporary connection line for drawing
  const [tempConnection, setTempConnection] = useState<{
    from: { x: number; y: number };
    to: { x: number; y: number };
  } | null>(null);

  // Node types configuration
  const nodeTypes = {
    trigger: { color: '#10b981', ports: { out: ['output'] } },
    condition: { color: '#f59e0b', ports: { in: ['input'], out: ['true', 'false'] } },
    action: { color: '#3b82f6', ports: { in: ['input'], out: ['output'] } },
    end: { color: '#ef4444', ports: { in: ['input'] } }
  };

  // Canvas utilities
  const screenToCanvas = useCallback((screenX: number, screenY: number) => {
    if (!canvasRef.current) return { x: 0, y: 0 };
    const rect = canvasRef.current.getBoundingClientRect();
    return {
      x: (screenX - rect.left - pan.x) / zoom,
      y: (screenY - rect.top - pan.y) / zoom
    };
  }, [zoom, pan]);

  const canvasToScreen = useCallback((canvasX: number, canvasY: number) => {
    if (!canvasRef.current) return { x: 0, y: 0 };
    const rect = canvasRef.current.getBoundingClientRect();
    return {
      x: canvasX * zoom + pan.x + rect.left,
      y: canvasY * zoom + pan.y + rect.top
    };
  }, [zoom, pan]);

  // Zoom controls
  const handleZoomIn = () => setZoom(prev => Math.min(prev * 1.2, 3));
  const handleZoomOut = () => setZoom(prev => Math.max(prev / 1.2, 0.1));
  const handleResetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Node creation
  const createNode = useCallback((type: keyof typeof nodeTypes, position: { x: number; y: number }) => {
    const newNode: WorkflowNode = {
      id: `node-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      type,
      name: type === 'trigger' ? 'Trigger' : type === 'condition' ? 'Condition' : type === 'action' ? 'Action' : 'End',
      position,
      size: { width: 200, height: 100 },
      data: { config: type === 'trigger' ? { triggerType: 'ticket_created' } : type === 'condition' ? { conditionType: 'field_comparison', field: 'priority', operator: 'equals', value: '' } : type === 'action' ? { actionType: 'add_comment', config: { commentType: 'internal' } } : {} }
    };
    // spread new nodes out so they do not stack
    newNode.position = nodes.length
      ? { x: Math.max(...nodes.map((n) => n.position.x + n.size.width)) + 80, y: 120 + (nodes.filter((n) => n.position.x > 0).length % 3) * 20 }
      : position;
    onNodesChange([...nodes, newNode]);
  }, [nodes, onNodesChange]);

  // Mouse event handlers
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    const canvasPos = screenToCanvas(e.clientX, e.clientY);
    
    // Check if clicking on a node
    const clickedNode = nodes.find(node => 
      canvasPos.x >= node.position.x && 
      canvasPos.x <= node.position.x + node.size.width &&
      canvasPos.y >= node.position.y && 
      canvasPos.y <= node.position.y + node.size.height
    );

    if (clickedNode) {
      // Start node drag
      setDragState({
        isDragging: true,
        dragType: 'node',
        startPos: canvasPos,
        currentPos: canvasPos,
        nodeId: clickedNode.id
      });
      
      // Select node
      if (!e.ctrlKey && !e.metaKey) {
        setSelectedNodes(new Set([clickedNode.id]));
      } else {
        setSelectedNodes(prev => {
          const newSet = new Set(prev);
          if (newSet.has(clickedNode.id)) {
            newSet.delete(clickedNode.id);
          } else {
            newSet.add(clickedNode.id);
          }
          return newSet;
        });
      }
    } else {
      // Start canvas pan
      setDragState({
        isDragging: true,
        dragType: 'canvas',
        startPos: { x: e.clientX, y: e.clientY },
        currentPos: { x: e.clientX, y: e.clientY }
      });
      setSelectedNodes(new Set());
    }
  }, [nodes, screenToCanvas]);

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (!dragState) return;

    const currentPos = dragState.dragType === 'canvas' 
      ? { x: e.clientX, y: e.clientY }
      : screenToCanvas(e.clientX, e.clientY);

    setDragState(prev => prev ? { ...prev, currentPos } : null);

    if (dragState.dragType === 'node' && dragState.nodeId) {
      // Update node position
      const deltaX = currentPos.x - dragState.startPos.x;
      const deltaY = currentPos.y - dragState.startPos.y;
      
      onNodesChange(prev => prev.map(node => 
        selectedNodes.has(node.id) ? {
          ...node,
          position: {
            x: node.position.x + deltaX,
            y: node.position.y + deltaY
          }
        } : node
      ));
      
      setDragState(prev => prev ? { ...prev, startPos: currentPos } : null);
    } else if (dragState.dragType === 'canvas') {
      // Update canvas pan
      const deltaX = currentPos.x - dragState.startPos.x;
      const deltaY = currentPos.y - dragState.startPos.y;
      
      setPan(prev => ({
        x: prev.x + deltaX,
        y: prev.y + deltaY
      }));
      
      setDragState(prev => prev ? { ...prev, startPos: currentPos } : null);
    }
  }, [dragState, selectedNodes, onNodesChange, screenToCanvas]);

  const handleMouseUp = useCallback(() => {
    setDragState(null);
    setTempConnection(null);
  }, []);

  // Connection handling
  const startConnection = useCallback((nodeId: string, port: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const canvasPos = screenToCanvas(e.clientX, e.clientY);
    
    setDragState({
      isDragging: true,
      dragType: 'connection',
      startPos: canvasPos,
      currentPos: canvasPos,
      connectionStart: { nodeId, port }
    });
    
    setTempConnection({
      from: canvasPos,
      to: canvasPos
    });
  }, [screenToCanvas]);

  const completeConnection = useCallback((targetNodeId: string, targetPort: string, e: React.MouseEvent) => {
    e.stopPropagation();
    
    if (dragState?.dragType === 'connection' && dragState.connectionStart && dragState.connectionStart.nodeId !== targetNodeId && !connections.some((c) => c.from === dragState.connectionStart!.nodeId && c.to === targetNodeId && c.fromPort === dragState.connectionStart!.port)) {
      const newConnection: WorkflowConnection = {
        id: `conn-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        from: dragState.connectionStart.nodeId,
        to: targetNodeId,
        fromPort: dragState.connectionStart.port,
        toPort: targetPort
      };
      
      onConnectionsChange([...connections, newConnection]);
    }
    
    setDragState(null);
    setTempConnection(null);
  }, [dragState, connections, onConnectionsChange]);

  // Connection line calculation
  const getConnectionPath = useCallback((connection: WorkflowConnection) => {
    const fromNode = nodes.find(n => n.id === connection.from);
    const toNode = nodes.find(n => n.id === connection.to);
    
    if (!fromNode || !toNode) return '';
    
    const fromX = fromNode.position.x + fromNode.size.width;
    const fromY = fromNode.position.y + fromNode.size.height / 2;
    const toX = toNode.position.x;
    const toY = toNode.position.y + toNode.size.height / 2;
    
    const midX = (fromX + toX) / 2;
    
    return `M ${fromX} ${fromY} C ${midX} ${fromY} ${midX} ${toY} ${toX} ${toY}`;
  }, [nodes]);

  useEffect(() => { onSelectionChange?.(Array.from(selectedNodes)); }, [selectedNodes]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // typing in a settings field must never delete the selected node
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable || el.closest?.('[role="dialog"], [role="listbox"]'))) return;
      if (e.key === 'Escape') { setDragState(null); setTempConnection(null); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        // Delete selected nodes
        const nodesToDelete = Array.from(selectedNodes);
        if (nodesToDelete.length > 0) {
          onNodesChange(prev => prev.filter(node => !selectedNodes.has(node.id)));
          onConnectionsChange(prev => prev.filter(conn => 
            !nodesToDelete.includes(conn.from) && !nodesToDelete.includes(conn.to)
          ));
          setSelectedNodes(new Set());
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedNodes, onNodesChange, onConnectionsChange]);

  // Mouse event listeners
  useEffect(() => {
    const handleGlobalMouseMove = (e: MouseEvent) => {
      if (dragState?.dragType === 'connection' && tempConnection) {
        const canvasPos = screenToCanvas(e.clientX, e.clientY);
        setTempConnection(prev => prev ? { ...prev, to: canvasPos } : null);
      }
    };

    const handleGlobalMouseUp = () => {
      // a connection stays pending after the button is released: finish it by releasing on, or clicking, an input
      // dot; releasing on empty canvas or pressing Escape cancels it
      if (dragState?.dragType === 'connection') return;
      setDragState(null);
      setTempConnection(null);
    };

    if (dragState) {
      window.addEventListener('mousemove', handleGlobalMouseMove);
      window.addEventListener('mouseup', handleGlobalMouseUp);
    }

    return () => {
      window.removeEventListener('mousemove', handleGlobalMouseMove);
      window.removeEventListener('mouseup', handleGlobalMouseUp);
    };
  }, [dragState, tempConnection, screenToCanvas]);

  return (
    <div className="h-full flex flex-col bg-muted/30">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-4 bg-card border-b shadow-sm">
        <div className="flex items-center space-x-2">
          <h2 className="text-lg font-semibold">Workflow Designer</h2>
        </div>
        
        <div className="flex flex-wrap items-center gap-2">
          {/* Node creation buttons */}
          {Object.entries(nodeTypes).map(([type, config]) => (
            <Button
              key={type}
              variant="outline"
              size="sm"
              onClick={() => createNode(type as keyof typeof nodeTypes, { x: 100, y: 100 })}
              className="flex min-h-[44px] items-center space-x-1"
              aria-label={`Add ${type} step`}
            >
              {React.createElement(NODE_ICONS[type] || Settings2, { className: 'h-4 w-4' })}
              <span className="capitalize">{type}</span>
            </Button>
          ))}
          
          <div className="h-6 border-l border-border mx-2" />
          
          {/* Zoom controls */}
          <Button variant="outline" size="sm" onClick={handleZoomOut}>
            <ZoomOut className="w-4 h-4" />
          </Button>
          <span className="text-sm font-mono bg-muted px-2 py-1 rounded">
            {Math.round(zoom * 100)}%
          </span>
          <Button variant="outline" size="sm" onClick={handleZoomIn}>
            <ZoomIn className="w-4 h-4" />
          </Button>
          <Button variant="outline" size="sm" onClick={handleResetView}>
            <Move className="w-4 h-4" />
          </Button>
          
          <div className="h-6 border-l border-border mx-2" />
          
          {/* Action buttons */}
          {onSave && (
            <Button onClick={onSave} size="sm" className="bg-blue-600 hover:bg-blue-700">
              <Save className="w-4 h-4 mr-1" />
              Save
            </Button>
          )}
          {onExecute && (
            <Button onClick={onExecute} size="sm" className="bg-green-600 hover:bg-green-700">
              <Play className="w-4 h-4 mr-1" />
              Run
            </Button>
          )}
        </div>
      </div>

      {/* Canvas */}
      <div 
        ref={canvasRef}
        className="flex-1 relative overflow-hidden cursor-grab active:cursor-grabbing"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        style={{ transform: `scale(${zoom}) translate(${pan.x}px, ${pan.y}px)` }}
      >
        {/* Grid background */}
        <div 
          className="absolute inset-0 opacity-20"
          style={{
            backgroundImage: `
              linear-gradient(rgba(0,0,0,0.1) 1px, transparent 1px),
              linear-gradient(90deg, rgba(0,0,0,0.1) 1px, transparent 1px)
            `,
            backgroundSize: `${20 * zoom}px ${20 * zoom}px`,
            backgroundPosition: `${pan.x}px ${pan.y}px`
          }}
        />

        {/* SVG for connections */}
        <svg
          ref={svgRef}
          className="absolute inset-0 w-full h-full pointer-events-none"
          style={{ zIndex: 1 }}
        >
          {/* Render connections */}
          {connections.map(connection => (
            <path
              key={connection.id}
              d={getConnectionPath(connection)}
              stroke="#3b82f6"
              strokeWidth="2"
              fill="none"
              className="drop-shadow-sm"
            />
          ))}
          
          {/* Temporary connection line */}
          {tempConnection && (
            <path
              d={`M ${tempConnection.from.x} ${tempConnection.from.y} L ${tempConnection.to.x} ${tempConnection.to.y}`}
              stroke="#6b7280"
              strokeWidth="2"
              strokeDasharray="5,5"
              fill="none"
            />
          )}
        </svg>

        {/* Render nodes */}
        {nodes.map(node => (
          <WorkflowNodeComponent
            key={node.id}
            node={node}
            isSelected={selectedNodes.has(node.id)}
            nodeConfig={nodeTypes[node.type as keyof typeof nodeTypes]}
            onConnectionStart={startConnection}
            onConnectionEnd={completeConnection}
          />
        ))}
      </div>

      {/* Status bar */}
      <div className="flex items-center justify-between p-2 bg-muted border-t text-sm text-muted-foreground">
        <div className="flex items-center space-x-4">
          <span>Nodes: {nodes.length}</span>
          <span>Connections: {connections.length}</span>
          <span>Selected: {selectedNodes.size}</span>
        </div>
        <div className="flex items-center space-x-2">
          <span>Zoom: {Math.round(zoom * 100)}%</span>
          <span>Pan: ({Math.round(pan.x)}, {Math.round(pan.y)})</span>
        </div>
      </div>
    </div>
  );
};

// Individual node component
interface WorkflowNodeComponentProps {
  node: WorkflowNode;
  isSelected: boolean;
  nodeConfig: any;
  onConnectionStart: (nodeId: string, port: string, e: React.MouseEvent) => void;
  onConnectionEnd: (nodeId: string, port: string, e: React.MouseEvent) => void;
}

const WorkflowNodeComponent: React.FC<WorkflowNodeComponentProps> = ({
  node,
  isSelected,
  nodeConfig,
  onConnectionStart,
  onConnectionEnd
}) => {
  return (
    <div
      className={`absolute select-none ${isSelected ? 'ring-2 ring-blue-500' : ''}`}
      style={{
        left: node.position.x,
        top: node.position.y,
        width: node.size.width,
        height: node.size.height,
        zIndex: isSelected ? 10 : 5
      }}
    >
      <Card className="h-full shadow-lg hover:shadow-xl transition-shadow">
        <div 
          className="h-full p-4 rounded-lg border-2 cursor-move"
          style={{ borderColor: nodeConfig?.color || '#6b7280' }}
        >
          <div className="flex items-center space-x-2 mb-2">
            {React.createElement(NODE_ICONS[node.type] || Settings2, { className: 'h-5 w-5 shrink-0' })}
            <h3 className="font-semibold text-sm truncate">{node.name}</h3>
          </div>
          
          <Badge 
            variant="secondary" 
            className="text-xs"
            style={{ backgroundColor: `${nodeConfig?.color}20` }}
          >
            {node.type}
          </Badge>
          {node.data?.summary && <p className="mt-2 truncate text-xs text-muted-foreground">{node.data.summary}</p>}
          
          {/* Connection ports */}
          {nodeConfig?.ports?.in && (
            <div className="absolute -left-2 top-1/2 transform -translate-y-1/2">
              {nodeConfig.ports.in.map((port: string) => (
                <div
                  key={port}
                  className="w-5 h-5 bg-blue-500 rounded-full border-2 border-white cursor-pointer hover:bg-blue-600"
                  onClick={(e) => onConnectionEnd(node.id, port, e)}
                  onMouseUp={(e) => onConnectionEnd(node.id, port, e)}
                  role="button"
                  aria-label={`Connect to ${node.name}`}
                  title={`Input: ${port}`}
                />
              ))}
            </div>
          )}
          
          {nodeConfig?.ports?.out && (
            <div className="absolute -right-2 top-1/2 transform -translate-y-1/2">
              {nodeConfig.ports.out.map((port: string, index: number) => (
                <div
                  key={port}
                  className="w-5 h-5 bg-green-500 rounded-full border-2 border-white cursor-pointer hover:bg-green-600"
                  style={{ top: `${index * 24}px` }}
                  onMouseDown={(e) => onConnectionStart(node.id, port, e)}
                  onMouseUp={(e) => e.stopPropagation()}
                  role="button"
                  aria-label={`Connect from ${node.name} (${port})`}
                  title={`Output: ${port}`}
                />
              ))}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
};

export default ProfessionalWorkflowCanvas;
