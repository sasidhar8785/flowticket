// Enterprise Dashboard Types - Grafana/Kibana Level
export type VisualizationType = 
  | 'stat' | 'gauge' | 'bar' | 'line' | 'area' | 'pie' | 'donut'
  | 'table' | 'heatmap' | 'treemap' | 'sparkline' | 'logs' | 'scatter'
  | 'radial' | 'funnel' | 'sankey' | 'metric' | 'text' | 'alert-list';

export type AggregationType = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'unique' | 'percentile';
export type TimeRangePreset = '5m' | '15m' | '30m' | '1h' | '3h' | '6h' | '12h' | '24h' | '7d' | '30d' | '90d' | 'custom';

export interface DataSource {
  type: 'tickets' | 'users' | 'sla' | 'cmdb' | 'workflow' | 'metrics' | 'logs' | 'custom';
  name: string;
  icon: string;
}

export interface DashboardVariable {
  id: string;
  name: string;
  label: string;
  type: 'query' | 'custom' | 'constant' | 'textbox' | 'interval';
  query?: string;
  options?: { value: string; label: string }[];
  current: string | string[];
  multi: boolean;
  includeAll: boolean;
  refresh: 'never' | 'on-load' | 'on-time-change';
}

export interface QueryFilter {
  field: string;
  operator: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'in' | 'between' | 'regex';
  value: string | number | string[];
  enabled: boolean;
}

export interface QueryGroupBy {
  field: string;
  interval?: string; // for date fields: 'hour', 'day', 'week', 'month'
}

export interface QueryMetric {
  field: string;
  aggregation: AggregationType;
  alias?: string;
}

export interface PanelQuery {
  id: string;
  dataSource: DataSource['type'];
  metrics: QueryMetric[];
  groupBy: QueryGroupBy[];
  filters: QueryFilter[];
  orderBy?: { field: string; direction: 'asc' | 'desc' };
  limit?: number;
  rawQuery?: string; // Advanced: raw SQL/query
}

export interface Threshold {
  value: number;
  color: string;
  label?: string;
}

export interface ValueMapping {
  type: 'value' | 'range' | 'regex';
  match: string | { from: number; to: number };
  display: string;
  color?: string;
}

export interface FieldOverride {
  field: string;
  properties: {
    displayName?: string;
    unit?: string;
    decimals?: number;
    color?: string;
    thresholds?: Threshold[];
    valueMappings?: ValueMapping[];
    links?: PanelLink[];
  };
}

export interface PanelLink {
  title: string;
  url: string;
  targetBlank: boolean;
  includeVars: boolean;
  includeTime: boolean;
}

export interface DrilldownConfig {
  enabled: boolean;
  type: 'dashboard' | 'url' | 'modal';
  target: string;
  params?: Record<string, string>;
}

export interface PanelTransformation {
  type: 'filter' | 'merge' | 'organize' | 'calculate' | 'rename' | 'reduce' | 'sort';
  options: Record<string, unknown>;
}

export interface DashboardPanel {
  id: string;
  title: string;
  description?: string;
  type: VisualizationType;
  
  // Grid layout (react-grid-layout format)
  gridPos: {
    x: number;
    y: number;
    w: number;
    h: number;
    minW?: number;
    minH?: number;
    maxW?: number;
    maxH?: number;
  };
  
  // Data
  queries: PanelQuery[];
  transformations: PanelTransformation[];
  
