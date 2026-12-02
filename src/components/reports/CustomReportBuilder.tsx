import React, { useState, useEffect, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { useToast } from '@/hooks/use-toast';
import {
  BarChart, Bar, LineChart, Line, PieChart, Pie, AreaChart, Area,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, Cell
} from 'recharts';
import {
  Plus,
  Save,
  Eye,
  Filter,
  Columns,
  Settings,
  PlayCircle,
  Download,
  Clock,
  Calendar,
  CheckCircle,
  Loader2,
  TrendingUp,
  TrendingDown
} from 'lucide-react';
import customReportBuilderService, {
  CustomReportDefinition,
  CustomReportConfiguration,
  CustomReportResult,
  ReportTemplate,
  SavedCustomReport
} from '@/services/customReportBuilderService';

// Enterprise color palette for charts
const CHART_COLORS = ['#0f62fe', '#6929c4', '#009d9a', '#fa4d56', '#198038', '#f1c21b', '#8a3ffc', '#002d9c'];

// Enterprise aggregation functions
const AGGREGATION_FUNCTIONS = [
  { id: 'count', name: 'Count', description: 'Count of records', applicableTo: 'all' },
  { id: 'count_distinct', name: 'Count Distinct', description: 'Count unique values', applicableTo: 'all' },
  { id: 'sum', name: 'Sum', description: 'Total of numeric values', applicableTo: 'numeric' },
  { id: 'avg', name: 'Average', description: 'Mean of numeric values', applicableTo: 'numeric' },
  { id: 'min', name: 'Minimum', description: 'Smallest value', applicableTo: 'all' },
  { id: 'max', name: 'Maximum', description: 'Largest value', applicableTo: 'all' }
];

interface Aggregation {
  field: string;
  function: 'count' | 'count_distinct' | 'sum' | 'avg' | 'min' | 'max';
  alias?: string;
}

interface CustomReportBuilderProps {
  onReportCreated?: (report: SavedCustomReport) => void;
  onClose?: () => void;
}

export const CustomReportBuilder: React.FC<CustomReportBuilderProps> = ({
  onReportCreated,
  onClose
}) => {
  const { toast } = useToast();
  
  // State management
  const [step, setStep] = useState<'basic' | 'datasource' | 'visualization' | 'columns' | 'aggregations' | 'filters' | 'preview'>('basic');
  const [loading, setLoading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  
  // Report configuration
  const [reportName, setReportName] = useState('');
  const [reportDescription, setReportDescription] = useState('');
  const [dataSource, setDataSource] = useState<'tickets' | 'users' | 'analytics' | 'custom'>('tickets');
  const [visualizationType, setVisualizationType] = useState<'table' | 'chart' | 'graph' | 'summary'>('table');
  const [chartType, setChartType] = useState<'bar' | 'line' | 'pie' | 'donut' | 'area'>('bar');
  const [selectedColumns, setSelectedColumns] = useState<string[]>(['id', 'title', 'status', 'priority', 'created_at']);
  const [filters, setFilters] = useState({
    status: [] as string[],
    priority: [] as string[],
    category: [] as string[],
    startDate: '',
    endDate: '',
    assignedTo: ''
  });
  const [sortBy, setSortBy] = useState('created_at');
  const [sortOrder, setSortOrder] = useState<'ASC' | 'DESC'>('DESC');
  const [groupBy, setGroupBy] = useState<string>('');
  const [limit, setLimit] = useState(1000);
  const [isPublic, setIsPublic] = useState(false);
  
  // Enterprise aggregation state
  const [enableAggregations, setEnableAggregations] = useState(false);
  const [aggregations, setAggregations] = useState<Aggregation[]>([]);
  
  // Preview data
  const [previewResult, setPreviewResult] = useState<CustomReportResult | null>(null);

  // Generate preview
  const generatePreview = async () => {
    if (selectedColumns.length === 0) {
      toast({
        title: "Choose a column",
        description: "Select at least one column first.",
        variant: "destructive"
      });
      return;
    }

    // The API can only run reports that have been saved, so there is nothing real to preview yet.
    toast({
      title: "Save to see results",
      description: "Save this report, then run it from your saved reports to see real data."
    });
  };

  // Save report
  const saveReport = async () => {
    if (!reportName.trim()) {
      toast({
        title: "Name your report",
        description: "Enter a name before saving.",
        variant: "destructive"
      });
      return;
    }

    // For aggregation reports, we need either columns or aggregations
    if (selectedColumns.length === 0 && (!enableAggregations || aggregations.length === 0)) {
      toast({
        title: "Choose what to include",
        description: "Select at least one column or add a calculation.",
        variant: "destructive"
      });
      return;
    }

    setLoading(true);
    try {
      const configuration: CustomReportConfiguration = {
        dataSource,
        visualizationType,
        chartType: visualizationType === 'chart' ? chartType : undefined,
        columns: selectedColumns,
        filters,
        groupBy: enableAggregations ? groupBy : undefined,
        sortBy,
        sortOrder,
        limit,
        aggregations: enableAggregations && aggregations.length > 0 ? aggregations : undefined
      };

      const reportData: CustomReportDefinition = {
        name: reportName.trim(),
        description: reportDescription.trim(),
        configuration,
        is_public: isPublic
      };

      const savedReport = await customReportBuilderService.createCustomReport(reportData);
      
      toast({
        title: "Report saved",
        description: "You can run it from Saved reports."
      });

      onReportCreated?.(savedReport);
      onClose?.();
    } catch (error) {
      console.error('Error saving report:', error);
      toast({
        title: "Couldn't save the report",
        description: "Check your connection and try again.",
        variant: "destructive"
      });
    } finally {
      setLoading(false);
    }
  };

  // Handle column selection
  const toggleColumn = (columnValue: string) => {
    setSelectedColumns(prev => 
      prev.includes(columnValue)
        ? prev.filter(col => col !== columnValue)
        : [...prev, columnValue]
    );
  };

  // Handle filter changes
  const updateFilter = (filterType: string, value: any) => {
    setFilters(prev => ({
      ...prev,
      [filterType]: value
    }));
  };

  // Add aggregation
  const addAggregation = () => {
    setAggregations(prev => [...prev, { field: '*', function: 'count' }]);
  };

  // Remove aggregation
  const removeAggregation = (index: number) => {
    setAggregations(prev => prev.filter((_, i) => i !== index));
  };

  // Update aggregation
  const updateAggregation = (index: number, updates: Partial<Aggregation>) => {
    setAggregations(prev => prev.map((agg, i) => 
      i === index ? { ...agg, ...updates } : agg
    ));
  };

  // Step navigation
  const nextStep = () => {
    const steps = ['basic', 'datasource', 'visualization', 'columns', 'aggregations', 'filters', 'preview'];
    const currentIndex = steps.indexOf(step);
    if (currentIndex < steps.length - 1) {
      setStep(steps[currentIndex + 1] as any);
    }
  };

  const prevStep = () => {
    const steps = ['basic', 'datasource', 'visualization', 'columns', 'aggregations', 'filters', 'preview'];
    const currentIndex = steps.indexOf(step);
    if (currentIndex > 0) {
      setStep(steps[currentIndex - 1] as any);
    }
  };

  const renderStepContent = () => {
    switch (step) {
      case 'basic':
        return (
          <div className="space-y-4">
            <div>
              <Label htmlFor="reportName">Report Name *</Label>
              <Input
                id="reportName"
                value={reportName}
                onChange={(e) => setReportName(e.target.value)}
                placeholder="Enter report name"
                className="mt-1"
              />
            </div>
            
            <div>
              <Label htmlFor="reportDescription">Description</Label>
              <Textarea
                id="reportDescription"
                value={reportDescription}
                onChange={(e) => setReportDescription(e.target.value)}
                placeholder="Describe what this report shows"
                className="mt-1"
              />
            </div>

            <div className="flex items-center space-x-2">
              <Checkbox
                id="isPublic"
                checked={isPublic}
                onCheckedChange={(checked) => setIsPublic(checked as boolean)}
              />
              <Label htmlFor="isPublic">Make this report public (visible to all users)</Label>
            </div>
          </div>
        );

      case 'datasource':
        return (
          <div className="space-y-4">
            <div>
              <Label>Select Data Source</Label>
              <p className="text-sm text-muted-foreground mb-3">
                Choose what type of data you want to analyze in your report
              </p>
              <div className="grid grid-cols-2 gap-4">
                {customReportBuilderService.getAvailableDataSources().map((source) => (
                  <div
                    key={source.id}
                    className={`border rounded-lg p-4 cursor-pointer transition-colors ${
                      dataSource === source.id
                        ? 'border-primary bg-primary/5'
                        : 'border-border hover:border-primary/50'
                    }`}
                    onClick={() => setDataSource(source.id as any)}
                  >
                    <h4 className="font-medium">{source.name}</h4>
                    <p className="text-sm text-muted-foreground mt-1">{source.description}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        );

      case 'visualization':
        return (
          <div className="space-y-4">
            <div>
              <Label>Select Visualization Type</Label>
              <p className="text-sm text-muted-foreground mb-3">
                Choose how you want to display your data
              </p>
              <div className="grid grid-cols-2 gap-4">
                {customReportBuilderService.getVisualizationTypes().map((viz) => (
                  <div
                    key={viz.id}
                    className={`border rounded-lg p-4 cursor-pointer transition-colors ${
                      visualizationType === viz.id
                        ? 'border-primary bg-primary/5'
                        : 'border-border hover:border-primary/50'
                    }`}
                    onClick={() => setVisualizationType(viz.id as any)}
                  >
                    <h4 className="font-medium">{viz.name}</h4>
                    <p className="text-sm text-muted-foreground mt-1">{viz.description}</p>
                  </div>
                ))}
              </div>
            </div>
            
            {visualizationType === 'chart' && (
              <div>
                <Label>Chart Type</Label>
                <Select value={chartType} onValueChange={(value) => setChartType(value as any)}>
                  <SelectTrigger className="mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="bar">Bar Chart</SelectItem>
                    <SelectItem value="line">Line Chart</SelectItem>
                    <SelectItem value="pie">Pie Chart</SelectItem>
                    <SelectItem value="donut">Donut Chart</SelectItem>
                    <SelectItem value="area">Area Chart</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
        );

      case 'columns': {
        const availableColumns = customReportBuilderService.getAvailableColumnsForDataSource(dataSource);
        return (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-medium">Select Columns</h3>
              <Badge variant="secondary">{selectedColumns.length} selected</Badge>
            </div>
            
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-96 overflow-y-auto">
              {availableColumns.map((column) => (
                <div
                  key={column.id}
                  className={`p-3 border rounded-lg cursor-pointer transition-all ${
                    selectedColumns.includes(column.id)
                      ? 'border-primary bg-primary/5'
                      : 'border-border hover:border-primary/50'
                  }`}
                  onClick={() => toggleColumn(column.id)}
                >
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      checked={selectedColumns.includes(column.id)}
                      onCheckedChange={() => toggleColumn(column.id)}
                    />
                    <div>
                      <div className="font-medium">{column.name}</div>
                      <div className="text-sm text-muted-foreground">Type: {column.type}</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      }

      case 'aggregations': {
        const availableColumns = customReportBuilderService.getAvailableColumnsForDataSource(dataSource);
        const numericColumns = availableColumns.filter(col => col.type === 'number');
        
        return (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-medium">Enterprise Aggregations</h3>
                <p className="text-sm text-muted-foreground">
                  Add analytics functions to aggregate your data
                </p>
              </div>
              <div className="flex items-center space-x-2">
                <Checkbox
                  id="enableAggregations"
                  checked={enableAggregations}
                  onCheckedChange={(checked) => {
                    setEnableAggregations(checked as boolean);
                    if (!checked) setAggregations([]);
                  }}
                />
                <Label htmlFor="enableAggregations">Enable Aggregations</Label>
              </div>
            </div>
            
            {enableAggregations && (
              <>
                {/* Group By Selection */}
                <div className="space-y-2">
                  <Label>Group By (Optional)</Label>
                  <Select value={groupBy || 'none'} onValueChange={(val) => setGroupBy(val === 'none' ? '' : val)}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select a column to group by" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No grouping</SelectItem>
                      {availableColumns.filter(col => ['enum', 'string'].includes(col.type)).map((column) => (
                        <SelectItem key={column.id} value={column.id}>
                          {column.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Group results by status, priority, category, etc.
                  </p>
                </div>
                
                {/* Aggregations List */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <Label>Aggregation Functions</Label>
                    <Button variant="outline" className="min-h-[44px]" onClick={addAggregation}>
                      <Plus className="h-4 w-4 mr-1" />
                      Add Aggregation
                    </Button>
                  </div>
                  
                  {aggregations.length === 0 ? (
                    <div className="p-4 border border-dashed rounded-lg text-center text-muted-foreground">
                      <p>No aggregations added yet.</p>
                      <p className="text-xs mt-1">Click "Add Aggregation" to start analyzing your data.</p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {aggregations.map((agg, index) => (
                        <div key={index} className="flex items-center gap-3 p-3 border rounded-lg bg-muted/30">
                          <div className="flex-1 grid grid-cols-3 gap-3">
                            {/* Function Selection */}
                            <div>
                              <Label className="text-xs">Function</Label>
                              <Select 
                                value={agg.function} 
                                onValueChange={(value) => updateAggregation(index, { function: value as any })}
                              >
                                <SelectTrigger className="h-9">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {AGGREGATION_FUNCTIONS.map((fn) => (
                                    <SelectItem key={fn.id} value={fn.id}>
                                      {fn.name}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                            
                            {/* Field Selection */}
                            <div>
                              <Label className="text-xs">Field</Label>
                              <Select 
                                value={agg.field} 
                                onValueChange={(value) => updateAggregation(index, { field: value })}
                              >
                                <SelectTrigger className="h-9">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {agg.function === 'count' && (
                                    <SelectItem value="*">All Records (*)</SelectItem>
                                  )}
                                  {['sum', 'avg'].includes(agg.function) ? (
                                    numericColumns.length > 0 ? (
                                      numericColumns.map((col) => (
                                        <SelectItem key={col.id} value={col.id}>{col.name}</SelectItem>
                                      ))
                                    ) : (
                                      <SelectItem value="_no_numeric" disabled>No numeric columns available</SelectItem>
                                    )
                                  ) : (
                                    availableColumns.map((col) => (
                                      <SelectItem key={col.id} value={col.id}>{col.name}</SelectItem>
                                    ))
                                  )}
                                </SelectContent>
                              </Select>
                            </div>
                            
                            {/* Alias */}
                            <div>
                              <Label className="text-xs">Alias (optional)</Label>
                              <Input
                                className="h-9"
                                placeholder="e.g., total_tickets"
                                value={agg.alias || ''}
                                onChange={(e) => updateAggregation(index, { alias: e.target.value })}
                              />
                            </div>
                          </div>
                          
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Remove calculation ${index + 1}`}
                            onClick={() => removeAggregation(index)}
                            className="h-11 w-11 text-destructive hover:text-destructive"
                          >
                            ×
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                
                {/* Quick Templates */}
                <div className="pt-4 border-t">
                  <Label className="text-sm">Quick templates</Label>
                  <div className="grid grid-cols-2 gap-2 mt-2">
                    <Button
                      variant="outline"
                      className="min-h-[44px]"
                      onClick={() => {
                        setGroupBy('status');
                        setAggregations([{ field: '*', function: 'count', alias: 'ticket_count' }]);
                      }}
                    >
                      Tickets by status
                    </Button>
                    <Button
                      variant="outline"
                      className="min-h-[44px]"
                      onClick={() => {
                        setGroupBy('priority');
                        setAggregations([{ field: '*', function: 'count', alias: 'ticket_count' }]);
                      }}
                    >
                      Tickets by priority
                    </Button>
                    <Button
                      variant="outline"
                      className="min-h-[44px]"
                      onClick={() => {
                        setGroupBy('status');
                        setAggregations([
                          { field: '*', function: 'count', alias: 'total' },
                          { field: 'estimated_hours', function: 'sum', alias: 'total_estimated' },
                          { field: 'actual_hours', function: 'avg', alias: 'avg_actual' }
                        ]);
                      }}
                    >
                      Hours analysis
                    </Button>
                    <Button
                      variant="outline"
                      className="min-h-[44px]"
                      onClick={() => {
                        setGroupBy('assigned_to');
                        setAggregations([
                          { field: '*', function: 'count', alias: 'assigned_tickets' },
                          { field: 'status', function: 'count_distinct', alias: 'status_types' }
                        ]);
                      }}
                    >
                      Agent workload
                    </Button>
                  </div>
                </div>
              </>
            )}
            
            {!enableAggregations && (
              <div className="p-6 border border-dashed rounded-lg text-center">
                <Settings className="h-8 w-8 mx-auto mb-2 text-muted-foreground" />
                <p className="text-muted-foreground">
                  Enable aggregations to use enterprise analytics features like COUNT, SUM, AVG, MIN, MAX
                </p>
              </div>
            )}
          </div>
        );
      }

      case 'filters': {
        const filterOptions = customReportBuilderService.getFilterOptionsForDataSource(dataSource);
        const availableColumns = customReportBuilderService.getAvailableColumns();
        return (
          <div className="space-y-6">
            <h3 className="text-lg font-medium">Configure Filters</h3>
            
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Status Filter */}
              <div className="space-y-2">
                <Label>Status</Label>
                <div className="grid grid-cols-2 gap-2">
                  {filterOptions.statuses?.map((status) => (
                    <div key={status.value} className="flex items-center space-x-2">
                      <Checkbox
                        id={`status-${status.value}`}
                        checked={filters.status.includes(status.value)}
                        onCheckedChange={(checked) => {
                          if (checked) {
                            updateFilter('status', [...filters.status, status.value]);
                          } else {
                            updateFilter('status', filters.status.filter(s => s !== status.value));
                          }
                        }}
                      />
                      <Label htmlFor={`status-${status.value}`} className="text-sm">
                        {status.label}
                      </Label>
                    </div>
                  ))}
                </div>
              </div>

              {/* Priority Filter */}
              <div className="space-y-2">
                <Label>Priority</Label>
                <div className="grid grid-cols-2 gap-2">
                  {filterOptions.priorities?.map((priority) => (
                    <div key={priority.value} className="flex items-center space-x-2">
                      <Checkbox
                        id={`priority-${priority.value}`}
                        checked={filters.priority.includes(priority.value)}
                        onCheckedChange={(checked) => {
                          if (checked) {
                            updateFilter('priority', [...filters.priority, priority.value]);
                          } else {
                            updateFilter('priority', filters.priority.filter(p => p !== priority.value));
                          }
                        }}
                      />
                      <Label htmlFor={`priority-${priority.value}`} className="text-sm">
                        {priority.label}
                      </Label>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Date Range */}
              <div className="space-y-2">
                <Label>Start Date</Label>
                <Input
                  type="date"
                  value={filters.startDate}
                  onChange={(e) => updateFilter('startDate', e.target.value)}
                />
              </div>
              
              <div className="space-y-2">
                <Label>End Date</Label>
                <Input
                  type="date"
                  value={filters.endDate}
                  onChange={(e) => updateFilter('endDate', e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Sort Options */}
              <div className="space-y-2">
                <Label>Sort By</Label>
                <Select value={sortBy} onValueChange={setSortBy}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {availableColumns.map((column) => (
                      <SelectItem key={column.value} value={column.value}>
                        {column.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>Sort Order</Label>
                <Select value={sortOrder} onValueChange={(value: 'ASC' | 'DESC') => setSortOrder(value)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="DESC">Descending</SelectItem>
                    <SelectItem value="ASC">Ascending</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>Limit</Label>
                <Input
                  type="number"
                  value={limit}
                  onChange={(e) => setLimit(parseInt(e.target.value) || 1000)}
                  min={1}
                  max={10000}
                />
              </div>
            </div>
          </div>
        );
      }

      case 'preview': {
        const availableColumns = customReportBuilderService.getAvailableColumns();
        
        // Process data for charts when visualization type is not table
        const processChartData = () => {
          if (!previewResult?.results) return [];
          const data = previewResult.results;
          
          // Group by a categorical column (status, priority, category)
          const groupByColumn = selectedColumns.find(col => 
            ['status', 'priority', 'category'].includes(col)
          ) || selectedColumns[0];
          
          const grouped = data.reduce((acc: Record<string, number>, row: any) => {
            const key = row[groupByColumn] || 'Unknown';
            acc[key] = (acc[key] || 0) + 1;
            return acc;
          }, {});
          
          return Object.entries(grouped).map(([name, value]) => ({
            name,
            value,
            count: value
          }));
        };
        
        // Compute summary statistics
        const computeSummaryStats = () => {
          if (!previewResult?.results) return {};
          const data = previewResult.results;
          
          const stats: Record<string, any> = {
            totalRecords: data.length,
            byStatus: {},
            byPriority: {},
            dateRange: { earliest: null, latest: null }
          };
          
          data.forEach((row: any) => {
            if (row.status) {
              stats.byStatus[row.status] = (stats.byStatus[row.status] || 0) + 1;
            }
            if (row.priority) {
              stats.byPriority[row.priority] = (stats.byPriority[row.priority] || 0) + 1;
            }
            if (row.created_at) {
              const date = new Date(row.created_at);
              if (!stats.dateRange.earliest || date < stats.dateRange.earliest) {
                stats.dateRange.earliest = date;
              }
              if (!stats.dateRange.latest || date > stats.dateRange.latest) {
                stats.dateRange.latest = date;
              }
            }
          });
          
          return stats;
        };
        
        const chartData = processChartData();
        const summaryStats = computeSummaryStats();
        
        // Render chart based on type
        const renderChart = () => {
          if (!previewResult?.results || chartData.length === 0) {
            return (
              <div className="p-8 text-center text-muted-foreground">
                <p>No data available for chart visualization</p>
              </div>
            );
          }
          
          switch (chartType) {
            case 'bar':
              return (
                <ResponsiveContainer width="100%" height={300}>
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="name" />
                    <YAxis />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="count" fill={CHART_COLORS[0]} name="Count">
                      {chartData.map((_, index) => (
                        <Cell key={`cell-${index}`} fill={CHART_COLORS[index % CHART_COLORS.length]} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              );
            
            case 'line':
              return (
                <ResponsiveContainer width="100%" height={300}>
                  <LineChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="name" />
                    <YAxis />
                    <Tooltip />
                    <Legend />
                    <Line type="monotone" dataKey="count" stroke={CHART_COLORS[0]} strokeWidth={2} name="Count" />
                  </LineChart>
                </ResponsiveContainer>
              );
            
            case 'pie':
            case 'donut':
              return (
                <ResponsiveContainer width="100%" height={300}>
                  <PieChart>
                    <Pie
                      data={chartData}
                      cx="50%"
                      cy="50%"
                      innerRadius={chartType === 'donut' ? 60 : 0}
                      outerRadius={100}
                      fill="#8884d8"
                      dataKey="value"
                      label={({ name, percent }) => `${name} (${(percent * 100).toFixed(0)}%)`}
                    >
                      {chartData.map((_, index) => (
                        <Cell key={`cell-${index}`} fill={CHART_COLORS[index % CHART_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip />
                    <Legend />
                  </PieChart>
                </ResponsiveContainer>
              );
            
            case 'area':
              return (
                <ResponsiveContainer width="100%" height={300}>
                  <AreaChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="name" />
                    <YAxis />
                    <Tooltip />
                    <Legend />
                    <Area type="monotone" dataKey="count" stroke={CHART_COLORS[0]} fill={CHART_COLORS[0]} fillOpacity={0.3} name="Count" />
                  </AreaChart>
                </ResponsiveContainer>
              );
            
            default:
              return (
                <ResponsiveContainer width="100%" height={300}>
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="name" />
                    <YAxis />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="count" fill={CHART_COLORS[0]} name="Count" />
                  </BarChart>
                </ResponsiveContainer>
              );
          }
        };
        
        // Render summary cards
        const renderSummary = () => {
          if (!previewResult?.results) return null;
          
          return (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <Card>
                <CardContent className="pt-6">
                  <div className="text-2xl font-semibold">{summaryStats.totalRecords || 0}</div>
                  <p className="text-xs text-muted-foreground">Total Records</p>
                </CardContent>
              </Card>
              
              {Object.keys(summaryStats.byStatus || {}).length > 0 && (
                <Card>
                  <CardContent className="pt-6">
                    <div className="text-2xl font-semibold">
                      {Object.keys(summaryStats.byStatus).length}
                    </div>
                    <p className="text-xs text-muted-foreground">Status Types</p>
                    <div className="mt-2 text-xs">
                      {Object.entries(summaryStats.byStatus).slice(0, 3).map(([status, count]) => (
                        <span key={status} className="mr-2">
                          <Badge variant="outline" className="text-xs">{status}: {String(count)}</Badge>
                        </span>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}
              
              {Object.keys(summaryStats.byPriority || {}).length > 0 && (
                <Card>
                  <CardContent className="pt-6">
                    <div className="text-2xl font-semibold flex items-center gap-2">
                      {summaryStats.byPriority['critical'] || summaryStats.byPriority['high'] ? (
                        <TrendingUp className="h-5 w-5 text-destructive" aria-hidden="true" />
                      ) : (
                        <TrendingDown className="h-5 w-5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                      )}
                      {(summaryStats.byPriority['critical'] || 0) + (summaryStats.byPriority['high'] || 0)}
                    </div>
                    <p className="text-xs text-muted-foreground">High-priority items</p>
                  </CardContent>
                </Card>
              )}
              
              {summaryStats.dateRange?.earliest && (
                <Card>
                  <CardContent className="pt-6">
                    <div className="text-sm font-bold">
                      {summaryStats.dateRange.earliest?.toLocaleDateString()} - {summaryStats.dateRange.latest?.toLocaleDateString()}
                    </div>
                    <p className="text-xs text-muted-foreground">Date Range</p>
                  </CardContent>
                </Card>
              )}
            </div>
          );
        };
        
        // Render table (default)
        const renderTable = () => (
          <div className="border rounded-lg overflow-hidden">
            <div className="overflow-x-auto max-h-96">
              <table className="w-full">
                <thead className="bg-muted">
                  <tr>
                    {selectedColumns.map((column) => {
                      const columnDef = availableColumns.find(col => col.value === column);
                      return (
                        <th key={column} className="px-3 py-2 text-left text-sm font-medium">
                          {columnDef?.label || column}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {previewResult?.results?.slice(0, 10).map((row, index) => (
                    <tr key={index} className="border-t">
                      {selectedColumns.map((column) => (
                        <td key={column} className="px-3 py-2 text-sm">
                          {typeof row[column] === 'boolean' 
                            ? (row[column] ? 'Yes' : 'No')
                            : (row[column] || '-')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {previewResult?.results && previewResult.results.length > 10 && (
              <div className="p-3 bg-muted/50 text-center text-sm text-muted-foreground">
                Showing first 10 rows of {previewResult.results.length} preview records
              </div>
            )}
          </div>
        );
        
        return (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-medium">Summary</h3>
              <div className="flex items-center gap-2">
                <Badge variant="secondary" className="text-xs">
                  {visualizationType === 'chart' ? `${chartType} chart` : visualizationType}
                </Badge>
              </div>
            </div>

            {previewResult ? (
              <div className="space-y-4">
                <div className="p-4 bg-muted rounded-lg">
                  <div className="grid grid-cols-3 gap-4 text-sm">
                    <div>
                      <span className="font-medium">Records:</span> {previewResult.totalCount}
                    </div>
                    <div>
                      <span className="font-medium">Columns:</span> {selectedColumns.length}
                    </div>
                    <div>
                      <span className="font-medium">Visualization:</span> {visualizationType}
                    </div>
                  </div>
                </div>

                {/* Render based on visualization type */}
                {visualizationType === 'chart' && (
                  <div className="border rounded-lg p-4">
                    {renderChart()}
                  </div>
                )}
                
                {visualizationType === 'summary' && renderSummary()}
                
                {visualizationType === 'graph' && (
                  <div className="border rounded-lg p-4">
                    <div className="text-center text-muted-foreground p-8">
                      <p className="font-medium">Network Graph Visualization</p>
                      <p className="text-sm mt-2">For relationship data between entities</p>
                      {/* Show a pie chart as fallback for now */}
                      <div className="mt-4">
                        <ResponsiveContainer width="100%" height={300}>
                          <PieChart>
                            <Pie
                              data={chartData}
                              cx="50%"
                              cy="50%"
                              outerRadius={100}
                              fill="#8884d8"
                              dataKey="value"
                              label
                            >
                              {chartData.map((_, index) => (
                                <Cell key={`cell-${index}`} fill={CHART_COLORS[index % CHART_COLORS.length]} />
                              ))}
                            </Pie>
                            <Tooltip />
                            <Legend />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  </div>
                )}
                
                {visualizationType === 'table' && renderTable()}
                
                {/* Always show data table for reference */}
                {visualizationType !== 'table' && previewResult.results.length > 0 && (
                  <div className="mt-4">
                    <h4 className="text-sm font-medium mb-2">Data Table (Reference)</h4>
                    {renderTable()}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-8 text-center text-muted-foreground">
                <Eye className="h-12 w-12 mx-auto mb-4 opacity-50" aria-hidden="true" />
                <p>Save the report, then run it from your saved reports to see real data.</p>
              </div>
            )}
          </div>
        );
      }

      default:
        return null;
    }
  };

  return (
    <Card className="w-full border-none shadow-none">
      <CardHeader className="pb-4">
        <CardTitle className="flex items-center gap-2">
          <Plus className="h-5 w-5" />
          Create Custom Report
        </CardTitle>
        
        {/* Step indicator */}
        <div className="flex items-center space-x-2 mt-4 overflow-x-auto">
          {['basic', 'datasource', 'visualization', 'columns', 'aggregations', 'filters', 'preview'].map((stepName, index) => (
            <div key={stepName} className="flex items-center">
              <div
                className={`flex items-center space-x-2 px-3 py-1 rounded-full text-sm whitespace-nowrap ${
                  step === stepName
                    ? 'bg-primary text-primary-foreground'
                    : index < ['basic', 'datasource', 'visualization', 'columns', 'aggregations', 'filters', 'preview'].indexOf(step)
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                    : 'bg-muted text-muted-foreground'
                }`}
              >
                <span className="capitalize">
                  {stepName === 'datasource' ? 'Source' : 
                   stepName === 'visualization' ? 'Visual' :
                   stepName === 'aggregations' ? 'Analytics' : stepName}
                </span>
              </div>
              {index < 6 && <div className="w-2 h-px bg-border ml-2" />}
            </div>
          ))}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {renderStepContent()}
        
        <Separator />
        
        {/* Navigation buttons */}
        <div className="flex justify-between">
          <Button
            variant="outline"
            className="min-h-[44px]"
            onClick={prevStep}
            disabled={step === 'basic'}
          >
            Previous
          </Button>
          
          <div className="flex space-x-2">
            {step === 'preview' ? (
              <Button
                className="min-h-[44px]"
                onClick={saveReport}
                disabled={loading || !reportName.trim() || (selectedColumns.length === 0 && aggregations.length === 0)}
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Save className="h-4 w-4 mr-2" />
                )}
                Save report
              </Button>
            ) : (
              <Button
                className="min-h-[44px]"
                onClick={nextStep}
                disabled={step === 'basic' && !reportName.trim()}
              >
                Next
              </Button>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
};

export default CustomReportBuilder;
