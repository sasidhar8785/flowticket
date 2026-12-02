
import React, { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { WorkflowStorageService } from '../../services/workflowStorage';
import { History, RotateCcw, Clock, Edit, Play } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';

interface WorkflowHistoryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workflowId?: string;
  onRestore: (workflow: any) => void;
}

export const WorkflowHistoryDialog: React.FC<WorkflowHistoryDialogProps> = ({
  open,
  onOpenChange,
  workflowId,
  onRestore
}) => {
  const [history, setHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (open) {
      loadHistory();
    }
  }, [open, workflowId]);

  const loadHistory = () => {
    setLoading(true);
    try {
      let allHistory = WorkflowStorageService.getHistory();
      
      if (workflowId) {
        allHistory = allHistory.filter(h => h.workflowId === workflowId);
      }
      
      // Sort by creation date, newest first
      allHistory.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      
      setHistory(allHistory);
    } catch (error) {
      console.error('Error loading history:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleRestore = (historyEntry: any) => {
    const workflow = WorkflowStorageService.restoreFromHistory(historyEntry.id);
    if (workflow) {
      onRestore(workflow);
      onOpenChange(false);
    }
  };

  const getActionIcon = (action: string) => {
    switch (action) {
      case 'created':
        return <Edit className="h-4 w-4" />;
      case 'updated':
        return <Edit className="h-4 w-4" />;
      case 'executed':
        return <Play className="h-4 w-4" />;
      default:
        return <History className="h-4 w-4" />;
    }
  };

  const getActionColor = (action: string) => {
    switch (action) {
      case 'created':
        return 'bg-green-100 text-green-800';
      case 'updated':
        return 'bg-blue-100 text-blue-800';
      case 'executed':
        return 'bg-purple-100 text-purple-800';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[80vh]">
        <DialogHeader>
          <DialogTitle className="flex items-center space-x-2">
            <History className="h-5 w-5" />
            <span>Workflow History</span>
          </DialogTitle>
        </DialogHeader>

        <ScrollArea className="max-h-96">
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
            </div>
          ) : history.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <History className="h-12 w-12 mx-auto mb-4 opacity-50" />
              <p>No history available</p>
              <p className="text-sm">Start working on workflows to see version history</p>
            </div>
          ) : (
            <div className="space-y-3">
              {history.map((entry, index) => (
                <div key={entry.id} className="border rounded-lg p-4 hover:bg-muted/50 transition-colors">
                  <div className="flex items-start justify-between">
                    <div className="flex-1">
                      <div className="flex items-center space-x-2 mb-2">
                        <Badge className={getActionColor(entry.action)}>
                          <span className="flex items-center space-x-1">
                            {getActionIcon(entry.action)}
                            <span className="capitalize">{entry.action}</span>
                          </span>
                        </Badge>
                        <Badge variant="outline">v{entry.version}</Badge>
                        <span className="text-sm text-muted-foreground">
                          {formatDistanceToNow(new Date(entry.createdAt), { addSuffix: true })}
                        </span>
                      </div>
                      
                      <h4 className="font-medium">{entry.snapshot.name}</h4>
                      <p className="text-sm text-muted-foreground mt-1">
                        {entry.snapshot.description || 'No description'}
                      </p>
                      
                      <div className="flex items-center space-x-4 mt-2 text-xs text-muted-foreground">
                        <span>{entry.snapshot.items?.length || 0} nodes</span>
                        <span>{entry.snapshot.connections?.length || 0} connections</span>
                        <div className="flex items-center space-x-1">
                          <Clock className="h-3 w-3" />
                          <span>{new Date(entry.createdAt).toLocaleString()}</span>
                        </div>
                      </div>
                    </div>
                    
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleRestore(entry)}
                      className="ml-4"
                    >
                      <RotateCcw className="h-4 w-4 mr-1" />
                      Restore
                    </Button>
                  </div>
                  
                  {index < history.length - 1 && <Separator className="mt-3" />}
                </div>
              ))}
            </div>
          )}
        </ScrollArea>

        <div className="flex justify-end space-x-2 pt-4 border-t">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
