import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  BarChart, Bar, LineChart, Line, AreaChart, Area, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
  RadialBarChart, RadialBar, Treemap, ScatterChart, Scatter, FunnelChart, Funnel, LabelList
} from 'recharts';
import { MoreHorizontal, RefreshCw, Maximize2, Copy, Trash2, Edit, AlertCircle, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { renderRichContent } from '@/lib/safe-content';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { COLOR_PALETTES } from '@/lib/dashboard-schemas';
import type { DashboardPanel } from '@/types/dashboard.types';
import { useDashboard } from '@/contexts/DashboardContext';
import { apiClient } from '@/lib/api-client';

interface DashboardPanelViewProps {
  panel: DashboardPanel;
  isEditing: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
}

export function DashboardPanelView({
  panel: rawPanel,
  isEditing,
  isSelected,
  onSelect,
  onEdit,
  onDelete,
  onDuplicate,
}: DashboardPanelViewProps) {
  // Ensure panel has all required properties with safe defaults
  const panel: DashboardPanel = {
    ...rawPanel,
    options: rawPanel.options || {},
    fieldConfig: rawPanel.fieldConfig || { defaults: {}, overrides: [] },
    queries: rawPanel.queries || [],
  };
  
  // Safe accessors
  const safeOptions = panel.options || {};
  const safeFieldConfig = panel.fieldConfig || { defaults: {}, overrides: [] };
  const safeDefaults = safeFieldConfig.defaults || {};
  
  const { timeRange, variableValues, interpolateVariables } = useDashboard();
  const [data, setData] = useState<Record<string, unknown>[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const token = localStorage.getItem('flowticket_auth_token');
  const tenantId = localStorage.getItem('currentTenantId') || '';

  const fetchPanelData = useCallback(async () => {
    if (panel.type === 'text') {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const response = await apiClient.fetchRaw('/api/dashboards/query', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
          'x-tenant-id': tenantId,
        },
        body: JSON.stringify({
          queries: panel.queries.map(q => ({
            ...q,
            filters: q.filters.map(f => ({
              ...f,
              value: typeof f.value === 'string' ? interpolateVariables(f.value) : f.value,
            })),
          })),
          timeRange,
          variables: variableValues,
        }),
      });

      const result = await response.json();
      if (result.success) {
        setData(result.data || []);
      } else {
        console.error(`[Panel ${panel.id}] Error:`, result.error);
        setError(result.error || 'Failed to fetch data');
      }
    } catch (err) {
      console.error(`[Panel ${panel.id}] Network error:`, err);
      setError('Network error');
    } finally {
      setIsLoading(false);
    }
  }, [panel.queries, panel.type, timeRange, variableValues, interpolateVariables, token, tenantId]);

  useEffect(() => {
    fetchPanelData();

    // Listen for dashboard refresh events
    const handleRefresh = () => fetchPanelData();
    window.addEventListener('dashboard-refresh', handleRefresh);
    return () => window.removeEventListener('dashboard-refresh', handleRefresh);
  }, [fetchPanelData]);

  const toggleFullscreen = () => {
    if (!isFullscreen && containerRef.current) {
      containerRef.current.requestFullscreen?.();
    } else {
      document.exitFullscreen?.();
    }
    setIsFullscreen(!isFullscreen);
  };

  const getThresholdColor = (value: number): string => {
    const thresholds = safeDefaults.thresholds?.steps || [];
    if (thresholds.length === 0) return COLOR_PALETTES.default[0];
    
    const sorted = [...thresholds].sort((a, b) => b.value - a.value);
    for (const t of sorted) {
      if (value >= t.value) return t.color;
    }
    return COLOR_PALETTES.default[0];
  };

  const formatValue = (value: number | string): string => {
    if (typeof value !== 'number') return String(value);
    
    const unit = safeDefaults.unit;
    const decimals = safeDefaults.decimals ?? 2;
    
    const formatted = value.toFixed(decimals);
    
    switch (unit) {
      case 'percent':
        return `${formatted}%`;
      case 'ms':
        return `${formatted}ms`;
      case 's':
        return `${formatted}s`;
      case 'bytes':
        if (value > 1073741824) return `${(value / 1073741824).toFixed(decimals)}GB`;
        if (value > 1048576) return `${(value / 1048576).toFixed(decimals)}MB`;
        if (value > 1024) return `${(value / 1024).toFixed(decimals)}KB`;
        return `${formatted}B`;
      case 'currencyUSD':
        return `$${Number(formatted).toLocaleString()}`;
      default:
        return formatted;
    }
  };

  const renderVisualization = () => {
    if (isLoading) {
      return (
        <div className="flex items-center justify-center h-full">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      );
    }

    if (error) {
      return (
        <div className="flex flex-col items-center justify-center h-full text-destructive">
          <AlertCircle className="h-8 w-8 mb-2" />
          <p className="text-sm">{error}</p>
        </div>
      );
    }

    if (panel.type === 'text') {
      return (
        <div className="prose prose-sm dark:prose-invert max-w-none p-4">
          {/* Panel text is user authored: always passed through the allow-list sanitizer (markdown or HTML) */}
          <div dangerouslySetInnerHTML={{ __html: renderRichContent(panel.options.content) }} />
        </div>
      );
    }

    if (!data || data.length === 0) {
      return (
        <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-2">
          <p>No data</p>
          <p className="text-xs">Panel: {panel.id}, Type: {panel.type}</p>
        </div>
      );
    }


    const colors = COLOR_PALETTES.default;

    switch (panel.type) {
      case 'stat':
      case 'metric': {
        const value = data[0]?.value ?? data[0]?.count ?? 0;
        const numValue = typeof value === 'number' ? value : parseFloat(String(value)) || 0;
        return (
          <div className="flex flex-col items-center justify-center h-full">
            <span
              className="text-4xl font-semibold"
              style={{ color: safeOptions.colorMode === 'value' ? getThresholdColor(numValue) : undefined }}
            >
              {formatValue(numValue)}
            </span>
            {data[0]?.label && (
              <span className="text-sm text-muted-foreground mt-1">{String(data[0].label)}</span>
            )}
          </div>
        );
      }

      case 'gauge': {
        const value = data[0]?.value ?? data[0]?.count ?? 0;
        const numValue = typeof value === 'number' ? value : parseFloat(String(value)) || 0;
        const max = safeDefaults.max || 100;
        const percentage = (numValue / max) * 100;
        
        return (
          <div className="flex flex-col items-center justify-center h-full">
            <div className="relative w-32 h-32">
              <svg className="w-full h-full transform -rotate-90">
                <circle
                  cx="64"
                  cy="64"
                  r="56"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="12"
                  className="text-muted"
                />
                <circle
                  cx="64"
                  cy="64"
                  r="56"
                  fill="none"
                  stroke={getThresholdColor(numValue)}
                  strokeWidth="12"
                  strokeDasharray={`${(percentage / 100) * 352} 352`}
                  strokeLinecap="round"
                />
              </svg>
              <div className="absolute inset-0 flex items-center justify-center">
                <span className="text-2xl font-semibold">{formatValue(numValue)}</span>
              </div>
            </div>
          </div>
        );
      }

      case 'bar':
        return (
          <div className="w-full h-full" style={{ minHeight: '200px' }}>
            <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={data}
              layout={safeOptions.orientation === 'horizontal' ? 'vertical' : 'horizontal'}
            >
              <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
              {safeOptions.orientation === 'horizontal' ? (
                <>
                  <XAxis type="number" />
                  <YAxis dataKey="name" type="category" width={100} />
                </>
              ) : (
                <>
                  <XAxis dataKey="name" />
                  <YAxis />
                </>
              )}
              <Tooltip
                contentStyle={{ backgroundColor: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))' }}
              />
              {safeOptions.legend?.show !== false && <Legend />}
              <Bar
                dataKey="value"
                fill={colors[0]}
                stackId={safeOptions.stacking !== 'none' ? 'stack' : undefined}
              />
            </BarChart>
          </ResponsiveContainer>
          </div>
        );

      case 'line':
        return (
          <div className="w-full h-full" style={{ minHeight: '200px' }}>
            <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data}>
              <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
              <XAxis dataKey="name" />
              <YAxis />
              <Tooltip
                contentStyle={{ backgroundColor: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))' }}
              />
              {safeOptions.legend?.show !== false && <Legend />}
              <Line
                type="monotone"
                dataKey="value"
                stroke={colors[0]}
                strokeWidth={safeOptions.lineWidth || 2}
                dot={safeOptions.showPoints !== 'never'}
              />
            </LineChart>
          </ResponsiveContainer>
          </div>
        );

      case 'area':
        return (
          <div className="w-full h-full" style={{ minHeight: '200px' }}>
            <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data}>
              <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
              <XAxis dataKey="name" />
              <YAxis />
              <Tooltip
                contentStyle={{ backgroundColor: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))' }}
              />
              {safeOptions.legend?.show !== false && <Legend />}
              <Area
                type="monotone"
                dataKey="value"
                stroke={colors[0]}
                fill={colors[0]}
                fillOpacity={(safeOptions.fillOpacity || 40) / 100}
                stackId={safeOptions.stacking !== 'none' ? 'stack' : undefined}
              />
            </AreaChart>
          </ResponsiveContainer>
          </div>
        );

      case 'pie':
      case 'donut': {
        // Ensure data has correct format
        const pieData = data.map((item: any) => ({
          name: String(item.name || item.label || 'Unknown'),
          value: Number(item.value || item.count || 0)
        }));
        
        return (
          <div className="w-full h-full" style={{ minHeight: '200px' }}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={pieData}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="45%"
                  outerRadius="60%"
                  innerRadius={panel.type === 'donut' ? "35%" : 0}
                  fill="#8884d8"
                >
                  {pieData.map((entry: any, index: number) => (
                    <Cell key={`cell-${index}`} fill={colors[index % colors.length]} />
                  ))}
                </Pie>
                <Tooltip 
                  contentStyle={{ 
                    backgroundColor: 'hsl(var(--popover))', 
                    border: '1px solid hsl(var(--border))' 
                  }}
                />
                <Legend 
                  layout="horizontal"
                  verticalAlign="bottom" 
                  align="center"
                  iconType="circle"
                  iconSize={8}
                  wrapperStyle={{ paddingTop: '5px', fontSize: '11px' }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
        );
      }

      case 'radial':
        return (
          <div className="w-full h-full" style={{ minHeight: '200px' }}>
            <ResponsiveContainer width="100%" height="100%">
              <RadialBarChart
                cx="50%"
                cy="50%"
                innerRadius="20%"
                outerRadius="90%"
                barSize={20}
                data={data}
              >
                <RadialBar
                  dataKey="value"
                  cornerRadius={10}
                  fill={colors[0]}
                />
                <Tooltip
                  contentStyle={{ backgroundColor: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))' }}
                />
                {safeOptions.legend?.show !== false && <Legend />}
              </RadialBarChart>
            </ResponsiveContainer>
          </div>
        );

      case 'treemap':
        return (
          <div className="w-full h-full" style={{ minHeight: '200px' }}>
            <ResponsiveContainer width="100%" height="100%">
              <Treemap
                data={data}
                dataKey="value"
                nameKey="name"
                aspectRatio={4 / 3}
                stroke="#fff"
                fill={colors[0]}
              />
            </ResponsiveContainer>
          </div>
        );

      case 'scatter':
        return (
          <ResponsiveContainer width="100%" height="100%">
            <ScatterChart>
              <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
              <XAxis dataKey="x" type="number" name="X" />
              <YAxis dataKey="y" type="number" name="Y" />
              <Tooltip
                contentStyle={{ backgroundColor: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))' }}
              />
              <Scatter data={data} fill={colors[0]} />
            </ScatterChart>
          </ResponsiveContainer>
        );

      case 'funnel':
        return (
          <div className="w-full h-full" style={{ minHeight: '200px' }}>
            <ResponsiveContainer width="100%" height="100%">
              <FunnelChart>
                <Tooltip
                  contentStyle={{ backgroundColor: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))' }}
                />
                <Funnel dataKey="value" data={data} isAnimationActive>
                  <LabelList position="right" fill="#000" stroke="none" dataKey="name" />
                  {data.map((_, index) => (
                    <Cell key={`cell-${index}`} fill={colors[index % colors.length]} />
                  ))}
                </Funnel>
              </FunnelChart>
            </ResponsiveContainer>
          </div>
        );

      case 'table': {
        const columns = data.length > 0 ? Object.keys(data[0]) : [];
        return (
          <div className="h-full overflow-auto">
            <Table>
              {safeOptions.showHeader !== false && (
                <TableHeader>
                  <TableRow>
                    {columns.map((col) => (
                      <TableHead key={col} className="capitalize">
                        {col.replace(/_/g, ' ')}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
              )}
              <TableBody>
                {data.slice(0, 100).map((row, idx) => (
                  <TableRow key={idx}>
                    {columns.map((col) => (
                      <TableCell key={col}>
                        {typeof row[col] === 'number' ? formatValue(row[col] as number) : String(row[col] ?? '')}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        );
      }

      case 'logs':
        return (
          <div className="h-full overflow-auto font-mono text-xs">
            {data.map((log, idx) => (
              <div
                key={idx}
                className={cn(
                  'px-2 py-1 border-b border-border/50',
                  log.level === 'error' && 'bg-destructive/10 text-destructive',
                  log.level === 'warn' && 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
                  log.level === 'info' && 'text-blue-500'
                )}
              >
                <span className="text-muted-foreground">{String(log.timestamp || '')}</span>{' '}
                <Badge variant="outline" className="text-xs px-1">
                  {String(log.level || 'info').toUpperCase()}
                </Badge>{' '}
                <span>{String(log.message || '')}</span>
              </div>
            ))}
          </div>
        );

      case 'alert-list':
        return (
          <div className="h-full overflow-auto space-y-2 p-2">
            {data.map((alert, idx) => (
              <div
                key={idx}
                className={cn(
                  'p-2 rounded-md border',
                  alert.severity === 'critical' && 'border-red-500 bg-red-500/10',
                  alert.severity === 'warning' && 'border-yellow-500 bg-yellow-500/10',
                  alert.severity === 'info' && 'border-blue-500 bg-blue-500/10'
                )}
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium">{String(alert.name || '')}</span>
                  <Badge variant={alert.state === 'firing' ? 'destructive' : 'secondary'}>
                    {String(alert.state || '')}
                  </Badge>
                </div>
                <p className="text-sm text-muted-foreground mt-1">{String(alert.summary || '')}</p>
              </div>
            ))}
          </div>
        );

      case 'heatmap': {
        // Convert grouped data to heatmap grid format
        // If data has x,y coordinates, use as-is. Otherwise convert from grouped data
        const hasCoordinates = data.length > 0 && 'x' in data[0] && 'y' in data[0];
        
        if (!hasCoordinates) {
          // Convert grouped data (e.g., by status) to heatmap grid
          // Create a simple grid where x=index, y=category
          const heatmapData = data.map((item: any, index: number) => ({
            x: index,
            y: 0,
            z: item.value || item.count || 0,
            name: item.name || item.label || `Item ${index}`
          }));
          
          return (
            <div className="w-full h-full" style={{ minHeight: '200px' }}>
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                  <XAxis dataKey="x" type="number" name="Category" />
                  <YAxis dataKey="y" type="number" hide />
                  <Tooltip
                    contentStyle={{ backgroundColor: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))' }}
                    content={({ payload }) => {
                      if (!payload || payload.length === 0) return null;
                      const item = payload[0].payload;
                      return (
                        <div className="bg-popover border border-border rounded p-2 text-sm">
                          <p className="font-medium">{item.name}</p>
                          <p className="text-muted-foreground">Value: {item.z}</p>
                        </div>
                      );
                    }}
                  />
                  <Scatter data={heatmapData} fill={colors[0]} shape="square">
                    {heatmapData.map((entry: any, index: number) => {
                      const intensity = entry.z || 0;
                      const maxIntensity = Math.max(...heatmapData.map((d: any) => d.z || 0));
                      const opacity = Math.max(0.2, intensity / maxIntensity);
                      return <Cell key={`cell-${index}`} fill={colors[index % colors.length]} fillOpacity={opacity} />;
                    })}
                  </Scatter>
                </ScatterChart>
              </ResponsiveContainer>
            </div>
          );
        }
        
        // Original heatmap with x,y coordinates
        return (
          <div className="w-full h-full" style={{ minHeight: '200px' }}>
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart>
                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                <XAxis dataKey="x" name="X" />
                <YAxis dataKey="y" name="Y" />
                <Tooltip
                  contentStyle={{ backgroundColor: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))' }}
                  cursor={{ strokeDasharray: '3 3' }}
                />
                <Scatter data={data} fill={colors[0]} shape="square">
                  {data.map((entry: any, index: number) => {
                    const intensity = entry.value || entry.z || 0;
                    const maxIntensity = Math.max(...data.map((d: any) => d.value || d.z || 0));
                    const opacity = Math.max(0.2, intensity / maxIntensity);
                    return <Cell key={`cell-${index}`} fill={colors[0]} fillOpacity={opacity} />;
                  })}
                </Scatter>
              </ScatterChart>
            </ResponsiveContainer>
          </div>
        );
      }

      case 'sparkline':
        return (
          <div className="w-full h-full flex items-center" style={{ minHeight: '60px' }}>
            <ResponsiveContainer width="100%" height={60}>
              <LineChart data={data}>
                <Line 
                  type="monotone" 
                  dataKey="value" 
                  stroke={colors[0]} 
                  strokeWidth={2}
                  dot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        );

      case 'sankey':
        return (
          <div className="flex items-center justify-center h-full text-muted-foreground">
            <p>Sankey diagram requires specialized library (not available in Recharts)</p>
          </div>
        );

      default:
        return (
          <div className="flex items-center justify-center h-full text-muted-foreground">
            <p>Unsupported visualization: {panel.type}</p>
          </div>
        );
    }
  };

  return (
    <Card
      ref={containerRef}
      className={cn(
        'h-full flex flex-col overflow-hidden transition-all',
        isSelected && isEditing && 'ring-2 ring-primary',
        panel.transparent && 'bg-transparent border-none shadow-none'
      )}
      onClick={isEditing ? onSelect : undefined}
    >
      <CardHeader className="py-2 px-3 flex-row items-center justify-between space-y-0">
        <CardTitle className="text-sm font-medium truncate">{panel.title}</CardTitle>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" className="-my-3 h-11 w-11" aria-label={`Refresh ${panel.title}`} onClick={() => fetchPanelData()}>
            <RefreshCw className={cn('h-3 w-3', isLoading && 'animate-spin')} />
          </Button>
          {isEditing && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="-my-3 h-11 w-11" aria-label={`Panel options for ${panel.title}`}>
                  <MoreHorizontal className="h-3 w-3" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={onEdit}>
                  <Edit className="h-4 w-4 mr-2" /> Edit
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onDuplicate}>
                  <Copy className="h-4 w-4 mr-2" /> Duplicate
                </DropdownMenuItem>
                <DropdownMenuItem onClick={toggleFullscreen}>
                  <Maximize2 className="h-4 w-4 mr-2" /> Fullscreen
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={onDelete} className="text-destructive">
                  <Trash2 className="h-4 w-4 mr-2" /> Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex-1 p-3 pt-0" style={{ minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {renderVisualization()}
      </CardContent>
    </Card>
  );
}

export default DashboardPanelView;
