import React, { useState } from 'react';
import { useNavigate } from 'react-router';
import { format } from 'date-fns';
import {
  Clock, RefreshCw, Save, Settings, Download, Upload, Play, Pause,
  Monitor, ChevronDown, Plus, Star, StarOff, MoreHorizontal, Variable, ArrowLeft,
  Calendar as CalendarIcon
} from 'lucide-react';
import { Calendar } from '@/components/ui/calendar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Separator } from '@/components/ui/separator';
import { TIME_RANGE_OPTIONS, REFRESH_INTERVALS } from '@/lib/dashboard-schemas';
import { useDashboard } from '@/contexts/DashboardContext';
import { toast } from '@/components/common/appToast';
import type { DashboardVariable } from '@/types/dashboard.types';

interface DashboardHeaderProps {
  onExitEdit?: () => void;
  onBack?: () => void;
}

export function DashboardHeader({ onExitEdit, onBack }: DashboardHeaderProps = {}) {
  const navigate = useNavigate();
  const {
    dashboard,
    isDirty,
    isSaving,
    isEditMode,
    timeRange,
    refreshInterval,
    kioskMode,
    variableValues,
    toggleEditMode,
    saveDashboard,
    setTimeRange,
    setRefreshInterval,
    setKioskMode,
    setVariableValue,
    addVariable,
    exportDashboard,
    importDashboard,
    updateDashboard,
  } = useDashboard();

  const [showSettingsDialog, setShowSettingsDialog] = useState(false);
  const [showVariableDialog, setShowVariableDialog] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [showCustomRangeDialog, setShowCustomRangeDialog] = useState(false);
  const [customFromDate, setCustomFromDate] = useState<Date | undefined>(undefined);
  const [customToDate, setCustomToDate] = useState<Date | undefined>(undefined);
  const [customFromTime, setCustomFromTime] = useState('00:00');
  const [customToTime, setCustomToTime] = useState('23:59');
  const [importJson, setImportJson] = useState('');
  const [newVariable, setNewVariable] = useState<Partial<DashboardVariable>>({
    name: '',
    label: '',
    type: 'custom',
    options: [],
    current: '',
    multi: false,
    includeAll: false,
    refresh: 'never',
  });

  if (!dashboard) return null;

  const handleSave = async () => {
    await saveDashboard();
  };

  const handleExport = () => {
    const json = exportDashboard();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${dashboard.title.toLowerCase().replace(/\s+/g, '-')}-dashboard.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = () => {
    try {
      importDashboard(importJson);
      setShowImportDialog(false);
      setImportJson('');
    } catch {
      toast.error("Couldn't import the dashboard", 'That is not valid dashboard JSON.');
    }
  };

  const handleAddVariable = () => {
    if (newVariable.name && newVariable.label) {
      addVariable({
        id: `var-${Date.now()}`,
        name: newVariable.name,
        label: newVariable.label,
        type: newVariable.type || 'custom',
        options: newVariable.options || [],
        current: newVariable.current || '',
        multi: newVariable.multi || false,
        includeAll: newVariable.includeAll || false,
        refresh: newVariable.refresh || 'never',
      });
      setShowVariableDialog(false);
      setNewVariable({
        name: '',
        label: '',
        type: 'custom',
        options: [],
        current: '',
        multi: false,
        includeAll: false,
        refresh: 'never',
      });
    }
  };

  // Check if current time range is custom
  const isCustomRange = timeRange.from?.startsWith('custom:') || (timeRange.from && !timeRange.from.startsWith('now-'));

  const handleApplyCustomRange = () => {
    if (customFromDate && customToDate) {
      // Combine date and time
      const [fromHours, fromMinutes] = customFromTime.split(':').map(Number);
      const [toHours, toMinutes] = customToTime.split(':').map(Number);
      
      const fromDateTime = new Date(customFromDate);
      fromDateTime.setHours(fromHours, fromMinutes, 0, 0);
      
      const toDateTime = new Date(customToDate);
      toDateTime.setHours(toHours, toMinutes, 59, 999);
      
      // Format as ISO strings for the API
      const fromISO = fromDateTime.toISOString();
      const toISO = toDateTime.toISOString();
      
      // Use custom: prefix to indicate absolute time range
      setTimeRange(`custom:${fromISO}`, `custom:${toISO}`);
      setShowCustomRangeDialog(false);
    }
  };

  const formatCustomRangeLabel = () => {
    if (!isCustomRange) return '';
    
    try {
      const fromStr = timeRange.from?.replace('custom:', '');
      const toStr = timeRange.to?.replace('custom:', '');
      
      if (fromStr && toStr) {
        const fromDate = new Date(fromStr);
        const toDate = new Date(toStr);
        return `${format(fromDate, 'MMM d, HH:mm')} - ${format(toDate, 'MMM d, HH:mm')}`;
      }
    } catch {
      return 'Custom Range';
    }
    return 'Custom Range';
  };

  const currentTimeRangeLabel = isCustomRange 
    ? formatCustomRangeLabel() 
    : (TIME_RANGE_OPTIONS.find(t => t.value === timeRange.from)?.label || 'Custom');

  return (
    <div className="border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      {/* Main Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
        <div className="flex items-center gap-3">
          {/* Back Button */}
          <Button
            variant="ghost"
            size="icon"
            className="h-11 w-11"
            onClick={() => {
              if (onBack) {
                onBack();
              } else {
                navigate('/dashboards');
              }
            }}
            aria-label="Back to dashboards"
          >
            <ArrowLeft className="h-5 w-5" />
          </Button>
          
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-semibold">{dashboard.title}</h1>
              {isDirty && <Badge variant="outline" className="text-xs">Unsaved</Badge>}
              {dashboard.isStarred && <Star className="h-4 w-4 text-amber-500 fill-amber-500" aria-label="Favorite" />}
            </div>
            {dashboard.description && (
              <p className="text-xs text-muted-foreground">{dashboard.description}</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Time range picker */}
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" className="gap-2 min-h-[44px]">
                <Clock className="h-4 w-4" />
                <span className="max-w-[150px] truncate">{currentTimeRangeLabel}</span>
                <ChevronDown className="h-3 w-3" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-72" align="end">
              <div className="space-y-3">
                <Label>Quick ranges</Label>
                <div className="grid grid-cols-2 gap-1">
                  {TIME_RANGE_OPTIONS.map((option) => (
                    <Button
                      key={option.value}
                      variant={timeRange.from === option.value ? 'default' : 'ghost'}
                      size="sm"
                      onClick={() => setTimeRange(option.value, 'now')}
                      className="justify-start text-xs"
                    >
                      {option.label}
                    </Button>
                  ))}
                </div>
                <Separator />
                <div>
                  <Label>Custom range</Label>
                  <Button
                    variant={isCustomRange ? 'default' : 'outline'}
                    size="sm"
                    className="w-full mt-2 justify-start gap-2"
                    onClick={() => setShowCustomRangeDialog(true)}
                  >
                    <CalendarIcon className="h-4 w-4" />
                    {isCustomRange ? formatCustomRangeLabel() : 'Choose dates and times'}
                  </Button>
                </div>
              </div>
            </PopoverContent>
          </Popover>

          {/* Auto Refresh */}
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" className="gap-2 min-h-[44px]">
                {refreshInterval ? (
                  <>
                    <Play className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                    {REFRESH_INTERVALS.find(r => r.value === refreshInterval)?.label}
                  </>
                ) : (
                  <>
                    <Pause className="h-4 w-4" />
                    Off
                  </>
                )}
                <ChevronDown className="h-3 w-3" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-48" align="end">
              <div className="space-y-2">
                <Label>Auto refresh</Label>
                <div className="grid grid-cols-2 gap-1">
                  {REFRESH_INTERVALS.map((option) => (
                    <Button
                      key={option.value}
                      variant={refreshInterval === option.value ? 'default' : 'ghost'}
                      size="sm"
                      onClick={() => setRefreshInterval(option.value || null)}
                      className="justify-start text-xs"
                    >
                      {option.label}
                    </Button>
                  ))}
                </div>
              </div>
            </PopoverContent>
          </Popover>

          {/* Manual Refresh */}
          <Button
            variant="outline"
            size="icon"
            className="h-11 w-11"
            aria-label="Refresh panels"
            onClick={() => window.dispatchEvent(new CustomEvent('dashboard-refresh'))}
          >
            <RefreshCw className="h-4 w-4" />
          </Button>

          <Separator orientation="vertical" className="h-6" />

          {/* Edit Mode Toggle */}
          <Button
            variant={isEditMode ? 'default' : 'outline'}
            className="min-h-[44px]"
            onClick={() => {
              if (isEditMode && onExitEdit) {
                onExitEdit();
              } else {
                toggleEditMode();
              }
            }}
          >
            {isEditMode ? 'Exit edit' : 'Edit'}
          </Button>

          {/* Save Button */}
          {isEditMode && (
            <Button onClick={handleSave} disabled={isSaving || !isDirty} className="min-h-[44px]">
              <Save className="h-4 w-4 mr-2" />
              {isSaving ? 'Saving…' : 'Save'}
            </Button>
          )}

          {/* More Options */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" className="h-11 w-11" aria-label="More dashboard options">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setShowSettingsDialog(true)}>
                <Settings className="h-4 w-4 mr-2" /> Dashboard settings
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setShowVariableDialog(true)}>
                <Variable className="h-4 w-4 mr-2" /> Add variable
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={handleExport}>
                <Download className="h-4 w-4 mr-2" /> Export JSON
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setShowImportDialog(true)}>
                <Upload className="h-4 w-4 mr-2" /> Import JSON
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setKioskMode(kioskMode === 'off' ? 'tv' : 'off')}>
                <Monitor className="h-4 w-4 mr-2" />
                {kioskMode === 'off' ? 'Enter TV mode' : 'Exit TV mode'}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Variables Row */}
      {(dashboard.variables?.length || 0) > 0 && (
        <div className="flex items-center gap-4 px-4 py-2 bg-muted/30 border-t">
          {dashboard.variables?.map((variable) => (
            <div key={variable.id} className="flex items-center gap-2">
              <Label className="text-xs font-medium">{variable.label}:</Label>
              {variable.type === 'textbox' ? (
                <Input
                  value={String(variableValues[variable.name] || '')}
                  onChange={(e) => setVariableValue(variable.name, e.target.value)}
                  className="h-7 w-[150px] text-xs"
                />
              ) : (
                <Select
                  value={String(variableValues[variable.name] || '')}
                  onValueChange={(v) => setVariableValue(variable.name, v)}
                >
                  <SelectTrigger className="h-7 w-[150px] text-xs">
                    <SelectValue placeholder={`Select ${variable.label}`} />
                  </SelectTrigger>
                  <SelectContent>
                    {variable.includeAll && <SelectItem value="__all__">All</SelectItem>}
                    {variable.options?.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          ))}
          {isEditMode && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowVariableDialog(true)}
              className="h-7"
            >
              <Plus className="h-3 w-3 mr-1" /> Add
            </Button>
          )}
        </div>
      )}

      {/* Settings Dialog */}
      <Dialog open={showSettingsDialog} onOpenChange={setShowSettingsDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Dashboard settings</DialogTitle>
            <DialogDescription>Change the title, description and defaults for this dashboard.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Title</Label>
              <Input
                value={dashboard.title}
                onChange={(e) => updateDashboard({ title: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label>Description</Label>
              <Textarea
                value={dashboard.description || ''}
                onChange={(e) => updateDashboard({ description: e.target.value })}
              />
            </div>
            <div className="flex items-center justify-between">
              <Label>Editable</Label>
              <Switch
                checked={dashboard.editable}
                onCheckedChange={(v) => updateDashboard({ editable: v })}
              />
            </div>
            <div className="space-y-2">
              <Label>Tags</Label>
              <Input
                value={dashboard.tags?.join(', ') || ''}
                onChange={(e) =>
                  updateDashboard({ tags: e.target.value.split(',').map((t) => t.trim()).filter(Boolean) })
                }
                placeholder="tag1, tag2, tag3"
              />
            </div>
          </div>
          <DialogFooter>
            <Button onClick={() => setShowSettingsDialog(false)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Variable Dialog */}
      <Dialog open={showVariableDialog} onOpenChange={setShowVariableDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Variable</DialogTitle>
            <DialogDescription>Create a template variable for dynamic filtering</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Name (used in queries)</Label>
                <Input
                  value={newVariable.name || ''}
                  onChange={(e) => setNewVariable({ ...newVariable, name: e.target.value })}
                  placeholder="status"
                />
              </div>
              <div className="space-y-2">
                <Label>Label (displayed)</Label>
                <Input
                  value={newVariable.label || ''}
                  onChange={(e) => setNewVariable({ ...newVariable, label: e.target.value })}
                  placeholder="Status"
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label>Type</Label>
              <Select
                value={newVariable.type}
                onValueChange={(v) => setNewVariable({ ...newVariable, type: v as DashboardVariable['type'] })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="custom">Custom (Static Options)</SelectItem>
                  <SelectItem value="query">Query (Dynamic)</SelectItem>
                  <SelectItem value="textbox">Text Input</SelectItem>
                  <SelectItem value="constant">Constant</SelectItem>
                  <SelectItem value="interval">Interval</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {newVariable.type === 'custom' && (
              <div className="space-y-2">
                <Label>Options (one per line: value:label)</Label>
                <Textarea
                  placeholder="open:Open&#10;closed:Closed&#10;pending:Pending"
                  rows={4}
                  onChange={(e) => {
                    const options = e.target.value.split('\n').map((line) => {
                      const [value, label] = line.split(':');
                      return { value: value?.trim() || '', label: label?.trim() || value?.trim() || '' };
                    }).filter((o) => o.value);
                    setNewVariable({ ...newVariable, options });
                  }}
                />
              </div>
            )}
            <div className="flex items-center justify-between">
              <Label>Multi-select</Label>
              <Switch
                checked={newVariable.multi}
                onCheckedChange={(v) => setNewVariable({ ...newVariable, multi: v })}
              />
            </div>
            <div className="flex items-center justify-between">
              <Label>Include "All" option</Label>
              <Switch
                checked={newVariable.includeAll}
                onCheckedChange={(v) => setNewVariable({ ...newVariable, includeAll: v })}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowVariableDialog(false)}>
              Cancel
            </Button>
            <Button onClick={handleAddVariable}>Add Variable</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Import Dialog */}
      <Dialog open={showImportDialog} onOpenChange={setShowImportDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Import Dashboard</DialogTitle>
            <DialogDescription>Paste dashboard JSON to import</DialogDescription>
          </DialogHeader>
          <Textarea
            value={importJson}
            onChange={(e) => setImportJson(e.target.value)}
            placeholder="Paste JSON here..."
            rows={10}
            className="font-mono text-xs"
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowImportDialog(false)}>
              Cancel
            </Button>
            <Button onClick={handleImport}>Import</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Custom Date Range Dialog */}
      <Dialog open={showCustomRangeDialog} onOpenChange={setShowCustomRangeDialog}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Custom Date & Time Range</DialogTitle>
            <DialogDescription>Select a specific date and time range for your dashboard data</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-6">
            {/* From Date/Time */}
            <div className="space-y-4">
              <div>
                <Label className="text-sm font-medium">From</Label>
                <div className="mt-2 border rounded-md p-3">
                  <Calendar
                    mode="single"
                    selected={customFromDate}
                    onSelect={setCustomFromDate}
                    initialFocus
                    className="pointer-events-auto"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label className="text-sm">Time</Label>
                <Input
                  type="time"
                  value={customFromTime}
                  onChange={(e) => setCustomFromTime(e.target.value)}
                  className="w-full"
                />
              </div>
              {customFromDate && (
                <p className="text-xs text-muted-foreground">
                  {format(customFromDate, 'EEEE, MMMM d, yyyy')} at {customFromTime}
                </p>
              )}
            </div>

            {/* To Date/Time */}
            <div className="space-y-4">
              <div>
                <Label className="text-sm font-medium">To</Label>
                <div className="mt-2 border rounded-md p-3">
                  <Calendar
                    mode="single"
                    selected={customToDate}
                    onSelect={setCustomToDate}
                    disabled={(date) => customFromDate ? date < customFromDate : false}
                    className="pointer-events-auto"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label className="text-sm">Time</Label>
                <Input
                  type="time"
                  value={customToTime}
                  onChange={(e) => setCustomToTime(e.target.value)}
                  className="w-full"
                />
              </div>
              {customToDate && (
                <p className="text-xs text-muted-foreground">
                  {format(customToDate, 'EEEE, MMMM d, yyyy')} at {customToTime}
                </p>
              )}
            </div>
          </div>
          
          {/* Quick presets */}
          <div className="border-t pt-4 mt-4">
            <Label className="text-sm text-muted-foreground mb-2 block">Quick Presets</Label>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const now = new Date();
                  const yesterday = new Date(now);
                  yesterday.setDate(yesterday.getDate() - 1);
                  setCustomFromDate(yesterday);
                  setCustomToDate(now);
                  setCustomFromTime('00:00');
                  setCustomToTime('23:59');
                }}
              >
                Yesterday to Today
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const now = new Date();
                  const weekAgo = new Date(now);
                  weekAgo.setDate(weekAgo.getDate() - 7);
                  setCustomFromDate(weekAgo);
                  setCustomToDate(now);
                  setCustomFromTime('00:00');
                  setCustomToTime('23:59');
                }}
              >
                Last 7 Days
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const now = new Date();
                  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
                  setCustomFromDate(startOfMonth);
                  setCustomToDate(now);
                  setCustomFromTime('00:00');
                  setCustomToTime('23:59');
                }}
              >
                This Month
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const now = new Date();
                  const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
                  const endOfLastMonth = new Date(now.getFullYear(), now.getMonth(), 0);
                  setCustomFromDate(startOfLastMonth);
                  setCustomToDate(endOfLastMonth);
                  setCustomFromTime('00:00');
                  setCustomToTime('23:59');
                }}
              >
                Last Month
              </Button>
            </div>
          </div>

          <DialogFooter className="mt-4">
            <Button variant="outline" onClick={() => setShowCustomRangeDialog(false)}>
              Cancel
            </Button>
            <Button 
              onClick={handleApplyCustomRange}
              disabled={!customFromDate || !customToDate}
            >
              Apply Range
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default DashboardHeader;
