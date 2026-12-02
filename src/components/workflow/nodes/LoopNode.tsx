import React, { useState, useEffect } from 'react';
import { Handle, Position, NodeProps } from 'reactflow';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { RotateCcw, Settings, Trash2 } from 'lucide-react';

type LoopConfig = {
  loopType?: string;
  condition?: string;
  maxIterations?: number;
  counterVariable?: string;
  description?: string;
  initialValue?: number;
  endValue?: number;
  step?: number;
  collection?: string;
  itemVariable?: string;
  interval?: number;
};

interface LoopNodeData {
  label: string;
  config: LoopConfig;
  onEdit?: (nodeId: string, config: any) => void;
  onDelete?: (nodeId: string) => void;
}

const LoopNode: React.FC<NodeProps<LoopNodeData>> = ({ id, data, selected }) => {
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  
  // Normalize config - handle both DB and component formats
  const normalizeConfig = (rawConfig: any): LoopConfig => {
    if (!rawConfig) {
      return { loopType: 'while', maxIterations: 10, condition: '' };
    }
    return {
      loopType: rawConfig.loopType || 'while',
      condition: rawConfig.condition || '',
      maxIterations: rawConfig.maxIterations || 10,
      counterVariable: rawConfig.counterVariable,
      description: rawConfig.description || '',
      initialValue: rawConfig.initialValue,
      endValue: rawConfig.endValue,
      step: rawConfig.step,
      collection: rawConfig.collection,
      itemVariable: rawConfig.itemVariable,
      interval: rawConfig.interval,
    };
  };
  
  const [config, setConfig] = useState<LoopConfig>(() => normalizeConfig(data.config));

  // Update config when data changes
  useEffect(() => {
    setConfig(normalizeConfig(data.config));
  }, [data.config]);

  const loopTypes = [
    { value: 'while', label: 'While Loop', description: 'Repeat while condition is true' },
    { value: 'for', label: 'For Loop', description: 'Repeat for a specific number of times' },
    { value: 'for_each', label: 'For Each', description: 'Repeat for each item in a collection' },
    { value: 'until', label: 'Until Loop', description: 'Repeat until condition becomes true' },
  ];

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

  const renderLoopConfig = () => {
    switch (config.loopType) {
      case 'while':
      case 'until':
        return (
          <div>
            <Label>Condition</Label>
            <Textarea
              value={config.condition || ''}
              onChange={(e) => setConfig({...config, condition: e.target.value})}
              placeholder="counter < 5 || ticket.status !== 'resolved'"
              rows={2}
            />
            <p className="text-xs text-muted-foreground mt-1">
              JavaScript-like expression that controls the loop
            </p>
          </div>
        );

      case 'for':
        return (
          <>
            <div>
              <Label>Counter Variable Name</Label>
              <Input
                value={config.counterVariable || 'i'}
                onChange={(e) => setConfig({...config, counterVariable: e.target.value})}
                placeholder="i"
              />
            </div>
            <div>
              <Label>Initial Value</Label>
              <Input
                type="number"
                value={config.initialValue || 0}
                onChange={(e) => setConfig({
                  ...config, 
                  initialValue: parseInt(e.target.value) || 0
                })}
                placeholder="0"
              />
            </div>
            <div>
              <Label>End Value</Label>
              <Input
                type="number"
                value={config.endValue || 10}
                onChange={(e) => setConfig({
                  ...config, 
                  endValue: parseInt(e.target.value) || 10
                })}
                placeholder="10"
              />
            </div>
            <div>
              <Label>Step</Label>
              <Input
                type="number"
                value={config.step || 1}
                onChange={(e) => setConfig({
                  ...config, 
                  step: parseInt(e.target.value) || 1
                })}
                placeholder="1"
              />
            </div>
          </>
        );

      case 'for_each':
        return (
          <>
            <div>
              <Label>Collection Variable</Label>
              <Input
                value={config.collection || ''}
                onChange={(e) => setConfig({...config, collection: e.target.value})}
                placeholder="tickets, users, items"
              />
            </div>
            <div>
              <Label>Item Variable Name</Label>
              <Input
                value={config.itemVariable || 'item'}
                onChange={(e) => setConfig({...config, itemVariable: e.target.value})}
                placeholder="item"
              />
            </div>
          </>
        );

      default:
        return null;
    }
  };

  const getLoopDescription = () => {
    const type = loopTypes.find(t => t.value === config.loopType);
    return type?.description || 'Loop execution';
  };

  return (
    <div className={`relative ${selected ? 'ring-2 ring-indigo-500' : ''}`}>
      <Card className="w-64 shadow-lg border-2 border-indigo-200 bg-indigo-50">
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <div className="p-1 rounded-full text-white bg-indigo-500">
                <RotateCcw className="w-4 h-4" />
              </div>
              <div>
                <h4 className="font-semibold text-sm">Loop</h4>
                <p className="text-xs text-muted-foreground">
                  {loopTypes.find(t => t.value === config.loopType)?.label || 'Repeat'}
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
                <DialogContent className="max-w-md">
                  <DialogHeader>
                    <DialogTitle>Configure Loop</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4">
                    <div>
                      <Label>Loop Type</Label>
                      <Select
                        value={config.loopType || 'while'}
                        onValueChange={(value) => setConfig({...config, loopType: value})}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {loopTypes.map((type) => (
                            <SelectItem key={type.value} value={type.value}>
                              <div>
                                <div>{type.label}</div>
                                <div className="text-xs text-muted-foreground">{type.description}</div>
                              </div>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {renderLoopConfig()}

                    <div>
                      <Label>Max Iterations (Safety Limit)</Label>
                      <Input
                        type="number"
                        min="1"
                        max="1000"
                        value={config.maxIterations}
                        onChange={(e) => setConfig({
                          ...config, 
                          maxIterations: parseInt(e.target.value) || 10
                        })}
                      />
                      <p className="text-xs text-muted-foreground mt-1">
                        Prevents infinite loops (1-1000)
                      </p>
                    </div>

                    <div>
                      <Label>Description (Optional)</Label>
                      <Input
                        value={config.description || ''}
                        onChange={(e) => setConfig({...config, description: e.target.value})}
                        placeholder="Process each ticket in queue"
                      />
                    </div>

                    <div className="bg-muted p-3 rounded text-sm space-y-1">
                      <p><strong>Type:</strong> {loopTypes.find(t => t.value === config.loopType)?.label}</p>
                      <p><strong>Max Iterations:</strong> {config.maxIterations}</p>
                      {config.condition && (
                        <p><strong>Condition:</strong> {config.condition}</p>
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
              {loopTypes.find(t => t.value === config.loopType)?.label || 'Loop'}
            </Badge>
            <Badge variant="outline" className="text-xs">
              Max: {config.maxIterations}
            </Badge>
            {config.description && (
              <p className="text-xs text-muted-foreground">{config.description}</p>
            )}
            <div className="text-xs text-muted-foreground">
              {getLoopDescription()}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Input handle */}
      <Handle
        type="target"
        position={Position.Top}
        className="w-3 h-3 bg-indigo-500 border-2 border-white"
      />

      {/* Loop body output handle */}
      <Handle
        type="source"
        position={Position.Right}
        id="loop-body"
        className="w-3 h-3 bg-indigo-500 border-2 border-white"
      />

      {/* Loop exit output handle */}
      <Handle
        type="source"
        position={Position.Bottom}
        id="loop-exit"
        className="w-3 h-3 bg-green-500 border-2 border-white"
      />

      {/* Labels for outputs */}
      <div className="absolute text-xs text-muted-foreground">
        <span style={{ right: '-30px', top: '50%', transform: 'translateY(-50%)' }}>Body</span>
        <span style={{ left: '50%', bottom: '-20px', transform: 'translateX(-50%)' }}>Exit</span>
      </div>
    </div>
  );
};

export default LoopNode;