
import React, { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Card, CardContent } from "@/components/ui/card";
import { WorkflowExecutionService } from '../../services/workflowExecution';
import { Play, Square, CheckCircle, XCircle, AlertCircle, Info, Clock } from 'lucide-react';
import { getErrorMessage } from '@/lib/form-errors';

interface ExecutionLog {
  timestamp: number;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
  nodeId?: string;
  data?: any;
}

interface WorkflowExecutionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: any[];
  connections: any[];
  onExecutionComplete?: (result: any) => void;
}

export const WorkflowExecutionDialog: React.FC<WorkflowExecutionDialogProps> = ({
  open,
  onOpenChange,
  items,
  connections,
  onExecutionComplete
}) => {
  const [isExecuting, setIsExecuting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [logs, setLogs] = useState<ExecutionLog[]>([]);
  const [executionResult, setExecutionResult] = useState<any>(null);
  const [startTime, setStartTime] = useState<number>(0);

  useEffect(() => {
    if (open && !isExecuting) {
      // Reset state when dialog opens
      setProgress(0);
      setLogs([]);
      setExecutionResult(null);
      setStartTime(0);
    }
  }, [open, isExecuting]);

  const handleExecute = async () => {
    setIsExecuting(true);
    setProgress(0);
    setLogs([]);
    setExecutionResult(null);
    setStartTime(Date.now());

    try {
      const result = await WorkflowExecutionService.executeWorkflow(
        items,
        connections,
        (progressValue, currentLogs) => {
          setProgress(progressValue);
          setLogs([...currentLogs]);
        }
      );

      setExecutionResult(result);
      setProgress(100);
      
      if (onExecutionComplete) {
        onExecutionComplete(result);
      }
    } catch (error) {
      console.error('Execution error:', error);
      setExecutionResult({
        success: false,
        error: getErrorMessage(error, 'Unknown error'),
        duration: Date.now() - startTime,
        logs: logs
      });
    } finally {
      setIsExecuting(false);
    }
  };

  const handleStop = () => {
    setIsExecuting(false);
    setExecutionResult({
      success: false,
      error: 'Execution stopped by user',
      duration: Date.now() - startTime,
      logs: logs
    });
  };

  const getLogIcon = (level: string) => {
    switch (level) {
      case 'success':
        return <CheckCircle className="h-4 w-4 text-green-600" />;
      case 'error':
        return <XCircle className="h-4 w-4 text-red-600" />;
      case 'warn':
        return <AlertCircle className="h-4 w-4 text-yellow-600" />;
      default:
        return <Info className="h-4 w-4 text-blue-600" />;
    }
  };

  const formatDuration = (ms: number) => {
    if (ms < 1000) return `${ms}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
  };

  const getExecutionStatusBadge = () => {
    if (isExecuting) {
      return <Badge className="bg-blue-100 text-blue-800">Running</Badge>;
    }
    if (executionResult) {
      return executionResult.success 
        ? <Badge className="bg-green-100 text-green-800">Completed</Badge>
        : <Badge className="bg-red-100 text-red-800">Failed</Badge>;
    }
    return <Badge variant="outline">Ready</Badge>;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[80vh]">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <Play className="h-5 w-5" />
              <span>Workflow Execution</span>
            </div>
            {getExecutionStatusBadge()}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Execution Controls */}
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center space-x-4">
                  <div className="text-sm text-muted-foreground">
                    {items.length} nodes, {connections.length} connections
                  </div>
                  {startTime > 0 && (
                    <div className="flex items-center space-x-1 text-sm text-muted-foreground">
                      <Clock className="h-4 w-4" />
                      <span>{formatDuration(Date.now() - startTime)}</span>
                    </div>
                  )}
                </div>
                
                <div className="space-x-2">
                  {!isExecuting && !executionResult && (
                    <Button onClick={handleExecute} disabled={items.length === 0}>
                      <Play className="h-4 w-4 mr-2" />
                      Execute Workflow
                    </Button>
                  )}
                  {isExecuting && (
                    <Button variant="destructive" onClick={handleStop}>
                      <Square className="h-4 w-4 mr-2" />
                      Stop Execution
                    </Button>
                  )}
                  {executionResult && (
                    <Button variant="outline" onClick={handleExecute}>
                      <Play className="h-4 w-4 mr-2" />
                      Run Again
                    </Button>
                  )}
                </div>
              </div>

              {(isExecuting || executionResult) && (
                <div className="space-y-2">
                  <div className="flex justify-between text-sm">
                    <span>Progress</span>
                    <span>{Math.round(progress)}%</span>
                  </div>
                  <Progress value={progress} className="w-full" />
                </div>
              )}
            </CardContent>
          </Card>

          {/* Execution Logs */}
          {logs.length > 0 && (
            <Card>
              <CardContent className="pt-6">
                <h3 className="font-medium mb-4">Execution Logs</h3>
                <ScrollArea className="max-h-64 border rounded-md p-2">
                  <div className="space-y-2">
                    {logs.map((log, index) => (
                      <div key={index} className="flex items-start space-x-2 text-sm">
                        {getLogIcon(log.level)}
                        <div className="flex-1">
                          <span className="text-muted-foreground">
                            {new Date(log.timestamp).toLocaleTimeString()}
                          </span>
                          <span className="ml-2">{log.message}</span>
                          {log.nodeId && (
                            <Badge variant="outline" className="ml-2 text-xs">
                              {log.nodeId}
                            </Badge>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              </CardContent>
            </Card>
          )}

          {/* Execution Results */}
          {executionResult && (
            <Card>
              <CardContent className="pt-6">
                <h3 className="font-medium mb-4">Execution Results</h3>
                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <span className="text-muted-foreground">Status:</span>
                    <span className={`ml-2 font-medium ${executionResult.success ? 'text-green-600' : 'text-red-600'}`}>
                      {executionResult.success ? 'Success' : 'Failed'}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Duration:</span>
                    <span className="ml-2">{formatDuration(executionResult.duration)}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Log Entries:</span>
                    <span className="ml-2">{executionResult.logs?.length || 0}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Variables:</span>
                    <span className="ml-2">{Object.keys(executionResult.results || {}).length}</span>
                  </div>
                </div>
                
                {executionResult.error && (
                  <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded-md">
                    <div className="flex items-center space-x-2">
                      <XCircle className="h-4 w-4 text-red-600" />
                      <span className="font-medium text-red-800">Error</span>
                    </div>
                    <p className="text-red-700 text-sm mt-1">{executionResult.error}</p>
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        <div className="flex justify-end pt-4 border-t">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
