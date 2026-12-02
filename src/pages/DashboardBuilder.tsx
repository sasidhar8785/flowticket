import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
  PieChart, Pie, Cell, LineChart, Line, AreaChart, Area, RadialBarChart, RadialBar,
  ComposedChart, Scatter
} from 'recharts';
import {
  Plus, Save, Play, RefreshCw, Settings, Trash2, Copy, Move, Maximize2, Minimize2,
  BarChart3, PieChart as PieChartIcon, LineChart as LineChartIcon, Activity, 
  TrendingUp, Hash, Calendar, Clock, Filter, Layout, Grid3X3, LayoutGrid,
  ArrowLeft, Share2, Download, Eye, EyeOff, Loader2, GripVertical, X,
  AlertCircle, CheckCircle, Gauge, Table as TableIcon, FileText
} from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning';
import { UnsavedChangesDialog } from '@/components/common/UnsavedChangesDialog';
import { apiClient } from '@/lib/api-client';

// Color palettes
const CHART_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16'];
const STATUS_COLORS: Record<string, string> = {
  open: '#3b82f6',
  in_progress: '#f59e0b', 
  resolved: '#10b981',
  closed: '#6b7280',
  critical: '#ef4444',
  high: '#f97316',
  medium: '#eab308',
  low: '#22c55e'
};

// Panel types
type PanelType = 'stat' | 'bar' | 'line' | 'pie' | 'area' | 'gauge' | 'table' | 'donut' | 'radial';

interface PanelConfig {
  id: string;
  type: PanelType;
  title: string;
  description?: string;
  query: {
    metric: string;
    groupBy?: string;
    aggregation: 'count' | 'sum' | 'avg' | 'min' | 'max';
    filters?: Record<string, string[]>;
    timeRange?: string;
  };
  visualization: {
    showLegend?: boolean;
    showGrid?: boolean;
    colorScheme?: string;
    valueFormat?: string;
    thresholds?: { value: number; color: string }[];
  };
  position: { x: number; y: number; w: number; h: number };
  refreshInterval?: number;
}

interface Dashboard {
  id?: string;
  name: string;
  description?: string;
  panels: PanelConfig[];
  globalFilters?: Record<string, string[]>;
  timeRange: string;
  autoRefresh: boolean;
  refreshInterval: number;
  layout: 'grid' | 'free';
  created_at?: string;
  updated_at?: string;
}

// Metric options for queries
const METRIC_OPTIONS = [
  { value: 'tickets', label: 'Tickets', fields: ['id', 'status', 'priority', 'category', 'created_at', 'resolved_at'] },
  { value: 'users', label: 'Users', fields: ['id', 'role', 'created_at'] },
  { value: 'sla', label: 'SLA', fields: ['breached', 'met', 'response_time', 'resolution_time'] },
];

const GROUP_BY_OPTIONS = [
  { value: 'status', label: 'Status' },
  { value: 'priority', label: 'Priority' },
  { value: 'category', label: 'Category' },
  { value: 'assigned_to', label: 'Assignee' },
  { value: 'created_date', label: 'Created Date' },
  { value: 'resolved_date', label: 'Resolved Date' },
  { value: 'hour', label: 'Hour of Day' },
  { value: 'day_of_week', label: 'Day of Week' },
  { value: 'month', label: 'Month' },
];

const TIME_RANGE_OPTIONS = [
  { value: '15m', label: 'Last 15 minutes' },
  { value: '1h', label: 'Last 1 hour' },
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: '1y', label: 'Last 1 year' },
  { value: 'custom', label: 'Custom range' },
];

const PANEL_TYPES: { value: PanelType; label: string; icon: React.ReactNode }[] = [
  { value: 'stat', label: 'Stat Card', icon: <Hash className="h-4 w-4" /> },
  { value: 'bar', label: 'Bar Chart', icon: <BarChart3 className="h-4 w-4" /> },
  { value: 'line', label: 'Line Chart', icon: <LineChartIcon className="h-4 w-4" /> },
  { value: 'area', label: 'Area Chart', icon: <Activity className="h-4 w-4" /> },
  { value: 'pie', label: 'Pie Chart', icon: <PieChartIcon className="h-4 w-4" /> },
  { value: 'donut', label: 'Donut Chart', icon: <PieChartIcon className="h-4 w-4" /> },
  { value: 'gauge', label: 'Gauge', icon: <Gauge className="h-4 w-4" /> },
  { value: 'radial', label: 'Radial Bar', icon: <Activity className="h-4 w-4" /> },
  { value: 'table', label: 'Data Table', icon: <TableIcon className="h-4 w-4" /> },
];

