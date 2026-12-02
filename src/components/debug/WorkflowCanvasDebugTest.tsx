import React, { useState } from 'react';

interface TestNode {
  id: string;
  name: string;
  type: string;
  position: { x: number; y: number };
}

const WorkflowCanvasDebugTest: React.FC = () => {
  const [testData] = useState<TestNode[]>([
    { id: 'test-1', name: 'Node 1', type: 'trigger', position: { x: 50, y: 100 } },
    { id: 'test-2', name: 'Node 2', type: 'condition', position: { x: 300, y: 100 } },
    { id: 'test-3', name: 'Node 3', type: 'action', position: { x: 550, y: 100 } },
    { id: 'test-4', name: 'Node 4', type: 'action', position: { x: 800, y: 100 } }
  ]);

  console.log('🧪 DEBUG TEST: Rendering hardcoded test data:', testData);

  return (
    <div className="p-4 sm:p-8">
      <h1 className="text-2xl font-bold mb-4">Workflow Canvas Debug Test</h1>
      <p className="mb-4">This test uses hardcoded data to isolate React rendering issues.</p>
      
      <div className="relative w-full h-96 overflow-auto border-2 border-gray-300 bg-gray-50 mb-4">
        {testData.map((node, index) => {
          console.log(`🧪 Mapping test node ${index}: ${node.id}`);
          return (
            <div
              key={node.id}
              className="absolute bg-white border-2 border-blue-500 rounded-lg p-4 shadow-lg"
              style={{
                left: node.position.x,
                top: node.position.y,
                width: '180px',
                height: '80px'
              }}
            >
              <h3 className="font-semibold text-sm">{node.name}</h3>
              <p className="text-xs text-gray-600">Type: {node.type}</p>
              <p className="text-xs text-gray-600">ID: {node.id}</p>
            </div>
          );
        })}
      </div>
      
      <div className="bg-gray-100 p-4 rounded">
        <h3 className="font-semibold mb-2">Debug Info:</h3>
        <p>Hardcoded nodes: {testData.length}</p>
        <p>Node IDs: {testData.map(n => n.id).join(', ')}</p>
        <p>All unique IDs: {[...new Set(testData.map(n => n.id))].length === testData.length ? 'Yes' : 'No'}</p>
      </div>
    </div>
  );
};

export default WorkflowCanvasDebugTest;
