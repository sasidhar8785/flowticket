
import React, { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { WorkflowStorageService } from '../../services/workflowStorage';
import { Settings, Save, RotateCcw } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';

interface WorkflowSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export const WorkflowSettingsDialog: React.FC<WorkflowSettingsDialogProps> = ({
  open,
  onOpenChange
}) => {
  const { toast } = useToast();
  const [settings, setSettings] = useState({
    autoSave: true,
    gridSnap: true,
    showGrid: true,
    executionTimeout: 30000,
    notifications: true
  });

  useEffect(() => {
    if (open) {
      loadSettings();
    }
  }, [open]);

  const loadSettings = () => {
    const currentSettings = WorkflowStorageService.getSettings();
    setSettings(currentSettings);
  };

  const handleSave = () => {
    try {
      WorkflowStorageService.saveSettings(settings);
      toast({
        title: "Settings Saved",
        description: "Your workflow builder settings have been updated.",
      });
      onOpenChange(false);
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to save settings. Please try again.",
        variant: "destructive"
      });
    }
  };

  const handleReset = () => {
    const defaultSettings = {
      autoSave: true,
      gridSnap: true,
      showGrid: true,
      executionTimeout: 30000,
      notifications: true
    };
    setSettings(defaultSettings);
  };

  const updateSetting = (key: string, value: any) => {
    setSettings(prev => ({ ...prev, [key]: value }));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center space-x-2">
            <Settings className="h-5 w-5" />
            <span>Workflow Builder Settings</span>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-6">
          {/* Editor Settings */}
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Editor Settings</CardTitle>
              <CardDescription>
                Customize the workflow builder interface and behavior
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label className="text-base">Auto Save</Label>
                  <div className="text-sm text-muted-foreground">
                    Automatically save changes as you work
                  </div>
                </div>
                <Switch
                  checked={settings.autoSave}
                  onCheckedChange={(checked) => updateSetting('autoSave', checked)}
                />
              </div>

              <Separator />

              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label className="text-base">Grid Snap</Label>
                  <div className="text-sm text-muted-foreground">
                    Snap nodes to grid when moving
                  </div>
                </div>
                <Switch
                  checked={settings.gridSnap}
                  onCheckedChange={(checked) => updateSetting('gridSnap', checked)}
                />
              </div>

              <Separator />

              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label className="text-base">Show Grid</Label>
                  <div className="text-sm text-muted-foreground">
                    Display background grid pattern
                  </div>
                </div>
                <Switch
                  checked={settings.showGrid}
                  onCheckedChange={(checked) => updateSetting('showGrid', checked)}
                />
              </div>
            </CardContent>
          </Card>

          {/* Execution Settings */}
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Execution Settings</CardTitle>
              <CardDescription>
                Configure workflow execution behavior
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="timeout">Execution Timeout (ms)</Label>
                <Input
                  id="timeout"
                  type="number"
                  value={settings.executionTimeout}
                  onChange={(e) => updateSetting('executionTimeout', parseInt(e.target.value) || 30000)}
                  min={1000}
                  max={300000}
                  step={1000}
                />
                <div className="text-sm text-muted-foreground">
                  Maximum time to wait for workflow execution (1-300 seconds)
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Notification Settings */}
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Notifications</CardTitle>
              <CardDescription>
                Control when and how you receive notifications
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label className="text-base">Enable Notifications</Label>
                  <div className="text-sm text-muted-foreground">
                    Show notifications for workflow events
                  </div>
                </div>
                <Switch
                  checked={settings.notifications}
                  onCheckedChange={(checked) => updateSetting('notifications', checked)}
                />
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="flex justify-between pt-6 border-t">
          <Button variant="outline" onClick={handleReset}>
            <RotateCcw className="h-4 w-4 mr-2" />
            Reset to Defaults
          </Button>
          
          <div className="space-x-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={handleSave}>
              <Save className="h-4 w-4 mr-2" />
              Save Settings
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