// Generate unique ID
const generateId = () => `panel_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

// Default panel template
const createDefaultPanel = (type: PanelType, position: { x: number; y: number }): PanelConfig => ({
  id: generateId(),
  type,
  title: `New ${PANEL_TYPES.find(p => p.value === type)?.label || 'Panel'}`,
  query: {
    metric: 'tickets',
    groupBy: type === 'stat' ? undefined : 'status',
    aggregation: 'count',
    filters: {},
  },
  visualization: {
    showLegend: type !== 'stat' && type !== 'gauge',
    showGrid: type === 'bar' || type === 'line' || type === 'area',
    colorScheme: 'default',
  },
  position: { 
    x: position.x, 
    y: position.y, 
    w: type === 'stat' ? 1 : 2, 
    h: type === 'stat' ? 1 : 2 
  },
});

export default function DashboardBuilder() {
  const [searchParams] = useSearchParams();
  const { toast } = useToast();
  const { user } = useAuth();
  
  // Dashboard state
  const [dashboard, setDashboard] = useState<Dashboard>({
    name: 'New Dashboard',
    description: '',
    panels: [],
    timeRange: '7d',
    autoRefresh: false,
    refreshInterval: 30,
    layout: 'grid',
  });
  
  // UI state
  const [isEditing, setIsEditing] = useState(true);
  const [isDirty, setIsDirty] = useState(false);
  const [selectedPanel, setSelectedPanel] = useState<string | null>(null);

  // Unsaved changes protection
  const { showPrompt, confirmNavigation, cancelNavigation } = useUnsavedChangesWarning({
    when: isDirty && isEditing,
  });
  const [panelData, setPanelData] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(false);
  const [savingDashboard, setSavingDashboard] = useState(false);
  const [showAddPanel, setShowAddPanel] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [refreshTimer, setRefreshTimer] = useState<NodeJS.Timeout | null>(null);
  
  // Load dashboard if ID provided
  useEffect(() => {
    const dashboardId = searchParams.get('id');
    if (dashboardId) {
      loadDashboard(dashboardId);
    }
  }, [searchParams]);
  
  // Auto-refresh handler
  useEffect(() => {
    if (dashboard.autoRefresh && !isEditing) {
      const timer = setInterval(() => {
        refreshAllPanels();
      }, dashboard.refreshInterval * 1000);
      setRefreshTimer(timer);
      return () => clearInterval(timer);
    } else if (refreshTimer) {
      clearInterval(refreshTimer);
      setRefreshTimer(null);
    }
  }, [dashboard.autoRefresh, dashboard.refreshInterval, isEditing]);
  
  // Load dashboard from API
  const loadDashboard = async (id: string) => {
    setLoading(true);
    try {
      const response = await apiClient.fetchRaw(`/api/dashboards/${id}`, {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'x-tenant-id': localStorage.getItem('currentTenantId') || '',
        }
      });
      if (response.ok) {
        const data = await response.json();
        setDashboard(data.data);
        setIsEditing(false);
        // Load data for all panels
        data.data.panels.forEach((panel: PanelConfig) => executePanelQuery(panel));
      }
    } catch (error) {
      console.error('Error loading dashboard:', error);
      toast({ title: 'Error', description: 'Failed to load dashboard', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  };
  
  // Execute query for a panel
  const executePanelQuery = async (panel: PanelConfig) => {
    try {
      // Build query based on panel config
      const queryConfig = {
        metric: panel.query.metric,
        groupBy: panel.query.groupBy,
        aggregation: panel.query.aggregation,
        filters: { ...dashboard.globalFilters, ...panel.query.filters },
        timeRange: panel.query.timeRange || dashboard.timeRange,
      };
      
      const response = await apiClient.fetchRaw('/api/reports/dashboard-query', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'x-tenant-id': localStorage.getItem('currentTenantId') || '',
        },
        body: JSON.stringify(queryConfig),
      });
      
      if (response.ok) {
        const result = await response.json();
        setPanelData(prev => ({ ...prev, [panel.id]: result.data }));
      } else {
        setPanelData(prev => ({ ...prev, [panel.id]: { __error: true } }));
      }
    } catch (error) {
      console.error(`Error executing query for panel ${panel.id}:`, error);
      setPanelData(prev => ({ ...prev, [panel.id]: { __error: true } }));
    }
  };
  
  // Refresh all panels
  const refreshAllPanels = () => {
    dashboard.panels.forEach(panel => executePanelQuery(panel));
  };
  
  // Add new panel
  const addPanel = (type: PanelType) => {
    const newPanel = createDefaultPanel(type, { x: 0, y: dashboard.panels.length });
    setDashboard(prev => ({
      ...prev,
      panels: [...prev.panels, newPanel]
    }));
    setIsDirty(true);
    setSelectedPanel(newPanel.id);
    setShowAddPanel(false);
    executePanelQuery(newPanel);
  };
  
  // Update panel
  const updatePanel = (panelId: string, updates: Partial<PanelConfig>) => {
    setDashboard(prev => ({
      ...prev,
      panels: prev.panels.map(p => p.id === panelId ? { ...p, ...updates } : p)
    }));
    setIsDirty(true);
  };
  
  // Delete panel
  const deletePanel = (panelId: string) => {
    setDashboard(prev => ({
      ...prev,
      panels: prev.panels.filter(p => p.id !== panelId)
    }));
    setIsDirty(true);
    if (selectedPanel === panelId) setSelectedPanel(null);
  };
  
  // Duplicate panel
  const duplicatePanel = (panel: PanelConfig) => {
    const newPanel = {
      ...panel,
      id: generateId(),
      title: `${panel.title} (Copy)`,
      position: { ...panel.position, y: panel.position.y + panel.position.h }
    };
    setDashboard(prev => ({
      ...prev,
      panels: [...prev.panels, newPanel]
    }));
    setIsDirty(true);
    executePanelQuery(newPanel);
  };
  
  // Save dashboard
  const saveDashboard = async () => {
    setSavingDashboard(true);
    try {
      const method = dashboard.id ? 'PUT' : 'POST';
      const url = dashboard.id ? `/api/dashboards/${dashboard.id}` : '/api/dashboards';
      
      const response = await apiClient.fetchRaw(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('flowticket_auth_token')}`,
          'x-tenant-id': localStorage.getItem('currentTenantId') || '',
        },
        body: JSON.stringify(dashboard),
      });
      
      if (response.ok) {
        const result = await response.json();
        setDashboard(prev => ({ ...prev, id: result.data.id }));
        setIsDirty(false); // Clear dirty state after successful save
        toast({ title: 'Success', description: 'Dashboard saved successfully' });
      } else {
        throw new Error('Failed to save');
      }
    } catch (error) {
      console.error('Error saving dashboard:', error);
      toast({ title: 'Error', description: 'Failed to save dashboard', variant: 'destructive' });
    } finally {
      setSavingDashboard(false);
    }
  };
  
  // Render visualization based on panel type
  const renderVisualization = (panel: PanelConfig, data: any) => {
    if (!data) return <div role="status" className="flex items-center justify-center h-full"><Loader2 className="h-6 w-6 animate-spin" aria-label="Loading" /></div>;
    if (data.__error) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
          <span>We couldn't load this panel's data.</span>
          <Button variant="outline" size="sm" className="h-11" onClick={(e) => { e.stopPropagation(); executePanelQuery(panel); }}>
            Try again
          </Button>
        </div>
      );
    }
    
    switch (panel.type) {
      case 'stat':
        return (
          <div className="flex flex-col items-center justify-center h-full">
            <div className="text-4xl font-semibold text-primary">{data.value?.toLocaleString() || 0}</div>
            {data.change !== undefined && (
              <div className={`flex items-center text-sm mt-2 ${data.change >= 0 ? 'text-green-500' : 'text-red-500'}`}>
                <TrendingUp className={`h-4 w-4 mr-1 ${data.change < 0 ? 'rotate-180' : ''}`} />
                {Math.abs(data.change)}% from last period
              </div>
            )}
          </div>
        );
        
      case 'bar':
        return (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
              {panel.visualization.showGrid && <CartesianGrid strokeDasharray="3 3" />}
              <XAxis dataKey="name" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 12 }} />
              <Tooltip />
              {panel.visualization.showLegend && <Legend />}
              <Bar dataKey="value" fill={CHART_COLORS[0]} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        );
        
      case 'line':
        return (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
              {panel.visualization.showGrid && <CartesianGrid strokeDasharray="3 3" />}
              <XAxis dataKey="name" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 12 }} />
              <Tooltip />
              {panel.visualization.showLegend && <Legend />}
              <Line type="monotone" dataKey="value" stroke={CHART_COLORS[0]} strokeWidth={2} dot={{ r: 4 }} />
            </LineChart>
          </ResponsiveContainer>
        );
        
      case 'area':
        return (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
              {panel.visualization.showGrid && <CartesianGrid strokeDasharray="3 3" />}
              <XAxis dataKey="name" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 12 }} />
              <Tooltip />
              {panel.visualization.showLegend && <Legend />}
              <Area type="monotone" dataKey="value" stroke={CHART_COLORS[0]} fill={CHART_COLORS[0]} fillOpacity={0.3} />
            </AreaChart>
          </ResponsiveContainer>
        );
        
      case 'pie':
      case 'donut': {
        const pieHeight = 220;
        const pieWidth = 400;
        return (
          <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '220px' }}>
            <PieChart width={pieWidth} height={pieHeight} margin={{ top: 10, right: 10, bottom: 20, left: 10 }}>
              <Pie
                data={data}
                cx="45%"
                cy="45%"
                innerRadius={panel.type === 'donut' ? '50%' : 0}
                outerRadius="65%"
                paddingAngle={2}
                dataKey="value"
                nameKey="name"
                label={false}
              >
                {data.map((entry: any, index: number) => (
                  <Cell key={`cell-${index}`} fill={STATUS_COLORS[entry.name?.toLowerCase()] || CHART_COLORS[index % CHART_COLORS.length]} />
                ))}
              </Pie>
              <Tooltip formatter={(value: any) => [`${value} tickets`, 'Count']} />
              {panel.visualization.showLegend && (
                <Legend 
                  layout="horizontal" 
                  align="center" 
                  verticalAlign="bottom"
                  iconType="circle"
                  iconSize={8}
                  wrapperStyle={{ paddingTop: '10px', fontSize: '12px' }}
                />
              )}
            </PieChart>
          </div>
        );
      }

      case 'gauge': {
        const gaugeValue = Array.isArray(data) ? data.reduce((sum: number, d: any) => sum + (d.value || 0), 0) : (data.value || 0);
        const maxValue = 100;
        const percentage = Math.min((gaugeValue / maxValue) * 100, 100);
        return (
          <div className="flex flex-col items-center justify-center h-full">
            <div className="relative w-32 h-16 overflow-hidden">
              <div className="absolute w-32 h-32 rounded-full border-8 border-border" style={{ borderTopColor: 'transparent', borderLeftColor: 'transparent', transform: 'rotate(45deg)' }} />
              <div 
                className="absolute w-32 h-32 rounded-full border-8 border-blue-500" 
                style={{ 
                  borderTopColor: 'transparent', 
                  borderLeftColor: 'transparent', 
                  transform: `rotate(${45 + (percentage * 1.8)}deg)`,
                  transition: 'transform 0.5s ease-out'
                }} 
              />
            </div>
            <div className="text-2xl font-semibold mt-2">{gaugeValue}</div>
            <div className="text-sm text-muted-foreground">{percentage.toFixed(0)}%</div>
          </div>
        );
      }

      case 'radial':
        return (
          <ResponsiveContainer width="100%" height="100%">
            <RadialBarChart cx="50%" cy="50%" innerRadius="20%" outerRadius="90%" data={data} startAngle={180} endAngle={0}>
              <RadialBar dataKey="value" cornerRadius={5} fill={CHART_COLORS[0]} />
              <Tooltip />
              {panel.visualization.showLegend && <Legend />}
            </RadialBarChart>
          </ResponsiveContainer>
        );
        
      case 'table':
        return (
          <div className="overflow-auto h-full">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 sticky top-0">
                <tr>
                  {Object.keys(data[0] || {}).map(key => (
                    <th key={key} className="px-3 py-2 text-left font-medium">{key}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.slice(0, 10).map((row: any, i: number) => (
                  <tr key={i} className="border-b border-muted/30 hover:bg-muted/20">
                    {Object.values(row).map((val: any, j: number) => (
                      <td key={j} className="px-3 py-2">{typeof val === 'number' ? val.toLocaleString() : String(val)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
        
      default:
        return <div className="flex items-center justify-center h-full text-muted-foreground">Unknown chart type</div>;
    }
  };
  
  // Render panel
  const renderPanel = (panel: PanelConfig) => {
    const isSelected = selectedPanel === panel.id;
    const data = panelData[panel.id];
    
    const gridColSpan = `col-span-${Math.min(panel.position.w, 4)}`;
    const gridRowSpan = panel.position.h > 1 ? `row-span-${Math.min(panel.position.h, 3)}` : '';
    const minHeight = panel.type === 'stat' ? 'min-h-[120px]' : 'min-h-[250px]';
    
    return (
      <Card 
        key={panel.id}
        className={`group ${gridColSpan} ${gridRowSpan} ${minHeight} transition-all ${
          isSelected ? 'ring-2 ring-primary' : ''
        } ${isEditing ? 'cursor-pointer hover:ring-1 hover:ring-primary/50' : ''}`}
        onClick={() => isEditing && setSelectedPanel(panel.id)}
      >
        <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
          <div className="flex-1">
            <CardTitle className="text-sm font-medium">{panel.title}</CardTitle>
            {panel.description && <CardDescription className="text-xs">{panel.description}</CardDescription>}
          </div>
          {isEditing && (
            <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
              <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Duplicate ${panel.title}`} onClick={(e) => { e.stopPropagation(); duplicatePanel(panel); }}>
                <Copy className="h-3 w-3" />
              </Button>
              <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" aria-label={`Delete ${panel.title}`} onClick={(e) => { e.stopPropagation(); deletePanel(panel.id); }}>
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          )}
        </CardHeader>
        <CardContent className="pt-0 h-[calc(100%-60px)]">
          {renderVisualization(panel, data)}
        </CardContent>
      </Card>
    );
  };
  
  // Panel editor sidebar
  const renderPanelEditor = () => {
    const panel = dashboard.panels.find(p => p.id === selectedPanel);
    if (!panel) return null;
    
    return (
      <div className="w-80 border-l bg-muted/20 p-4 space-y-4 overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">Edit Panel</h3>
          <Button variant="ghost" size="icon" onClick={() => setSelectedPanel(null)}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Title</Label>
            <Input 
              value={panel.title} 
              onChange={(e) => updatePanel(panel.id, { title: e.target.value })}
            />
          </div>
          
          <div className="space-y-2">
            <Label>Description</Label>
            <Textarea 
              value={panel.description || ''} 
              onChange={(e) => updatePanel(panel.id, { description: e.target.value })}
              rows={2}
            />
          </div>
          
          <div className="space-y-2">
            <Label>Visualization Type</Label>
            <Select 
              value={panel.type} 
              onValueChange={(v: PanelType) => updatePanel(panel.id, { type: v })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PANEL_TYPES.map(type => (
                  <SelectItem key={type.value} value={type.value}>
                    <div className="flex items-center gap-2">
                      {type.icon}
                      {type.label}
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          
          <div className="border-t pt-4">
            <h4 className="font-medium mb-3">Query Configuration</h4>
            
            <div className="space-y-3">
              <div className="space-y-2">
                <Label>Metric</Label>
                <Select 
                  value={panel.query.metric} 
                  onValueChange={(v) => updatePanel(panel.id, { query: { ...panel.query, metric: v } })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {METRIC_OPTIONS.map(m => (
                      <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              
              {panel.type !== 'stat' && (
                <div className="space-y-2">
                  <Label>Group By</Label>
                  <Select 
                    value={panel.query.groupBy || ''} 
                    onValueChange={(v) => updatePanel(panel.id, { query: { ...panel.query, groupBy: v } })}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select grouping" />
                    </SelectTrigger>
                    <SelectContent>
                      {GROUP_BY_OPTIONS.map(g => (
                        <SelectItem key={g.value} value={g.value}>{g.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              
              <div className="space-y-2">
                <Label>Aggregation</Label>
                <Select 
                  value={panel.query.aggregation} 
                  onValueChange={(v: any) => updatePanel(panel.id, { query: { ...panel.query, aggregation: v } })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="count">Count</SelectItem>
                    <SelectItem value="sum">Sum</SelectItem>
                    <SelectItem value="avg">Average</SelectItem>
                    <SelectItem value="min">Minimum</SelectItem>
                    <SelectItem value="max">Maximum</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
          
          <div className="border-t pt-4">
            <h4 className="font-medium mb-3">Visualization Options</h4>
            
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <Label>Show Legend</Label>
                <Switch 
                  checked={panel.visualization.showLegend} 
                  onCheckedChange={(v) => updatePanel(panel.id, { visualization: { ...panel.visualization, showLegend: v } })}
                />
              </div>
              
              <div className="flex items-center justify-between">
                <Label>Show Grid</Label>
                <Switch 
                  checked={panel.visualization.showGrid} 
                  onCheckedChange={(v) => updatePanel(panel.id, { visualization: { ...panel.visualization, showGrid: v } })}
                />
              </div>
              
              <div className="space-y-2">
                <Label>Panel Width (1-4 columns)</Label>
                <Slider 
                  value={[panel.position.w]} 
                  min={1} 
                  max={4} 
                  step={1}
                  onValueChange={([v]) => updatePanel(panel.id, { position: { ...panel.position, w: v } })}
                />
              </div>
              
              <div className="space-y-2">
                <Label>Panel Height (1-3 rows)</Label>
                <Slider 
                  value={[panel.position.h]} 
                  min={1} 
                  max={3} 
                  step={1}
                  onValueChange={([v]) => updatePanel(panel.id, { position: { ...panel.position, h: v } })}
                />
              </div>
            </div>
          </div>
          
          <div className="border-t pt-4">
            <Button 
              className="w-full" 
              onClick={() => executePanelQuery(panel)}
            >
              <RefreshCw className="h-4 w-4 mr-2" />
              Refresh Data
            </Button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="h-screen flex flex-col bg-background">
      {/* Header */}
      <div className="border-b bg-card px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-4">
          <Button variant="ghost" size="icon" onClick={() => window.history.back()}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          
          {isEditing ? (
            <Input 
              value={dashboard.name}
              onChange={(e) => setDashboard(prev => ({ ...prev, name: e.target.value }))}
              className="w-full text-lg font-semibold sm:w-64"
            />
          ) : (
            <h1 className="text-lg font-semibold">{dashboard.name}</h1>
          )}
          
          {dashboard.autoRefresh && !isEditing && (
            <Badge variant="secondary" className="gap-1">
              <RefreshCw className="h-3 w-3 animate-spin" />
              Auto-refresh: {dashboard.refreshInterval}s
            </Badge>
          )}
        </div>
        
        <div className="flex flex-wrap items-center gap-2">
          {/* Time Range Selector */}
          <Select value={dashboard.timeRange} onValueChange={(v) => setDashboard(prev => ({ ...prev, timeRange: v }))}>
            <SelectTrigger className="w-40">
              <Clock className="h-4 w-4 mr-2" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TIME_RANGE_OPTIONS.map(t => (
                <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          
          <Button variant="outline" onClick={refreshAllPanels}>
            <RefreshCw className="h-4 w-4 mr-2" />
            Refresh
          </Button>
          
          <Button variant="outline" onClick={() => setShowSettings(true)}>
            <Settings className="h-4 w-4" />
          </Button>
          
          {isEditing ? (
            <>
              <Button variant="outline" onClick={() => setShowAddPanel(true)}>
                <Plus className="h-4 w-4 mr-2" />
                Add Panel
              </Button>
              <Button onClick={saveDashboard} disabled={savingDashboard}>
                {savingDashboard ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
                Save
              </Button>
              <Button variant="secondary" onClick={() => setIsEditing(false)}>
                <Eye className="h-4 w-4 mr-2" />
                Preview
              </Button>
            </>
          ) : (
            <Button onClick={() => setIsEditing(true)}>
              <Settings className="h-4 w-4 mr-2" />
              Edit
            </Button>
          )}
        </div>
      </div>
      
      {/* Main Content */}
      <div className="flex-1 flex overflow-hidden">
        {/* Dashboard Grid */}
        <div className="flex-1 p-4 overflow-auto">
          {dashboard.panels.length === 0 ? (
            <div className="h-full flex items-center justify-center">
              <div className="text-center">
                <LayoutGrid className="h-16 w-16 text-muted-foreground mx-auto mb-4" />
                <h3 className="text-lg font-medium mb-2">No panels yet</h3>
                <p className="text-muted-foreground mb-4">
                  Add panels to build your dashboard with charts, stats, and tables.
                </p>
                <Button onClick={() => setShowAddPanel(true)}>
                  <Plus className="h-4 w-4 mr-2" />
                  Add Your First Panel
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-4 gap-4 auto-rows-auto">
              {dashboard.panels.map(renderPanel)}
            </div>
          )}
        </div>
        
        {/* Panel Editor Sidebar */}
        {isEditing && selectedPanel && renderPanelEditor()}
      </div>
      
      {/* Add Panel Dialog */}
      <Dialog open={showAddPanel} onOpenChange={setShowAddPanel}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Add Panel</DialogTitle>
            <DialogDescription>Choose a visualization type for your new panel</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-3 gap-4 py-4">
            {PANEL_TYPES.map(type => (
              <Card 
                key={type.value}
                className="cursor-pointer hover:border-primary transition-colors"
                onClick={() => addPanel(type.value)}
              >
                <CardContent className="pt-6 text-center">
                  <div className="w-12 h-12 rounded-lg bg-primary/10 flex items-center justify-center mx-auto mb-3">
                    {type.icon}
                  </div>
                  <p className="font-medium">{type.label}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      
      {/* Dashboard Settings Dialog */}
      <Dialog open={showSettings} onOpenChange={setShowSettings}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Dashboard Settings</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Dashboard Name</Label>
              <Input 
                value={dashboard.name}
                onChange={(e) => {
                  setDashboard(prev => ({ ...prev, name: e.target.value }));
                  setIsDirty(true);
                }}
              />
            </div>
            <div className="space-y-2">
              <Label>Description</Label>
              <Textarea 
                value={dashboard.description || ''}
                onChange={(e) => {
                  setDashboard(prev => ({ ...prev, description: e.target.value }));
                  setIsDirty(true);
                }}
                rows={3}
              />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <Label>Auto Refresh</Label>
                <p className="text-sm text-muted-foreground">Automatically refresh all panels</p>
              </div>
              <Switch 
                checked={dashboard.autoRefresh}
                onCheckedChange={(v) => {
                  setDashboard(prev => ({ ...prev, autoRefresh: v }));
                  setIsDirty(true);
                }}
              />
            </div>
            {dashboard.autoRefresh && (
              <div className="space-y-2">
                <Label>Refresh Interval (seconds)</Label>
                <Select 
                  value={String(dashboard.refreshInterval)}
                  onValueChange={(v) => {
                    setDashboard(prev => ({ ...prev, refreshInterval: parseInt(v) }));
                    setIsDirty(true);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="10">10 seconds</SelectItem>
                    <SelectItem value="30">30 seconds</SelectItem>
                    <SelectItem value="60">1 minute</SelectItem>
                    <SelectItem value="300">5 minutes</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button onClick={() => setShowSettings(false)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Unsaved Changes Dialog */}
      <UnsavedChangesDialog
        open={showPrompt}
        onConfirm={confirmNavigation}
        onCancel={cancelNavigation}
      />
    </div>
  );
}
