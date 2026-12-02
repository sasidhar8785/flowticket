import type { DataSourceSchema } from '@/types/dashboard.types';

export const DATA_SOURCE_SCHEMAS: DataSourceSchema[] = [
  {
    type: 'tickets',
    name: 'Tickets',
    fields: [
      { name: 'id', type: 'string', label: 'Ticket ID', filterable: true, groupable: false, aggregatable: false },
      { name: 'title', type: 'string', label: 'Title', filterable: true, groupable: false, aggregatable: false },
      { name: 'status', type: 'string', label: 'Status', filterable: true, groupable: true, aggregatable: false },
      { name: 'priority', type: 'string', label: 'Priority', filterable: true, groupable: true, aggregatable: false },
      { name: 'category', type: 'string', label: 'Category', filterable: true, groupable: true, aggregatable: false },
      { name: 'assigned_to', type: 'string', label: 'Assigned To', filterable: true, groupable: true, aggregatable: false },
      { name: 'created_by', type: 'string', label: 'Created By', filterable: true, groupable: true, aggregatable: false },
      { name: 'created_at', type: 'date', label: 'Created At', filterable: true, groupable: true, aggregatable: false },
      { name: 'updated_at', type: 'date', label: 'Updated At', filterable: true, groupable: true, aggregatable: false },
      { name: 'resolved_at', type: 'date', label: 'Resolved At', filterable: true, groupable: true, aggregatable: false },
      { name: 'due_date', type: 'date', label: 'Due Date', filterable: true, groupable: true, aggregatable: false },
      { name: 'resolution_time_hours', type: 'number', label: 'Resolution Time (hrs)', filterable: true, groupable: false, aggregatable: true },
      { name: 'first_response_time_mins', type: 'number', label: 'First Response (mins)', filterable: true, groupable: false, aggregatable: true },
      { name: 'sla_breach', type: 'boolean', label: 'SLA Breached', filterable: true, groupable: true, aggregatable: false },
      { name: 'tags', type: 'json', label: 'Tags', filterable: true, groupable: false, aggregatable: false },
      { name: 'department', type: 'string', label: 'Department', filterable: true, groupable: true, aggregatable: false },
      { name: 'source', type: 'string', label: 'Source', filterable: true, groupable: true, aggregatable: false },
      { name: 'satisfaction_score', type: 'number', label: 'CSAT Score', filterable: true, groupable: false, aggregatable: true },
    ],
  },
  {
    type: 'users',
    name: 'Users',
    fields: [
      { name: 'id', type: 'string', label: 'User ID', filterable: true, groupable: false, aggregatable: false },
      { name: 'name', type: 'string', label: 'Name', filterable: true, groupable: false, aggregatable: false },
      { name: 'email', type: 'string', label: 'Email', filterable: true, groupable: false, aggregatable: false },
      { name: 'role', type: 'string', label: 'Role', filterable: true, groupable: true, aggregatable: false },
      { name: 'department', type: 'string', label: 'Department', filterable: true, groupable: true, aggregatable: false },
      { name: 'status', type: 'string', label: 'Status', filterable: true, groupable: true, aggregatable: false },
      { name: 'created_at', type: 'date', label: 'Created At', filterable: true, groupable: true, aggregatable: false },
      { name: 'last_login', type: 'date', label: 'Last Login', filterable: true, groupable: true, aggregatable: false },
      { name: 'tickets_assigned', type: 'number', label: 'Tickets Assigned', filterable: true, groupable: false, aggregatable: true },
      { name: 'tickets_resolved', type: 'number', label: 'Tickets Resolved', filterable: true, groupable: false, aggregatable: true },
      { name: 'avg_resolution_time', type: 'number', label: 'Avg Resolution Time', filterable: true, groupable: false, aggregatable: true },
    ],
  },
  {
    type: 'sla',
    name: 'SLA Metrics',
    fields: [
      { name: 'policy_name', type: 'string', label: 'SLA Policy', filterable: true, groupable: true, aggregatable: false },
      { name: 'priority', type: 'string', label: 'Priority', filterable: true, groupable: true, aggregatable: false },
      { name: 'target_response_time', type: 'number', label: 'Target Response (mins)', filterable: true, groupable: false, aggregatable: true },
      { name: 'target_resolution_time', type: 'number', label: 'Target Resolution (hrs)', filterable: true, groupable: false, aggregatable: true },
      { name: 'compliance_rate', type: 'number', label: 'Compliance %', filterable: true, groupable: false, aggregatable: true },
      { name: 'breach_count', type: 'number', label: 'Breach Count', filterable: true, groupable: false, aggregatable: true },
      { name: 'at_risk_count', type: 'number', label: 'At Risk Count', filterable: true, groupable: false, aggregatable: true },
      { name: 'date', type: 'date', label: 'Date', filterable: true, groupable: true, aggregatable: false },
    ],
  },
  {
    type: 'cmdb',
    name: 'CMDB Assets',
    fields: [
      { name: 'id', type: 'string', label: 'Asset ID', filterable: true, groupable: false, aggregatable: false },
      { name: 'name', type: 'string', label: 'Name', filterable: true, groupable: false, aggregatable: false },
      { name: 'type', type: 'string', label: 'Type', filterable: true, groupable: true, aggregatable: false },
      { name: 'status', type: 'string', label: 'Status', filterable: true, groupable: true, aggregatable: false },
      { name: 'environment', type: 'string', label: 'Environment', filterable: true, groupable: true, aggregatable: false },
      { name: 'owner', type: 'string', label: 'Owner', filterable: true, groupable: true, aggregatable: false },
      { name: 'criticality', type: 'string', label: 'Criticality', filterable: true, groupable: true, aggregatable: false },
      { name: 'created_at', type: 'date', label: 'Created At', filterable: true, groupable: true, aggregatable: false },
      { name: 'updated_at', type: 'date', label: 'Updated At', filterable: true, groupable: true, aggregatable: false },
      { name: 'incident_count', type: 'number', label: 'Incident Count', filterable: true, groupable: false, aggregatable: true },
    ],
  },
  {
    type: 'workflow',
    name: 'Workflow Executions',
    fields: [
      { name: 'id', type: 'string', label: 'Execution ID', filterable: true, groupable: false, aggregatable: false },
      { name: 'workflow_id', type: 'string', label: 'Workflow ID', filterable: true, groupable: true, aggregatable: false },
      { name: 'status', type: 'string', label: 'Status', filterable: true, groupable: true, aggregatable: false },
      { name: 'triggered_by', type: 'string', label: 'Triggered By', filterable: true, groupable: true, aggregatable: false },
      { name: 'executed_at', type: 'date', label: 'Executed At', filterable: true, groupable: true, aggregatable: false },
      { name: 'completed_at', type: 'date', label: 'Completed At', filterable: true, groupable: true, aggregatable: false },
    ],
  },
  {
    type: 'metrics',
    name: 'System Metrics',
    fields: [
      { name: 'service', type: 'string', label: 'Service', filterable: true, groupable: true, aggregatable: false },
      { name: 'metric_name', type: 'string', label: 'Metric Name', filterable: true, groupable: true, aggregatable: false },
      { name: 'value', type: 'number', label: 'Value', filterable: true, groupable: false, aggregatable: true },
      { name: 'timestamp', type: 'date', label: 'Timestamp', filterable: true, groupable: true, aggregatable: false },
      { name: 'cpu_usage', type: 'number', label: 'CPU Usage %', filterable: true, groupable: false, aggregatable: true },
      { name: 'memory_usage', type: 'number', label: 'Memory Usage %', filterable: true, groupable: false, aggregatable: true },
      { name: 'request_count', type: 'number', label: 'Request Count', filterable: true, groupable: false, aggregatable: true },
      { name: 'error_rate', type: 'number', label: 'Error Rate %', filterable: true, groupable: false, aggregatable: true },
      { name: 'latency_p50', type: 'number', label: 'Latency P50 (ms)', filterable: true, groupable: false, aggregatable: true },
      { name: 'latency_p99', type: 'number', label: 'Latency P99 (ms)', filterable: true, groupable: false, aggregatable: true },
    ],
  },
  {
    type: 'logs',
    name: 'Logs',
    fields: [
      { name: 'timestamp', type: 'date', label: 'Timestamp', filterable: true, groupable: true, aggregatable: false },
      { name: 'level', type: 'string', label: 'Level', filterable: true, groupable: true, aggregatable: false },
      { name: 'service', type: 'string', label: 'Service', filterable: true, groupable: true, aggregatable: false },
      { name: 'message', type: 'string', label: 'Message', filterable: true, groupable: false, aggregatable: false },
      { name: 'trace_id', type: 'string', label: 'Trace ID', filterable: true, groupable: false, aggregatable: false },
      { name: 'user_id', type: 'string', label: 'User ID', filterable: true, groupable: true, aggregatable: false },
    ],
  },
];

