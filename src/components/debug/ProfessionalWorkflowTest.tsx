import React, { useState } from 'react';
import ProfessionalWorkflowCanvas, { WorkflowNode, WorkflowConnection } from '@/components/workflow/ProfessionalWorkflowCanvas';

const ProfessionalWorkflowTest: React.FC = () => {
  const [nodes, setNodes] = useState<WorkflowNode[]>([
    {
      id: 'node-1',
      type: 'trigger',
      name: 'Form Submitted',
      position: { x: 100, y: 100 },
      size: { width: 200, height: 100 },
      data: { trigger: 'form_submit' }
    },
    {
      id: 'node-2',
      type: 'condition',
      name: 'Check Email Valid',
      position: { x: 400, y: 100 },
      size: { width: 200, height: 100 },
      data: { field: 'email', operator: 'is_valid' }
    },
    {
      id: 'node-3',
      type: 'action',
      name: 'Send Welcome Email',
      position: { x: 700, y: 50 },
      size: { width: 200, height: 100 },
      data: { action: 'send_email', template: 'welcome' }
    },
    {
      id: 'node-4',
      type: 'action',
      name: 'Log Error',
      position: { x: 700, y: 200 },
      size: { width: 200, height: 100 },
      data: { action: 'log', level: 'error' }
    }
  ]);

  const [connections, setConnections] = useState<WorkflowConnection[]>([
    {
      id: 'conn-1',
      from: 'node-1',
      to: 'node-2',
      fromPort: 'output',
      toPort: 'input'
    },
    {
      id: 'conn-2',
      from: 'node-2',
      to: 'node-3',
      fromPort: 'true',
      toPort: 'input'
    },
    {
      id: 'conn-3',
      from: 'node-2',
      to: 'node-4',
      fromPort: 'false',
      toPort: 'input'
    }
  ]);

  const handleSave = () => {
    console.log('Saving workflow...', { nodes, connections });
    alert('Workflow saved! Check console for details.');
  };

  const handleExecute = () => {
    console.log('Executing workflow...', { nodes, connections });
    alert('Workflow execution started! Check console for details.');
  };

  return (
    <div className="h-screen bg-gray-100">
      <div className="h-full">
        <ProfessionalWorkflowCanvas
          nodes={nodes}
          connections={connections}
          onNodesChange={setNodes}
          onConnectionsChange={setConnections}
          onSave={handleSave}
          onExecute={handleExecute}
        />
      </div>
      
      {/* Debug info */}
      <div className="absolute bottom-4 left-4 bg-white p-4 rounded-lg shadow-lg max-w-sm">
        <h3 className="font-semibold mb-2">Debug Info</h3>
        <div className="text-sm space-y-1">
          <p><strong>Nodes:</strong> {nodes.length}</p>
          <p><strong>Connections:</strong> {connections.length}</p>
          <div className="mt-2">
            <p><strong>Instructions:</strong></p>
            <ul className="text-xs mt-1 space-y-1">
              <li>• Drag nodes to move them</li>
              <li>• Click empty space to pan</li>
              <li>• Use zoom controls in toolbar</li>
              <li>• Drag from green dots to create connections</li>
              <li>• Click blue dots to receive connections</li>
              <li>• Press Delete to remove selected nodes</li>
              <li>• Ctrl+Click to multi-select</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ProfessionalWorkflowTest;
