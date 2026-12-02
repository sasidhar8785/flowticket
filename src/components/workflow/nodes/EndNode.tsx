import React, { useState, useEffect } from 'react';
import { Handle, Position, NodeProps } from 'reactflow';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { CircleStop, Settings, Trash2, CheckCircle } from 'lucide-react';

interface EndNodeData {
  label: string;
  config: {
    status?: 'success' | 'failure' | 'cancelled';
    message?: string;
    outputData?: string;
  };
  onEdit?: (nodeId: string, config: any) => void;
  onDelete?: (nodeId: string) => void;
}

const EndNode: React.FC<NodeProps<EndNodeData>> = ({ id, data, selected }) => {
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  
  // Normalize config
  const normalizeConfig = (rawConfig: any) => {
    if (!rawConfig) {
      return { status: 'success', message: '' };
    }
    return {
      status: rawConfig.status || 'success',
      message: rawConfig.message || '',
      outputData: rawConfig.outputData || '',
    };
  };
  
  const [config, setConfig] = useState(() => normalizeConfig(data.config));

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

  const getStatusColor = () => {
    switch (config.status) {
      case 'success': return 'bg-green-500';
      case 'failure': return 'bg-red-500';
      case 'cancelled': return 'bg-gray-500';
      default: return 'bg-green-500';
    }
  };

  const getStatusIcon = () => {
    switch (config.status) {
      case 'success': return <CheckCircle className="w-4 h-4" />;
      case 'failure': return <CircleStop className="w-4 h-4" />;
      case 'cancelled': return <CircleStop className="w-4 h-4" />;
      default: return <CheckCircle className="w-4 h-4" />;
    }
  };

  return (
    <div className={`relative ${selected ? 'ring-2 ring-gray-500' : ''}`}>
      <Card className="w-64 shadow-lg border-2 border-gray-300 bg-gray-50">
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <div className={`p-1 rounded-full text-white ${getStatusColor()}`}>
                {getStatusIcon()}
              </div>
              <div>
                <h4 className="font-semibold text-sm">End</h4>
                <p className="text-xs text-muted-foreground">
                  {data.label || 'Workflow Complete'}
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
                    <DialogTitle>Configure End Node</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4">
                    <div>
                      <Label>Completion Status</Label>
                      <div className="grid grid-cols-3 gap-2 mt-2">
                        {(['success', 'failure', 'cancelled'] as const).map((status) => (
                          <Button
                            key={status}
                            variant={config.status === status ? 'default' : 'outline'}
                            size="sm"
                            onClick={() => setConfig({...config, status})}
                          >
                            {status.charAt(0).toUpperCase() + status.slice(1)}
                          </Button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <Label>Completion Message</Label>
                      <Input
                        value={config.message || ''}
                        onChange={(e) => setConfig({...config, message: e.target.value})}
                        placeholder="Workflow completed successfully"
                      />
                    </div>

                    <div>
                      <Label>Output Data (JSON, optional)</Label>
                      <Textarea
                        value={config.outputData || ''}
                        onChange={(e) => setConfig({...config, outputData: e.target.value})}
                        placeholder='{"result": "success", "ticketId": "{{ticket.id}}"}'
                        rows={3}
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
            <Badge 
              variant={config.status === 'success' ? 'default' : 'destructive'} 
              className="text-xs"
            >
              {config.status || 'Success'}
            </Badge>
            {config.message && (
              <p className="text-xs text-muted-foreground">{config.message}</p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Input handle */}
      <Handle
        type="target"
        position={Position.Top}
        className="w-3 h-3 bg-gray-500 border-2 border-white"
      />
    </div>
  );
};

export default EndNode;
