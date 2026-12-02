import React, { useState } from 'react';
import {
  BarChart3, LineChart, PieChart, Activity, Gauge, Table2, Hash,
  Settings, Palette, Link2, Zap, Eye, ChevronDown, ChevronUp,
  Type, Grid3X3, Flame, TreeDeciduous, GitBranch, AlertCircle, FileText
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { MultiQueryBuilder } from './QueryBuilder';
import { UNIT_OPTIONS, COLOR_PALETTES, VISUALIZATION_DEFAULTS } from '@/lib/dashboard-schemas';
import type { DashboardPanel, VisualizationType, Threshold } from '@/types/dashboard.types';

interface PanelEditorProps {
  panel: DashboardPanel;
  onChange: (updates: Partial<DashboardPanel>) => void;
  onClose: () => void;
}

const VISUALIZATION_TYPES: { type: VisualizationType; label: string; icon: React.ElementType }[] = [
  { type: 'stat', label: 'Stat', icon: Hash },
  { type: 'gauge', label: 'Gauge', icon: Gauge },
  { type: 'bar', label: 'Bar Chart', icon: BarChart3 },
  { type: 'line', label: 'Line Chart', icon: LineChart },
  { type: 'area', label: 'Area Chart', icon: Activity },
  { type: 'pie', label: 'Pie Chart', icon: PieChart },
  { type: 'donut', label: 'Donut Chart', icon: PieChart },
  { type: 'table', label: 'Table', icon: Table2 },
  { type: 'heatmap', label: 'Heatmap', icon: Grid3X3 },
  { type: 'treemap', label: 'Treemap', icon: TreeDeciduous },
  { type: 'sparkline', label: 'Sparkline', icon: Activity },
  { type: 'logs', label: 'Logs', icon: FileText },
  { type: 'text', label: 'Text/Markdown', icon: Type },
  { type: 'alert-list', label: 'Alert List', icon: AlertCircle },
  { type: 'funnel', label: 'Funnel', icon: GitBranch },
  { type: 'radial', label: 'Radial Bar', icon: Flame },
];

export function PanelEditor({ panel: rawPanel, onChange, onClose }: PanelEditorProps) {
  // Ensure panel has ALL required properties with complete defaults to prevent crashes
  const panel: DashboardPanel = {
    id: rawPanel.id || `panel-${Date.now()}`,
    title: rawPanel.title || 'Untitled Panel',
    description: rawPanel.description || '',
    type: rawPanel.type || 'bar',
    gridPos: rawPanel.gridPos || { x: 0, y: 0, w: 6, h: 4 },
    queries: rawPanel.queries || [],
    transformations: rawPanel.transformations || [],
    options: {
      legend: { show: true, position: 'bottom' as const },
      tooltip: { mode: 'single' as const },
      stacking: 'none' as const,
      orientation: 'vertical' as const,
      fillOpacity: 10,
      lineWidth: 2,
      pointSize: 5,
      showPoints: 'auto' as const,
      colorMode: 'value' as const,
      graphMode: 'area' as const,
      textMode: 'auto' as const,
      showHeader: true,
      filterable: true,
      mode: 'markdown' as const,
      content: '',
      ...(rawPanel.options || {}),
    },
    fieldConfig: {
      defaults: {
        unit: 'none',
        decimals: undefined,
        min: undefined,
        max: undefined,
        noValue: '-',
        color: { mode: 'palette' as const },
        thresholds: { mode: 'absolute' as const, steps: [] },
        mappings: [],
        ...(rawPanel.fieldConfig?.defaults || {}),
      },
      overrides: rawPanel.fieldConfig?.overrides || [],
    },
    links: rawPanel.links || [],
    drilldown: rawPanel.drilldown,
    transparent: rawPanel.transparent || false,
  };
  
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({
    display: true,
    thresholds: false,
    fieldConfig: false,
    links: false,
  });

  // Edits are applied to the dashboard draft immediately; the dashboard itself is saved from its header.
  const handleChange = (updates: Partial<DashboardPanel>) => {
    onChange(updates);
  };

  // Safe accessors for nested properties
  const safeOptions = panel.options || {};
  const safeFieldConfig = panel.fieldConfig || { defaults: {}, overrides: [] };
  const safeDefaults = safeFieldConfig.defaults || {};
  const safeThresholds = safeDefaults.thresholds || { mode: 'absolute' as const, steps: [] };
  const safeLegend = safeOptions.legend || { show: true, position: 'bottom' as const };

  const toggleSection = (section: string) => {
    setExpandedSections(prev => ({ ...prev, [section]: !prev[section] }));
  };

  const updateOptions = (updates: Partial<DashboardPanel['options']>) => {
    handleChange({ options: { ...safeOptions, ...updates } });
  };

  const updateFieldConfig = (updates: Partial<DashboardPanel['fieldConfig']['defaults']>) => {
    handleChange({
      fieldConfig: {
        ...safeFieldConfig,
        defaults: { ...safeDefaults, ...updates },
      },
    });
  };

  const addThreshold = () => {
    updateFieldConfig({
      thresholds: {
        ...safeThresholds,
        steps: [...(safeThresholds.steps || []), { value: 0, color: '#22c55e', label: '' }],
      },
    });
  };

  const updateThreshold = (index: number, updates: Partial<Threshold>) => {
    updateFieldConfig({
      thresholds: {
        ...safeThresholds,
        steps: (safeThresholds.steps || []).map((t, i) => (i === index ? { ...t, ...updates } : t)),
      },
    });
  };

  const removeThreshold = (index: number) => {
    updateFieldConfig({
      thresholds: {
        ...safeThresholds,
        steps: (safeThresholds.steps || []).filter((_, i) => i !== index),
      },
    });
  };

  const handleVisualizationChange = (type: VisualizationType) => {
    const defaults = VISUALIZATION_DEFAULTS[type] || {};
    const safeOptions = panel.options || {};
    handleChange({
      type,
      options: { ...safeOptions, ...defaults },
    });
  };

  const handleDone = () => {
    onClose();
  };

  return (
    <div className="h-full flex flex-col bg-background">
      {/* Header */}
      <div className="flex items-center justify-between p-4 border-b shrink-0">
        <div className="flex items-center gap-2">
          <Settings className="h-5 w-5" />
          <h3 className="font-semibold">Edit panel</h3>
        </div>
        <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Close panel editor" onClick={onClose}>
          ×
        </Button>
      </div>

      {/* Content */}
      <Tabs defaultValue="query" className="flex-1 flex flex-col min-h-0">
        <TabsList className="mx-4 mt-2 shrink-0">
          <TabsTrigger value="query">Query</TabsTrigger>
          <TabsTrigger value="visualization">Visualization</TabsTrigger>
          <TabsTrigger value="options">Options</TabsTrigger>
        </TabsList>

        <div className="flex-1 overflow-y-auto">
          <ScrollArea className="h-full">
          <div className="p-4">
            {/* Query Tab */}
            <TabsContent value="query" className="mt-0 space-y-4">
              <div className="space-y-2">
                <Label>Panel Title</Label>
                <Input
                  value={panel.title}
                  onChange={(e) => handleChange({ title: e.target.value })}
                  placeholder="Panel title"
                />
              </div>
              <div className="space-y-2">
                <Label>Description (optional)</Label>
                <Textarea
                  value={panel.description || ''}
                  onChange={(e) => handleChange({ description: e.target.value })}
                  placeholder="Panel description shown on hover"
                  rows={2}
                />
              </div>
              <div className="pt-2">
                <Label className="mb-2 block">Data Queries</Label>
                <MultiQueryBuilder
                  queries={panel.queries}
                  onChange={(queries) => handleChange({ queries })}
                />
              </div>
            </TabsContent>

            {/* Visualization Tab */}
            <TabsContent value="visualization" className="mt-0 space-y-4">
              <div className="space-y-2">
                <Label>Visualization Type</Label>
                <div className="grid grid-cols-4 gap-2">
                  {VISUALIZATION_TYPES.map(({ type, label, icon: Icon }) => (
                    <Button
                      key={type}
                      variant={panel.type === type ? 'default' : 'outline'}
                      size="sm"
                      className="flex flex-col h-auto py-2 gap-1"
                      onClick={() => handleVisualizationChange(type)}
                    >
                      <Icon className="h-4 w-4" />
                      <span className="text-xs">{label}</span>
                    </Button>
                  ))}
                </div>
              </div>

              {/* Type-specific options */}
              {(panel.type === 'bar' || panel.type === 'line' || panel.type === 'area') && (
                <div className="space-y-4 pt-4 border-t">
                  <h4 className="font-medium text-sm">Chart Options</h4>
                  
                  {panel.type === 'bar' && (
                    <div className="space-y-2">
                      <Label>Orientation</Label>
                      <Select
                        value={safeOptions.orientation || 'vertical'}
                        onValueChange={(v) => updateOptions({ orientation: v as 'horizontal' | 'vertical' })}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="vertical">Vertical</SelectItem>
                          <SelectItem value="horizontal">Horizontal</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  <div className="space-y-2">
                    <Label>Stacking</Label>
                    <Select
                      value={safeOptions.stacking || 'none'}
                      onValueChange={(v) => updateOptions({ stacking: v as 'none' | 'normal' | 'percent' })}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">None</SelectItem>
                        <SelectItem value="normal">Normal</SelectItem>
                        <SelectItem value="percent">100%</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {(panel.type === 'line' || panel.type === 'area') && (
                    <>
                      <div className="space-y-2">
                        <Label>Fill Opacity: {safeOptions.fillOpacity ?? 10}%</Label>
                        <Slider
                          value={[safeOptions.fillOpacity ?? 10]}
                          onValueChange={([v]) => updateOptions({ fillOpacity: v })}
                          max={100}
                          step={5}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label>Line Width: {safeOptions.lineWidth ?? 2}px</Label>
                        <Slider
                          value={[safeOptions.lineWidth ?? 2]}
                          onValueChange={([v]) => updateOptions({ lineWidth: v })}
                          max={10}
                          step={1}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label>Show Points</Label>
                        <Select
                          value={safeOptions.showPoints || 'auto'}
                          onValueChange={(v) => updateOptions({ showPoints: v as 'auto' | 'always' | 'never' })}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="auto">Auto</SelectItem>
                            <SelectItem value="always">Always</SelectItem>
                            <SelectItem value="never">Never</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </>
                  )}
                </div>
              )}

              {(panel.type === 'stat' || panel.type === 'gauge') && (
                <div className="space-y-4 pt-4 border-t">
                  <h4 className="font-medium text-sm">Stat Options</h4>
                  <div className="space-y-2">
                    <Label>Color Mode</Label>
                    <Select
                      value={safeOptions.colorMode || 'value'}
                      onValueChange={(v) => updateOptions({ colorMode: v as 'value' | 'background' | 'none' })}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="value">Value</SelectItem>
                        <SelectItem value="background">Background</SelectItem>
                        <SelectItem value="none">None</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {panel.type === 'stat' && (
                    <div className="space-y-2">
                      <Label>Graph Mode</Label>
                      <Select
                        value={safeOptions.graphMode || 'area'}
                        onValueChange={(v) => updateOptions({ graphMode: v as 'area' | 'line' | 'none' })}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="area">Area</SelectItem>
                          <SelectItem value="line">Line</SelectItem>
                          <SelectItem value="none">None</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </div>
              )}

              {panel.type === 'pie' || panel.type === 'donut' ? (
                <div className="space-y-4 pt-4 border-t">
                  <h4 className="font-medium text-sm">Pie Options</h4>
                  <div className="flex items-center justify-between">
                    <Label>Show Legend</Label>
                    <Switch
                      checked={safeLegend.show !== false}
                      onCheckedChange={(v) =>
                        updateOptions({ legend: { ...safeLegend, show: v, position: safeLegend.position || 'right' } })
                      }
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Legend Position</Label>
                    <Select
                      value={safeLegend.position || 'right'}
                      onValueChange={(v) =>
                        updateOptions({ legend: { ...safeLegend, show: safeLegend.show !== false, position: v as 'bottom' | 'right' } })
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="right">Right</SelectItem>
                        <SelectItem value="bottom">Bottom</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              ) : null}

              {panel.type === 'table' && (
                <div className="space-y-4 pt-4 border-t">
                  <h4 className="font-medium text-sm">Table Options</h4>
                  <div className="flex items-center justify-between">
                    <Label>Show Header</Label>
                    <Switch
                      checked={safeOptions.showHeader !== false}
                      onCheckedChange={(v) => updateOptions({ showHeader: v })}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Filterable</Label>
                    <Switch
                      checked={safeOptions.filterable !== false}
                      onCheckedChange={(v) => updateOptions({ filterable: v })}
                    />
                  </div>
                </div>
              )}

              {panel.type === 'text' && (
                <div className="space-y-4 pt-4 border-t">
                  <h4 className="font-medium text-sm">Text Content</h4>
                  <div className="space-y-2">
                    <Label>Mode</Label>
                    <Select
                      value={safeOptions.mode || 'markdown'}
                      onValueChange={(v) => updateOptions({ mode: v as 'markdown' | 'html' })}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="markdown">Markdown</SelectItem>
                        <SelectItem value="html">HTML</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>Content</Label>
                    <Textarea
                      value={safeOptions.content || ''}
                      onChange={(e) => updateOptions({ content: e.target.value })}
                      rows={10}
                      className="font-mono text-sm"
                    />
                  </div>
                </div>
              )}

              {/* Heatmap Options */}
              {panel.type === 'heatmap' && (
                <div className="space-y-4 pt-4 border-t">
                  <h4 className="font-medium text-sm">Heatmap Options</h4>
                  <Alert className="mb-4">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription className="text-xs">
                      <strong>Tip:</strong> Use the Query tab to group data by a field (e.g., status, priority). 
                      The heatmap will display each category with color intensity based on count/value.
                    </AlertDescription>
                  </Alert>
                  <div className="space-y-2">
                    <Label>Color Scheme</Label>
                    <Select
                      value={safeOptions.colorScheme || 'spectral'}
                      onValueChange={(v) => updateOptions({ colorScheme: v })}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="spectral">Spectral</SelectItem>
                        <SelectItem value="greens">Greens</SelectItem>
                        <SelectItem value="blues">Blues</SelectItem>
                        <SelectItem value="reds">Reds</SelectItem>
                        <SelectItem value="oranges">Oranges</SelectItem>
                        <SelectItem value="purples">Purples</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Show Cell Values</Label>
                    <Switch
                      checked={safeOptions.showCellValues !== false}
                      onCheckedChange={(v) => updateOptions({ showCellValues: v })}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Show Legend</Label>
                    <Switch
                      checked={safeLegend.show !== false}
                      onCheckedChange={(v) =>
                        updateOptions({ legend: { ...safeLegend, show: v, position: safeLegend.position || 'right' } })
                      }
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Cell Border Radius: {safeOptions.cellRadius || 0}px</Label>
                    <Slider
                      value={[safeOptions.cellRadius || 0]}
                      onValueChange={([v]) => updateOptions({ cellRadius: v })}
                      max={10}
                      step={1}
                    />
                  </div>
                </div>
              )}

              {/* Logs Options */}
              {panel.type === 'logs' && (
                <div className="space-y-4 pt-4 border-t">
                  <h4 className="font-medium text-sm">Logs Options</h4>
                  <div className="flex items-center justify-between">
                    <Label>Show Timestamps</Label>
                    <Switch
                      checked={safeOptions.showTimestamps !== false}
                      onCheckedChange={(v) => updateOptions({ showTimestamps: v })}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Show Level Labels</Label>
                    <Switch
                      checked={safeOptions.showLevelLabels !== false}
                      onCheckedChange={(v) => updateOptions({ showLevelLabels: v })}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Wrap Lines</Label>
                    <Switch
                      checked={safeOptions.wrapLines !== false}
                      onCheckedChange={(v) => updateOptions({ wrapLines: v })}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Sort Order</Label>
                    <Select
                      value={safeOptions.sortOrder || 'desc'}
                      onValueChange={(v) => updateOptions({ sortOrder: v as 'asc' | 'desc' })}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="desc">Newest First</SelectItem>
                        <SelectItem value="asc">Oldest First</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}

              {/* Alert List Options */}
              {panel.type === 'alert-list' && (
                <div className="space-y-4 pt-4 border-t">
                  <h4 className="font-medium text-sm">Alert List Options</h4>
                  <div className="space-y-2">
                    <Label>Show States</Label>
                    <Select
                      value={safeOptions.showStates || 'all'}
                      onValueChange={(v) => updateOptions({ showStates: v as 'all' | 'firing' | 'resolved' })}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All</SelectItem>
                        <SelectItem value="firing">Firing Only</SelectItem>
                        <SelectItem value="resolved">Resolved Only</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Show Summary</Label>
                    <Switch
                      checked={safeOptions.showSummary !== false}
                      onCheckedChange={(v) => updateOptions({ showSummary: v })}
                    />
                  </div>
                </div>
              )}

              {/* Sparkline Options */}
              {panel.type === 'sparkline' && (
                <div className="space-y-4 pt-4 border-t">
                  <h4 className="font-medium text-sm">Sparkline Options</h4>
                  <div className="space-y-2">
                    <Label>Line Width: {safeOptions.lineWidth ?? 2}px</Label>
                    <Slider
                      value={[safeOptions.lineWidth ?? 2]}
                      onValueChange={([v]) => updateOptions({ lineWidth: v })}
                      max={5}
                      step={1}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Show Area Fill</Label>
                    <Switch
                      checked={safeOptions.showAreaFill !== false}
                      onCheckedChange={(v) => updateOptions({ showAreaFill: v })}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Show Min/Max Points</Label>
                    <Switch
                      checked={safeOptions.showMinMax || false}
                      onCheckedChange={(v) => updateOptions({ showMinMax: v })}
                    />
                  </div>
                </div>
              )}

              {/* Funnel Options */}
              {panel.type === 'funnel' && (
                <div className="space-y-4 pt-4 border-t">
                  <h4 className="font-medium text-sm">Funnel Options</h4>
                  <div className="space-y-2">
                    <Label>Orientation</Label>
                    <Select
                      value={safeOptions.orientation || 'vertical'}
                      onValueChange={(v) => updateOptions({ orientation: v as 'horizontal' | 'vertical' })}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="vertical">Vertical</SelectItem>
                        <SelectItem value="horizontal">Horizontal</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Show Labels</Label>
                    <Switch
                      checked={safeOptions.showLabels !== false}
                      onCheckedChange={(v) => updateOptions({ showLabels: v })}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Show Values</Label>
                    <Switch
                      checked={safeOptions.showValues !== false}
                      onCheckedChange={(v) => updateOptions({ showValues: v })}
                    />
                  </div>
                </div>
              )}

              {/* Radial/Scatter/Treemap Options */}
              {(panel.type === 'radial' || panel.type === 'scatter' || panel.type === 'treemap') && (
                <div className="space-y-4 pt-4 border-t">
                  <h4 className="font-medium text-sm">{panel.type.charAt(0).toUpperCase() + panel.type.slice(1)} Options</h4>
                  <div className="flex items-center justify-between">
                    <Label>Show Legend</Label>
                    <Switch
                      checked={safeLegend.show !== false}
                      onCheckedChange={(v) =>
                        updateOptions({ legend: { ...safeLegend, show: v, position: safeLegend.position || 'right' } })
                      }
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Show Labels</Label>
                    <Switch
                      checked={safeOptions.showLabels !== false}
                      onCheckedChange={(v) => updateOptions({ showLabels: v })}
                    />
                  </div>
                  {panel.type === 'scatter' && (
                    <div className="space-y-2">
                      <Label>Point Size: {safeOptions.pointSize ?? 5}</Label>
                      <Slider
                        value={[safeOptions.pointSize ?? 5]}
                        onValueChange={([v]) => updateOptions({ pointSize: v })}
                        max={20}
                        step={1}
                      />
                    </div>
                  )}
                </div>
              )}
            </TabsContent>

            {/* Options Tab */}
            <TabsContent value="options" className="mt-0 space-y-4">
              {/* Display Options */}
              <Collapsible open={expandedSections.display} onOpenChange={() => toggleSection('display')}>
                <CollapsibleTrigger className="flex items-center justify-between w-full py-2">
                  <Label className="flex items-center gap-2 cursor-pointer">
                    <Eye className="h-4 w-4" />
                    Display Options
                  </Label>
                  {expandedSections.display ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                </CollapsibleTrigger>
                <CollapsibleContent className="space-y-3 mt-2">
                  <div className="flex items-center justify-between">
                    <Label>Transparent Background</Label>
                    <Switch
                      checked={panel.transparent || false}
                      onCheckedChange={(v) => handleChange({ transparent: v })}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <Label>Show Legend</Label>
                    <Switch
                      checked={safeLegend.show !== false}
                      onCheckedChange={(v) =>
                        updateOptions({ legend: { ...safeLegend, show: v, position: safeLegend.position || 'bottom' } })
                      }
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Tooltip Mode</Label>
                    <Select
                      value={safeOptions.tooltip?.mode || 'single'}
                      onValueChange={(v) => updateOptions({ tooltip: { mode: v as 'single' | 'multi' | 'none' } })}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="single">Single</SelectItem>
                        <SelectItem value="multi">All Series</SelectItem>
                        <SelectItem value="none">None</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </CollapsibleContent>
              </Collapsible>

              {/* Field Config */}
              <Collapsible open={expandedSections.fieldConfig} onOpenChange={() => toggleSection('fieldConfig')}>
                <CollapsibleTrigger className="flex items-center justify-between w-full py-2">
                  <Label className="flex items-center gap-2 cursor-pointer">
                    <Palette className="h-4 w-4" />
                    Field Configuration
                  </Label>
                  {expandedSections.fieldConfig ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                </CollapsibleTrigger>
                <CollapsibleContent className="space-y-3 mt-2">
                  <div className="space-y-2">
                    <Label>Unit</Label>
                    <Select
                      value={safeDefaults.unit || 'none'}
                      onValueChange={(v) => updateFieldConfig({ unit: v })}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {UNIT_OPTIONS.map((group) => (
                          <div key={group.group}>
                            <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground">
                              {group.group}
                            </div>
                            {group.options.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                              </SelectItem>
                            ))}
                          </div>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs">Decimals</Label>
                      <Input
                        type="number"
                        placeholder="Auto"
                        value={safeDefaults.decimals ?? ''}
                        onChange={(e) =>
                          updateFieldConfig({ decimals: e.target.value ? parseInt(e.target.value) : undefined })
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">No Value</Label>
                      <Input
                        placeholder="-"
                        value={safeDefaults.noValue || ''}
                        onChange={(e) => updateFieldConfig({ noValue: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-xs">Min</Label>
                      <Input
                        type="number"
                        placeholder="Auto"
                        value={safeDefaults.min ?? ''}
                        onChange={(e) =>
                          updateFieldConfig({ min: e.target.value ? parseFloat(e.target.value) : undefined })
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Max</Label>
                      <Input
                        type="number"
                        placeholder="Auto"
                        value={safeDefaults.max ?? ''}
                        onChange={(e) =>
                          updateFieldConfig({ max: e.target.value ? parseFloat(e.target.value) : undefined })
                        }
                      />
                    </div>
                  </div>
                </CollapsibleContent>
              </Collapsible>

              {/* Thresholds */}
              <Collapsible open={expandedSections.thresholds} onOpenChange={() => toggleSection('thresholds')}>
                <CollapsibleTrigger className="flex items-center justify-between w-full py-2">
                  <Label className="flex items-center gap-2 cursor-pointer">
                    <Zap className="h-4 w-4" />
                    Thresholds
                  </Label>
                  {expandedSections.thresholds ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                </CollapsibleTrigger>
                <CollapsibleContent className="space-y-3 mt-2">
                  <div className="space-y-2">
                    <Label>Mode</Label>
                    <Select
                      value={safeThresholds.mode || 'absolute'}
                      onValueChange={(v) =>
                        updateFieldConfig({
                          thresholds: {
                            ...safeThresholds,
                            mode: v as 'absolute' | 'percentage',
                          },
                        })
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="absolute">Absolute</SelectItem>
                        <SelectItem value="percentage">Percentage</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    {(safeThresholds.steps || []).map((threshold, idx) => (
                      <div key={idx} className="flex items-center gap-2 p-2 bg-muted/50 rounded-md">
                        <input
                          type="color"
                          value={threshold.color || '#22c55e'}
                          onChange={(e) => updateThreshold(idx, { color: e.target.value })}
                          className="w-8 h-8 rounded border cursor-pointer"
                        />
                        <Input
                          type="number"
                          value={threshold.value ?? 0}
                          onChange={(e) => updateThreshold(idx, { value: parseFloat(e.target.value) || 0 })}
                          className="flex-1"
                        />
                        <Button variant="ghost" size="sm" onClick={() => removeThreshold(idx)}>
                          ×
                        </Button>
                      </div>
                    ))}
                    <Button variant="outline" size="sm" onClick={addThreshold} className="w-full">
                      Add Threshold
                    </Button>
                  </div>
                </CollapsibleContent>
              </Collapsible>

              {/* Links */}
              <Collapsible open={expandedSections.links} onOpenChange={() => toggleSection('links')}>
                <CollapsibleTrigger className="flex items-center justify-between w-full py-2">
                  <Label className="flex items-center gap-2 cursor-pointer">
                    <Link2 className="h-4 w-4" />
                    Panel Links ({panel.links?.length || 0})
                  </Label>
                  {expandedSections.links ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                </CollapsibleTrigger>
                <CollapsibleContent className="space-y-3 mt-2">
                  {(panel.links || []).map((link, idx) => (
                    <div key={idx} className="p-2 bg-muted/50 rounded-md space-y-2">
                      <Input
                        placeholder="Link title"
                        value={link.title}
                        onChange={(e) => {
                          const newLinks = [...(panel.links || [])];
                          newLinks[idx] = { ...link, title: e.target.value };
                          handleChange({ links: newLinks });
                        }}
                      />
                      <Input
                        placeholder="URL"
                        value={link.url}
                        onChange={(e) => {
                          const newLinks = [...(panel.links || [])];
                          newLinks[idx] = { ...link, url: e.target.value };
                          handleChange({ links: newLinks });
                        }}
                      />
                      <div className="flex items-center justify-between">
                        <Label className="text-xs">Open in new tab</Label>
                        <Switch
                          checked={link.targetBlank}
                          onCheckedChange={(v) => {
                            const newLinks = [...(panel.links || [])];
                            newLinks[idx] = { ...link, targetBlank: v };
                            handleChange({ links: newLinks });
                          }}
                        />
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleChange({ links: panel.links?.filter((_, i) => i !== idx) })}
                        className="w-full text-destructive"
                      >
                        Remove link
                      </Button>
                    </div>
                  ))}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      onChange({
                        links: [
                          ...(panel.links || []),
                          { title: '', url: '', targetBlank: true, includeVars: true, includeTime: true },
                        ],
                      })
                    }
                    className="w-full"
                  >
                    Add link
                  </Button>
                </CollapsibleContent>
              </Collapsible>
            </TabsContent>
          </div>
          </ScrollArea>
        </div>
      </Tabs>

      {/* Footer */}
      <div className="shrink-0 flex items-center justify-between gap-2 p-4 border-t bg-muted/30">
        <p className="text-xs text-muted-foreground">Changes apply right away. Save the dashboard to keep them.</p>
        <Button className="min-h-[44px]" onClick={handleDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

export default PanelEditor;