  // Display options
  options: {
    // Common
    legend?: { show: boolean; position: 'bottom' | 'right' };
    tooltip?: { mode: 'single' | 'multi' | 'none' };
    
    // Chart specific
    orientation?: 'horizontal' | 'vertical';
    stacking?: 'none' | 'normal' | 'percent';
    fillOpacity?: number;
    lineWidth?: number;
    pointSize?: number;
    showPoints?: 'auto' | 'always' | 'never';
    
    // Stat/Gauge specific
    colorMode?: 'value' | 'background' | 'none';
    graphMode?: 'area' | 'line' | 'none';
    textMode?: 'auto' | 'value' | 'value_and_name' | 'name' | 'none';
    reduceOptions?: { calcs: string[]; fields: string; values: boolean };
    
    // Table specific
    showHeader?: boolean;
    sortBy?: { field: string; desc: boolean }[];
    filterable?: boolean;
    
    // Text/Markdown
    content?: string;
    mode?: 'markdown' | 'html';
    
    // Heatmap specific
    colorScheme?: string;
    showCellValues?: boolean;
    cellRadius?: number;
    
    // Logs specific
    showTimestamps?: boolean;
    showLevelLabels?: boolean;
    wrapLines?: boolean;
    sortOrder?: 'asc' | 'desc';
    
    // Alert List specific
    showStates?: 'all' | 'firing' | 'resolved';
    showSummary?: boolean;
    
    // Sparkline specific
    showAreaFill?: boolean;
    showMinMax?: boolean;
    
    // Funnel/Radial/Treemap/Scatter specific
    showLabels?: boolean;
    showValues?: boolean;
    
    // Allow any other custom properties for extensibility
    [key: string]: unknown;
  };
  
  // Styling
  fieldConfig: {
    defaults: {
      unit?: string;
      decimals?: number;
      min?: number;
      max?: number;
      color?: { mode: 'palette' | 'fixed' | 'thresholds'; fixedColor?: string };
      thresholds?: { mode: 'absolute' | 'percentage'; steps: Threshold[] };
      mappings?: ValueMapping[];
      noValue?: string;
    };
    overrides: FieldOverride[];
  };
  
  // Interactions
  links: PanelLink[];
  drilldown?: DrilldownConfig;
  
  // Caching
  cacheTimeout?: number;
  maxDataPoints?: number;
  interval?: string;
  
  // Transparency
  transparent?: boolean;
  
  // Repeat panel for each variable value
  repeat?: string;
  repeatDirection?: 'h' | 'v';
}

export interface Annotation {
  id: string;
  name: string;
  enabled: boolean;
  dataSource: string;
  query: string;
  color: string;
  iconColor: string;
}

export interface DashboardVersion {
  version: number;
  createdAt: string;
  createdBy: string;
  message: string;
  data: string; // JSON stringified dashboard
}

export interface Dashboard {
  id: string;
  uid?: string;
  title: string;
  name?: string; // Backend uses 'name', frontend uses 'title'
  description?: string;
  tags: string[];
  
  // Layout
  panels: DashboardPanel[];
  
  // Variables
  variables: DashboardVariable[];
  
  // Global filters (for all panels)
  globalFilters?: Record<string, unknown>;
  
  // Time settings
  time: {
    from: string;
    to: string;
  };
  timePicker: {
    refresh_intervals: string[];
    time_options: string[];
  };
  refresh?: string;
  
  // Annotations
  annotations: Annotation[];
  
  // Links
  links: { title: string; url: string; icon: string; tooltip: string; targetBlank: boolean }[];
  
  // Display
  editable: boolean;
  graphTooltip: 0 | 1 | 2; // 0=default, 1=shared crosshair, 2=shared tooltip
  
  // Metadata
  version: number;
  schemaVersion: number;
  style: 'dark' | 'light';
  
  // Access
  isPublic: boolean;
  isStarred: boolean;
  folderId?: string;
  
  // Audit (optional for frontend)
  createdAt?: string;
  createdBy?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface DashboardExport {
  __inputs: { name: string; type: string; description: string }[];
  __requires: { type: string; id: string; name: string; version: string }[];
  dashboard: Omit<Dashboard, 'id' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy'>;
}

// Query builder field definitions
export interface DataSourceField {
  name: string;
  type: 'string' | 'number' | 'date' | 'boolean' | 'json';
  label: string;
  filterable: boolean;
  groupable: boolean;
  aggregatable: boolean;
}

export interface DataSourceSchema {
  type: DataSource['type'];
  name: string;
  fields: DataSourceField[];
}
