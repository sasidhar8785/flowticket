import React, { useState, useEffect } from 'react';
import { Handle, Position, NodeProps } from 'reactflow';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Merge, Settings, Trash2 } from 'lucide-react';

interface MergeNodeData {
  label: string;
  config: {
    waitFor?: 'all' | 'any' | 'first';
    timeoutSeconds?: number;
    description?: string;
  };
  onEdit?: (nodeId: string, config: any) => void;
  onDelete?: (nodeId: string) => void;
}

const MergeNode: React.FC<NodeProps<MergeNodeData>> = ({ id, data, selected }) => {
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  
  // Normalize config
  const normalizeConfig = (rawConfig: any) => {
    if (!rawConfig) {
      return { waitFor: 'all', description: '' };
    }
    return {
      waitFor: rawConfig.waitFor || 'all',
      timeoutSeconds: rawConfig.timeoutSeconds,
      description: rawConfig.description || '',
    };
  };
  
  const [config, setConfig] = useState(() => normalizeConfig(data.config));

  useEffect(() => {
    setConfig(normalizeConfig(data.config));
  }, [data.config]);

  const waitForOptions = [
    { value: 'all', label: 'Wait for All', description: 'Wait until all incoming branches complete' },
    { value: 'any', label: 'Wait for Any', description: 'Continue when any branch completes' },
    { value: 'first', label: 'First Only', description: 'Continue immediately when first branch arrives' },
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

  return (
    <div className={`relative ${selected ? 'ring-2 ring-teal-500' : ''}`}>
      <Card className="w-64 shadow-lg border-2 border-teal-200 bg-teal-50">
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <div className="p-1 rounded-full text-white bg-teal-500">
                <Merge className="w-4 h-4" />
              </div>
              <div>
                <h4 className="font-semibold text-sm">Merge</h4>
                <p className="text-xs text-muted-foreground">
                  {waitForOptions.find(w => w.value === config.waitFor)?.label || 'Wait for All'}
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
                    <DialogTitle>Configure Merge</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4">
                    <div>
                      <Label>Wait Mode</Label>
                      <Select
                        value={config.waitFor}
                        onValueChange={(value) => setConfig({...config, waitFor: value as any})}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {waitForOptions.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              <div>
                                <div>{option.label}</div>
                                <div className="text-xs text-muted-foreground">{option.description}</div>
                              </div>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {config.waitFor === 'all' && (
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
                      </div>
                    )}

                    <div>
                      <Label>Description (Optional)</Label>
                      <Input
                        value={config.description || ''}
                        onChange={(e) => setConfig({...config, description: e.target.value})}
                        placeholder="Merge parallel branches"
                      />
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
              {waitForOptions.find(w => w.value === config.waitFor)?.label || 'Wait All'}
            </Badge>
            {config.description && (
              <p className="text-xs text-muted-foreground">{config.description}</p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Multiple input handles */}
      <Handle
        type="target"
        position={Position.Top}
        className="w-3 h-3 bg-teal-500 border-2 border-white"
      />

      {/* Output handle */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="w-3 h-3 bg-teal-500 border-2 border-white"
      />
    </div>
  );
};

export default MergeNode;
