import React, { useState, useEffect } from 'react';
import { Handle, Position, NodeProps } from 'reactflow';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Share2, Settings, Trash2 } from 'lucide-react';

interface ParallelNodeData {
  label: string;
  config: {
    branches: number;
    waitForAll?: boolean;
    timeoutSeconds?: number;
    description?: string;
  };
  onEdit?: (nodeId: string, config: any) => void;
  onDelete?: (nodeId: string) => void;
}

const ParallelNode: React.FC<NodeProps<ParallelNodeData>> = ({ id, data, selected }) => {
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  
  // Normalize config - handle both DB and component formats
  const normalizeConfig = (rawConfig: any) => {
    if (!rawConfig) {
      return { branches: 2, waitForAll: true, description: '' };
    }
    return {
      branches: rawConfig.branches || 2,
      waitForAll: rawConfig.waitForAll !== false, // default true
      timeoutSeconds: rawConfig.timeoutSeconds,
      description: rawConfig.description || '',
    };
  };
  
  const [config, setConfig] = useState(() => normalizeConfig(data.config));

  // Update config when data changes
  useEffect(() => {
    setConfig(normalizeConfig(data.config));
  }, [data.config]);

  const handleSave = () => {
    if (data.onEdit) {
      data.onEdit(id, config);
    }
    setIsConfigOpen(false);
  };

  const handleDelete = () => {
    if (data.onDelete) {
      data.onDelete(id);
    }
  };

  const renderOutputHandles = () => {
    const handles = [];
    const branches = Math.min(config.branches || 2, 5); // Max 5 branches for UI
    
    for (let i = 0; i < branches; i++) {
      const leftPercent = ((i + 1) * 100) / (branches + 1);
      handles.push(
        <Handle
          key={`branch-${i}`}
          type="source"
          position={Position.Bottom}
          id={`branch-${i}`}
          style={{ left: `${leftPercent}%` }}
          className="w-3 h-3 bg-orange-500 border-2 border-white"
        />
      );
    }
    return handles;
  };

  return (
    <div className={`relative ${selected ? 'ring-2 ring-orange-500' : ''}`}>
      <Card className="w-64 shadow-lg border-2 border-orange-200 bg-orange-50">
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <div className="p-1 rounded-full text-white bg-orange-500">
                <Share2 className="w-4 h-4" />
              </div>
              <div>
                <h4 className="font-semibold text-sm">Parallel</h4>
                <p className="text-xs text-muted-foreground">
                  {config.branches} branches • {config.waitForAll ? 'Wait All' : 'First Complete'}
                </p>
              </div>
            </div>
            <div className="flex space-x-1">
              <Dialog open={isConfigOpen} onOpenChange={setIsConfigOpen}>
                <DialogTrigger asChild>
                  <Button variant="ghost" size="sm">
                    <Settings className="w-3 h-3" />
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Configure Parallel Execution</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4">
                    <div>
                      <Label>Number of Branches</Label>
                      <Input
                        type="number"
                        min="2"
                        max="10"
                        value={config.branches}
                        onChange={(e) => setConfig({
                          ...config, 
                          branches: parseInt(e.target.value) || 2
                        })}
                      />
                      <p className="text-xs text-muted-foreground mt-1">
                        Split execution into multiple parallel paths (2-10)
                      </p>
                    </div>

                    <div className="flex items-center justify-between">
                      <div>
                        <Label>Wait for All Branches</Label>
                        <p className="text-xs text-muted-foreground">
                          Wait for all branches to complete before continuing
                        </p>
                      </div>
                      <Switch
                        checked={config.waitForAll}
                        onCheckedChange={(checked) => setConfig({...config, waitForAll: checked})}
                      />
                    </div>

                    {config.waitForAll && (
                      <div>
                        <Label>Timeout (seconds, optional)</Label>
                        <Input
                          type="number"
                          min="1"
                          value={config.timeoutSeconds || ''}
                          onChange={(e) => setConfig({
                            ...config, 
                            timeoutSeconds: parseInt(e.target.value) || undefined
                          })}
                          placeholder="300"
                        />
                        <p className="text-xs text-muted-foreground mt-1">
                          Maximum time to wait for all branches (leave empty for no timeout)
                        </p>
                      </div>
                    )}

                    <div>
                      <Label>Description (Optional)</Label>
                      <Input
                        value={config.description || ''}
                        onChange={(e) => setConfig({...config, description: e.target.value})}
                        placeholder="Send notifications to multiple channels"
                      />
                    </div>

                    <div className="bg-muted p-3 rounded text-sm space-y-1">
                      <p><strong>Execution:</strong> {config.waitForAll ? 'Parallel & Wait' : 'Parallel & Continue'}</p>
                      <p><strong>Branches:</strong> {config.branches}</p>
                      {config.timeoutSeconds && (
                        <p><strong>Timeout:</strong> {config.timeoutSeconds}s</p>
                      )}
                    </div>

                    <div className="flex justify-end space-x-2">
                      <Button variant="outline" onClick={() => setIsConfigOpen(false)}>
                        Cancel
                      </Button>
                      <Button onClick={handleSave}>
                        Save
                      </Button>
                    </div>
                  </div>
                </DialogContent>
              </Dialog>
              <Button 
                variant="ghost" 
                size="sm" 
                onClick={handleDelete}
                className="text-red-500 hover:text-red-700"
              >
                <Trash2 className="w-3 h-3" />
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="space-y-2">
            <Badge variant="secondary" className="text-xs">
              {config.branches} Branches
            </Badge>
            <Badge variant={config.waitForAll ? "default" : "outline"} className="text-xs">
              {config.waitForAll ? 'Wait All' : 'First Complete'}
            </Badge>
            {config.description && (
              <p className="text-xs text-muted-foreground">{config.description}</p>
            )}
            {config.timeoutSeconds && (
              <div className="text-xs text-muted-foreground">
                Timeout: {config.timeoutSeconds}s
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Input handle */}
      <Handle
        type="target"
        position={Position.Top}
        className="w-3 h-3 bg-orange-500 border-2 border-white"
      />

      {/* Output handles for branches */}
      {renderOutputHandles()}

      {/* Single output handle if waiting for all branches */}
      {config.waitForAll && (
        <Handle
          type="source"
          position={Position.Bottom}
          id="output"
          style={{ left: '50%', transform: 'translateX(-50%)', bottom: '-20px' }}
          className="w-3 h-3 bg-green-500 border-2 border-white"
        />
      )}
    </div>
  );
};

export default ParallelNode;