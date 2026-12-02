import React, { useState, useEffect } from 'react';
import { Handle, Position, NodeProps } from 'reactflow';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Clock, Settings, Trash2 } from 'lucide-react';
import { validateDelayConfig } from '../nodeValidation';

interface DelayNodeData {
  label: string;
  config: {
    duration: number;
    unit: string;
    description?: string;
  };
  onEdit?: (nodeId: string, config: any) => void;
  onDelete?: (nodeId: string) => void;
}

const DelayNode: React.FC<NodeProps<DelayNodeData>> = ({ id, data, selected }) => {
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  
  // Normalize config - handle both DB and component formats
  const normalizeConfig = (rawConfig: any) => {
    if (!rawConfig) {
      return { duration: 5, unit: 'minutes', description: '' };
    }
    return {
      duration: rawConfig.duration || 5,
      unit: rawConfig.unit || 'minutes',
      description: rawConfig.description || '',
    };
  };
  
  const [config, setConfig] = useState(() => normalizeConfig(data.config));

  // Update config when data changes
  useEffect(() => {
    setConfig(normalizeConfig(data.config));
  }, [data.config]);

  const timeUnits = [
    { value: 'seconds', label: 'Seconds' },
    { value: 'minutes', label: 'Minutes' },
    { value: 'hours', label: 'Hours' },
    { value: 'days', label: 'Days' },
    { value: 'weeks', label: 'Weeks' },
  ];

  const delayError = validateDelayConfig(config);

  const handleSave = () => {
    if (delayError) return;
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

  const formatDuration = () => {
    const { duration, unit } = config;
    if (duration === 1) {
      return `${duration} ${unit.slice(0, -1)}`; // Remove 's' for singular
    }
    return `${duration} ${unit}`;
  };

  const getDurationInSeconds = () => {
    const { duration, unit } = config;
    const multipliers = {
      seconds: 1,
      minutes: 60,
      hours: 3600,
      days: 86400,
      weeks: 604800,
    };
    return duration * (multipliers[unit as keyof typeof multipliers] || 1);
  };

  return (
    <div className={`relative ${selected ? 'ring-2 ring-purple-500' : ''}`}>
      <Card className="w-64 shadow-lg border-2 border-purple-200 bg-purple-50">
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <div className="p-1 rounded-full text-white bg-purple-500">
                <Clock className="w-4 h-4" />
              </div>
              <div>
                <h4 className="font-semibold text-sm">Delay</h4>
                <p className="text-xs text-muted-foreground">
                  Wait {formatDuration()}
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
                    <DialogTitle>Configure Delay</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <Label>Duration</Label>
                        <Input
                          className="h-11"
                          type="number"
                          min="1"
                          value={config.duration}
                          onChange={(e) => setConfig({
                            ...config, 
                            duration: parseInt(e.target.value) || 1
                          })}
                        />
                      </div>
                      <div>
                        <Label>Unit</Label>
                        <Select
                          value={config.unit}
                          onValueChange={(value) => setConfig({...config, unit: value})}
                        >
                          <SelectTrigger className="h-11">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {timeUnits.map((unit) => (
                              <SelectItem key={unit.value} value={unit.value}>
                                {unit.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    <div>
                      <Label>Description (Optional)</Label>
                      <Input
                        value={config.description || ''}
                        onChange={(e) => setConfig({...config, description: e.target.value})}
                        placeholder="Wait for approval, cool-down period, etc."
                      />
                    </div>

                    <div className="bg-muted p-3 rounded text-sm space-y-1">
                      <p><strong>Total delay:</strong> {formatDuration()}</p>
                      <p className="text-muted-foreground">
                        {getDurationInSeconds() > 60
                          ? 'Longer than a minute: the workflow pauses here and continues on time, even if the service restarts. You can cancel a waiting run from the run history.'
                          : 'Short waits happen immediately while the workflow runs.'}
                      </p>
                    </div>
                    {delayError && <p role="alert" className="text-sm text-destructive">{delayError}</p>}

                    <div className="flex justify-end space-x-2">
                      <Button variant="outline" className="h-11" onClick={() => setIsConfigOpen(false)}>
                        Cancel
                      </Button>
                      <Button className="h-11" onClick={handleSave} disabled={Boolean(delayError)}>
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
              {formatDuration()}
            </Badge>
            {config.description && (
              <p className="text-xs text-muted-foreground">{config.description}</p>
            )}
            <div className="text-xs text-muted-foreground">
              {getDurationInSeconds().toLocaleString()} seconds
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Input handle */}
      <Handle
        type="target"
        position={Position.Top}
        className="w-3 h-3 bg-purple-500 border-2 border-white"
      />

      {/* Output handle */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="w-3 h-3 bg-purple-500 border-2 border-white"
      />
    </div>
  );
};

export default DelayNode;