export const VISUALIZATION_DEFAULTS: Record<string, Partial<import('@/types/dashboard.types').DashboardPanel['options']>> = {
  stat: {
    colorMode: 'value',
    graphMode: 'area',
    textMode: 'auto',
    reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false },
  },
  gauge: {
    reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false },
  },
  bar: {
    orientation: 'vertical',
    stacking: 'none',
    legend: { show: true, position: 'bottom' },
    tooltip: { mode: 'multi' },
  },
  line: {
    fillOpacity: 10,
    lineWidth: 2,
    pointSize: 5,
    showPoints: 'auto',
    legend: { show: true, position: 'bottom' },
    tooltip: { mode: 'multi' },
  },
  area: {
    fillOpacity: 40,
    lineWidth: 1,
    stacking: 'none',
    legend: { show: true, position: 'bottom' },
    tooltip: { mode: 'multi' },
  },
  pie: {
    legend: { show: true, position: 'right' },
    tooltip: { mode: 'single' },
  },
  donut: {
    legend: { show: true, position: 'right' },
    tooltip: { mode: 'single' },
  },
  table: {
    showHeader: true,
    filterable: true,
    sortBy: [],
  },
  heatmap: {
    legend: { show: true, position: 'bottom' },
    tooltip: { mode: 'single' },
  },
  logs: {
    showHeader: true,
  },
  text: {
    mode: 'markdown',
    content: '# Title\n\nYour content here...',
  },
};

export const TIME_RANGE_OPTIONS = [
  { value: 'now-5m', label: 'Last 5 minutes' },
  { value: 'now-15m', label: 'Last 15 minutes' },
  { value: 'now-30m', label: 'Last 30 minutes' },
  { value: 'now-1h', label: 'Last 1 hour' },
  { value: 'now-3h', label: 'Last 3 hours' },
  { value: 'now-6h', label: 'Last 6 hours' },
  { value: 'now-12h', label: 'Last 12 hours' },
  { value: 'now-24h', label: 'Last 24 hours' },
  { value: 'now-2d', label: 'Last 2 days' },
  { value: 'now-7d', label: 'Last 7 days' },
  { value: 'now-30d', label: 'Last 30 days' },
  { value: 'now-90d', label: 'Last 90 days' },
  { value: 'now-1y', label: 'Last 1 year' },
];

export const REFRESH_INTERVALS = [
  { value: 0, label: 'Off' },
  { value: 5, label: '5s' },
  { value: 10, label: '10s' },
  { value: 30, label: '30s' },
  { value: 60, label: '1m' },
  { value: 300, label: '5m' },
  { value: 900, label: '15m' },
  { value: 1800, label: '30m' },
  { value: 3600, label: '1h' },
];

export const AGGREGATION_OPTIONS = [
  { value: 'count', label: 'Count' },
  { value: 'sum', label: 'Sum' },
  { value: 'avg', label: 'Average' },
  { value: 'min', label: 'Minimum' },
  { value: 'max', label: 'Maximum' },
  { value: 'unique', label: 'Unique Count' },
  { value: 'percentile', label: 'Percentile' },
];

export const FILTER_OPERATORS = [
  { value: 'eq', label: 'Equals' },
  { value: 'neq', label: 'Not Equals' },
  { value: 'gt', label: 'Greater Than' },
  { value: 'gte', label: 'Greater or Equal' },
  { value: 'lt', label: 'Less Than' },
  { value: 'lte', label: 'Less or Equal' },
  { value: 'contains', label: 'Contains' },
  { value: 'in', label: 'In List' },
  { value: 'between', label: 'Between' },
  { value: 'regex', label: 'Regex' },
];

export const COLOR_PALETTES = {
  default: ['#2563eb', '#16a34a', '#dc2626', '#ca8a04', '#9333ea', '#0891b2', '#c026d3', '#ea580c'],
  warm: ['#dc2626', '#ea580c', '#f59e0b', '#ca8a04', '#84cc16', '#22c55e'],
  cool: ['#06b6d4', '#0ea5e9', '#3b82f6', '#6366f1', '#8b5cf6', '#a855f7'],
  monochrome: ['#1f2937', '#374151', '#4b5563', '#6b7280', '#9ca3af', '#d1d5db'],
  status: { success: '#16a34a', warning: '#ca8a04', error: '#dc2626', info: '#2563eb' },
};

export const UNIT_OPTIONS = [
  { group: 'None', options: [{ value: 'none', label: 'None' }] },
  { group: 'Time', options: [
    { value: 'ms', label: 'Milliseconds' },
    { value: 's', label: 'Seconds' },
    { value: 'm', label: 'Minutes' },
    { value: 'h', label: 'Hours' },
    { value: 'd', label: 'Days' },
  ]},
  { group: 'Data', options: [
    { value: 'bytes', label: 'Bytes' },
    { value: 'kbytes', label: 'Kilobytes' },
    { value: 'mbytes', label: 'Megabytes' },
    { value: 'gbytes', label: 'Gigabytes' },
  ]},
  { group: 'Throughput', options: [
    { value: 'reqps', label: 'Requests/sec' },
    { value: 'ops', label: 'Operations/sec' },
  ]},
  { group: 'Percent', options: [
    { value: 'percent', label: 'Percent (0-100)' },
    { value: 'percentunit', label: 'Percent (0-1)' },
  ]},
  { group: 'Currency', options: [
    { value: 'currencyUSD', label: 'USD ($)' },
    { value: 'currencyEUR', label: 'EUR (€)' },
    { value: 'currencyGBP', label: 'GBP (£)' },
  ]},
];

export function getDataSourceSchema(type: string): DataSourceSchema | undefined {
  return DATA_SOURCE_SCHEMAS.find(s => s.type === type);
}

export function getFilterableFields(type: string) {
  return getDataSourceSchema(type)?.fields.filter(f => f.filterable) || [];
}

export function getGroupableFields(type: string) {
  return getDataSourceSchema(type)?.fields.filter(f => f.groupable) || [];
}

export function getAggregatableFields(type: string) {
  return getDataSourceSchema(type)?.fields.filter(f => f.aggregatable) || [];
}
