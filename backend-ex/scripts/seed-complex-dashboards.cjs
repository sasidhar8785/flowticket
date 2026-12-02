#!/usr/bin/env node
/**
 * Seed Complex Dashboards for Testing
 * Run: node backend-ex/scripts/seed-complex-dashboards.js
 */

const { Pool } = require('pg');

const pool = new Pool({
  host: process.env.POSTGRES_HOST || 'localhost',
  port: parseInt(process.env.POSTGRES_PORT || '5434'),
  database: process.env.POSTGRES_DB || 'flowticket',
  user: process.env.POSTGRES_USER || 'flowticket',
  password: process.env.POSTGRES_PASSWORD || 'flowticket123',
});

const TENANT_ID = '10000000-0000-0000-0000-000000000001';
const DEFAULT_USER_ID = '00000000-0000-0000-0000-000000000001';

// Get first user for the tenant (fallback to default)
async function getFirstUser() {
  try {
    const result = await pool.query('SELECT id FROM users LIMIT 1');
    return result.rows[0]?.id || DEFAULT_USER_ID;
  } catch {
    return DEFAULT_USER_ID;
  }
}

const complexDashboards = [
  {
    name: 'Executive Overview Dashboard',
    description: 'High-level KPIs and metrics for executive review with all visualization types',
    panels: [
      // Row 1: Key Stats
      {
        id: 'panel-exec-1',
        title: 'Total Tickets',
        type: 'stat',
        gridPos: { x: 0, y: 0, w: 4, h: 3, minW: 2, minH: 2 },
        queries: [{
          id: 'q1',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: []
        }],
        transformations: [],
        options: { colorMode: 'value', graphMode: 'area' },
        fieldConfig: {
          defaults: {
            unit: 'none',
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#22c55e', label: 'Low' },
                { value: 100, color: '#f59e0b', label: 'Medium' },
                { value: 500, color: '#ef4444', label: 'High' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'panel-exec-2',
        title: 'Open Tickets',
        type: 'stat',
        gridPos: { x: 4, y: 0, w: 4, h: 3, minW: 2, minH: 2 },
        queries: [{
          id: 'q2',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'in', value: ['open', 'in_progress'] }]
        }],
        transformations: [],
        options: { colorMode: 'background', graphMode: 'none' },
        fieldConfig: {
          defaults: {
            unit: 'none',
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#22c55e' },
                { value: 50, color: '#f59e0b' },
                { value: 100, color: '#ef4444' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'panel-exec-3',
        title: 'Critical Priority',
        type: 'stat',
        gridPos: { x: 8, y: 0, w: 4, h: 3, minW: 2, minH: 2 },
        queries: [{
          id: 'q3',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'priority', operator: '=', value: 'critical' }]
        }],
        transformations: [],
        options: { colorMode: 'value' },
        fieldConfig: {
          defaults: {
            unit: 'none',
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#22c55e' },
                { value: 5, color: '#f59e0b' },
                { value: 10, color: '#ef4444' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'panel-exec-4',
        title: 'SLA Compliance',
        type: 'gauge',
        gridPos: { x: 12, y: 0, w: 4, h: 3, minW: 2, minH: 2 },
        queries: [{
          id: 'q4',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: []
        }],
        transformations: [],
        options: {},
        fieldConfig: {
          defaults: {
            unit: 'percent',
            min: 0,
            max: 100,
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#ef4444' },
                { value: 70, color: '#f59e0b' },
                { value: 90, color: '#22c55e' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'panel-exec-5',
        title: 'Active Users',
        type: 'stat',
        gridPos: { x: 16, y: 0, w: 4, h: 3, minW: 2, minH: 2 },
        queries: [{
          id: 'q5',
          dataSource: 'users',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: []
        }],
        transformations: [],
        options: { colorMode: 'none' },
        fieldConfig: { defaults: { unit: 'none' }, overrides: [] },
        links: []
      },
      {
        id: 'panel-exec-6',
        title: 'Avg Resolution Time',
        type: 'stat',
        gridPos: { x: 20, y: 0, w: 4, h: 3, minW: 2, minH: 2 },
        queries: [{
          id: 'q6',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: '=', value: 'resolved' }]
        }],
        transformations: [],
        options: {},
        fieldConfig: { defaults: { unit: 'none' }, overrides: [] },
        links: []
      },
      // Row 2: Charts
      {
        id: 'panel-exec-7',
        title: 'Tickets by Status',
        type: 'pie',
        gridPos: { x: 0, y: 3, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q7',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'status' }],
          filters: []
        }],
        transformations: [],
        options: { legend: { show: true, position: 'right' } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'panel-exec-8',
        title: 'Tickets by Priority',
        type: 'bar',
        gridPos: { x: 8, y: 3, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q8',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'priority' }],
          filters: []
        }],
        transformations: [],
        options: { 
          legend: { show: false },
          orientation: 'vertical',
          stacking: 'none'
        },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'panel-exec-9',
        title: 'Tickets by Category',
        type: 'donut',
        gridPos: { x: 16, y: 3, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q9',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'category' }],
          filters: []
        }],
        transformations: [],
        options: { legend: { show: true, position: 'bottom' } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Row 3: Time Series
      {
        id: 'panel-exec-10',
        title: 'Ticket Trend (Last 30 Days)',
        type: 'line',
        gridPos: { x: 0, y: 9, w: 12, h: 6, minW: 6, minH: 4 },
        queries: [{
          id: 'q10',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'created_at', interval: 'day' }],
          filters: []
        }],
        transformations: [],
        options: { 
          legend: { show: true },
          lineWidth: 2,
          fillOpacity: 20,
          showPoints: 'auto'
        },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'panel-exec-11',
        title: 'Resolution Trend',
        type: 'area',
        gridPos: { x: 12, y: 9, w: 12, h: 6, minW: 6, minH: 4 },
        queries: [{
          id: 'q11',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'created_at', interval: 'day' }],
          filters: [{ field: 'status', operator: 'in', value: ['resolved', 'closed'] }]
        }],
        transformations: [],
        options: { 
          legend: { show: true },
          fillOpacity: 50,
          stacking: 'none'
        },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Row 4: Table
      {
        id: 'panel-exec-12',
        title: 'Recent Tickets',
        type: 'table',
        gridPos: { x: 0, y: 15, w: 24, h: 6, minW: 12, minH: 4 },
        queries: [{
          id: 'q12',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'status' }, { field: 'priority' }],
          filters: []
        }],
        transformations: [],
        options: { 
          showHeader: true,
          filterable: true
        },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      }
    ],
    tags: ['executive', 'overview', 'kpi'],
    time_range: '30d',
    auto_refresh: true,
    refresh_interval: 60
  },
  {
    name: 'Operations Command Center',
    description: 'Real-time operational metrics with advanced visualizations',
    panels: [
      // Header Stats Row
      {
        id: 'panel-ops-1',
        title: 'Open Incidents',
        type: 'stat',
        gridPos: { x: 0, y: 0, w: 6, h: 4, minW: 3, minH: 3 },
        queries: [{
          id: 'q1',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: '=', value: 'open' }]
        }],
        transformations: [],
        options: { colorMode: 'value', graphMode: 'area', textMode: 'value_and_name' },
        fieldConfig: {
          defaults: {
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#22c55e' },
                { value: 25, color: '#f59e0b' },
                { value: 50, color: '#ef4444' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'panel-ops-2',
        title: 'In Progress',
        type: 'stat',
        gridPos: { x: 6, y: 0, w: 6, h: 4, minW: 3, minH: 3 },
        queries: [{
          id: 'q2',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: '=', value: 'in_progress' }]
        }],
        transformations: [],
        options: { colorMode: 'background' },
        fieldConfig: {
          defaults: {
            color: { mode: 'fixed', fixedColor: '#3b82f6' }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'panel-ops-3',
        title: 'Pending Review',
        type: 'stat',
        gridPos: { x: 12, y: 0, w: 6, h: 4, minW: 3, minH: 3 },
        queries: [{
          id: 'q3',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: '=', value: 'pending' }]
        }],
        transformations: [],
        options: { colorMode: 'background' },
        fieldConfig: {
          defaults: {
            color: { mode: 'fixed', fixedColor: '#a855f7' }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'panel-ops-4',
        title: 'Resolved Today',
        type: 'stat',
        gridPos: { x: 18, y: 0, w: 6, h: 4, minW: 3, minH: 3 },
        queries: [{
          id: 'q4',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'in', value: ['resolved', 'closed'] }]
        }],
        transformations: [],
        options: { colorMode: 'value' },
        fieldConfig: {
          defaults: {
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#ef4444' },
                { value: 10, color: '#f59e0b' },
                { value: 20, color: '#22c55e' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      // Priority Distribution
      {
        id: 'panel-ops-5',
        title: 'Priority Distribution',
        type: 'bar',
        gridPos: { x: 0, y: 4, w: 12, h: 7, minW: 6, minH: 5 },
        queries: [{
          id: 'q5',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'priority' }],
          filters: [{ field: 'status', operator: 'not in', value: ['closed', 'resolved'] }]
        }],
        transformations: [],
        options: { 
          orientation: 'horizontal',
          legend: { show: false }
        },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'panel-ops-6',
        title: 'Category Breakdown',
        type: 'pie',
        gridPos: { x: 12, y: 4, w: 12, h: 7, minW: 6, minH: 5 },
        queries: [{
          id: 'q6',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'category' }],
          filters: []
        }],
        transformations: [],
        options: { legend: { show: true, position: 'right' } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Timeline
      {
        id: 'panel-ops-7',
        title: 'Hourly Ticket Volume',
        type: 'line',
        gridPos: { x: 0, y: 11, w: 16, h: 6, minW: 8, minH: 4 },
        queries: [{
          id: 'q7',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'created_at', interval: 'hour' }],
          filters: []
        }],
        transformations: [],
        options: { 
          lineWidth: 2,
          showPoints: 'always',
          pointSize: 4
        },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'panel-ops-8',
        title: 'Status Gauge',
        type: 'gauge',
        gridPos: { x: 16, y: 11, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q8',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: '=', value: 'open' }]
        }],
        transformations: [],
        options: {},
        fieldConfig: {
          defaults: {
            min: 0,
            max: 100,
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#22c55e' },
                { value: 30, color: '#f59e0b' },
                { value: 60, color: '#ef4444' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      // Bottom Table
      {
        id: 'panel-ops-9',
        title: 'Status by Priority Matrix',
        type: 'table',
        gridPos: { x: 0, y: 17, w: 24, h: 5, minW: 12, minH: 4 },
        queries: [{
          id: 'q9',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'status' }, { field: 'priority' }],
          filters: []
        }],
        transformations: [],
        options: { showHeader: true, filterable: true },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      }
    ],
    tags: ['operations', 'real-time', 'incidents'],
    time_range: '24h',
    auto_refresh: true,
    refresh_interval: 30
  },
  {
    name: 'Team Performance Analytics',
    description: 'Comprehensive team metrics and workload distribution analysis',
    panels: [
      // Team Stats
      {
        id: 'panel-team-1',
        title: 'Total Team Members',
        type: 'stat',
        gridPos: { x: 0, y: 0, w: 6, h: 3, minW: 3, minH: 2 },
        queries: [{
          id: 'q1',
          dataSource: 'users',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: []
        }],
        transformations: [],
        options: { colorMode: 'none' },
        fieldConfig: { defaults: { unit: 'none' }, overrides: [] },
        links: []
      },
      {
        id: 'panel-team-2',
        title: 'Tickets Per Agent (Avg)',
        type: 'stat',
        gridPos: { x: 6, y: 0, w: 6, h: 3, minW: 3, minH: 2 },
        queries: [{
          id: 'q2',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: []
        }],
        transformations: [],
        options: { colorMode: 'value' },
        fieldConfig: { 
          defaults: { 
            decimals: 1,
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#22c55e' },
                { value: 20, color: '#f59e0b' },
                { value: 40, color: '#ef4444' }
              ]
            }
          }, 
          overrides: [] 
        },
        links: []
      },
      {
        id: 'panel-team-3',
        title: 'Unassigned Tickets',
        type: 'stat',
        gridPos: { x: 12, y: 0, w: 6, h: 3, minW: 3, minH: 2 },
        queries: [{
          id: 'q3',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: '=', value: 'open' }]
        }],
        transformations: [],
        options: { colorMode: 'background' },
        fieldConfig: {
          defaults: {
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#22c55e' },
                { value: 10, color: '#f59e0b' },
                { value: 25, color: '#ef4444' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'panel-team-4',
        title: 'Resolution Rate',
        type: 'gauge',
        gridPos: { x: 18, y: 0, w: 6, h: 3, minW: 3, minH: 2 },
        queries: [{
          id: 'q4',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'in', value: ['resolved', 'closed'] }]
        }],
        transformations: [],
        options: {},
        fieldConfig: {
          defaults: {
            unit: 'percent',
            min: 0,
            max: 100,
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#ef4444' },
                { value: 60, color: '#f59e0b' },
                { value: 85, color: '#22c55e' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      // Charts Row
      {
        id: 'panel-team-5',
        title: 'Workload by Status',
        type: 'bar',
        gridPos: { x: 0, y: 3, w: 12, h: 6, minW: 6, minH: 4 },
        queries: [{
          id: 'q5',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'status' }],
          filters: []
        }],
        transformations: [],
        options: { 
          orientation: 'vertical',
          stacking: 'none',
          legend: { show: true, position: 'bottom' }
        },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'panel-team-6',
        title: 'Priority Mix',
        type: 'donut',
        gridPos: { x: 12, y: 3, w: 12, h: 6, minW: 6, minH: 4 },
        queries: [{
          id: 'q6',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'priority' }],
          filters: []
        }],
        transformations: [],
        options: { legend: { show: true, position: 'right' } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Timeline
      {
        id: 'panel-team-7',
        title: 'Weekly Ticket Trend',
        type: 'area',
        gridPos: { x: 0, y: 9, w: 24, h: 6, minW: 12, minH: 4 },
        queries: [{
          id: 'q7',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'created_at', interval: 'day' }],
          filters: []
        }],
        transformations: [],
        options: { 
          fillOpacity: 30,
          lineWidth: 2,
          legend: { show: true }
        },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Bottom Table
      {
        id: 'panel-team-8',
        title: 'Ticket Distribution Summary',
        type: 'table',
        gridPos: { x: 0, y: 15, w: 24, h: 6, minW: 12, minH: 4 },
        queries: [{
          id: 'q8',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'category' }, { field: 'status' }],
          filters: []
        }],
        transformations: [],
        options: { showHeader: true, filterable: true },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      }
    ],
    tags: ['team', 'performance', 'agents', 'workload'],
    time_range: '7d',
    auto_refresh: true,
    refresh_interval: 120
  },
  {
    name: 'Service Desk Metrics',
    description: 'Detailed service desk performance with multiple visualization types',
    panels: [
      // Top row - gauges
      {
        id: 'panel-sd-1',
        title: 'First Response SLA',
        type: 'gauge',
        gridPos: { x: 0, y: 0, w: 6, h: 4, minW: 4, minH: 3 },
        queries: [{
          id: 'q1',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: []
        }],
        transformations: [],
        options: {},
        fieldConfig: {
          defaults: {
            unit: 'percent',
            min: 0,
            max: 100,
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#ef4444' },
                { value: 80, color: '#f59e0b' },
                { value: 95, color: '#22c55e' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'panel-sd-2',
        title: 'Resolution SLA',
        type: 'gauge',
        gridPos: { x: 6, y: 0, w: 6, h: 4, minW: 4, minH: 3 },
        queries: [{
          id: 'q2',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'in', value: ['resolved', 'closed'] }]
        }],
        transformations: [],
        options: {},
        fieldConfig: {
          defaults: {
            unit: 'percent',
            min: 0,
            max: 100,
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#ef4444' },
                { value: 75, color: '#f59e0b' },
                { value: 90, color: '#22c55e' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'panel-sd-3',
        title: 'Customer Satisfaction',
        type: 'gauge',
        gridPos: { x: 12, y: 0, w: 6, h: 4, minW: 4, minH: 3 },
        queries: [{
          id: 'q3',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: []
        }],
        transformations: [],
        options: {},
        fieldConfig: {
          defaults: {
            unit: 'percent',
            min: 0,
            max: 100,
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#ef4444' },
                { value: 70, color: '#f59e0b' },
                { value: 85, color: '#22c55e' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'panel-sd-4',
        title: 'Backlog Health',
        type: 'gauge',
        gridPos: { x: 18, y: 0, w: 6, h: 4, minW: 4, minH: 3 },
        queries: [{
          id: 'q4',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'not in', value: ['resolved', 'closed'] }]
        }],
        transformations: [],
        options: {},
        fieldConfig: {
          defaults: {
            min: 0,
            max: 100,
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#22c55e' },
                { value: 40, color: '#f59e0b' },
                { value: 70, color: '#ef4444' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      // Charts
      {
        id: 'panel-sd-5',
        title: 'Tickets by Channel',
        type: 'pie',
        gridPos: { x: 0, y: 4, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q5',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'category' }],
          filters: []
        }],
        transformations: [],
        options: { legend: { show: true, position: 'bottom' } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'panel-sd-6',
        title: 'Volume by Day of Week',
        type: 'bar',
        gridPos: { x: 8, y: 4, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q6',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'status' }],
          filters: []
        }],
        transformations: [],
        options: { 
          orientation: 'vertical',
          legend: { show: false }
        },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'panel-sd-7',
        title: 'Status Flow',
        type: 'bar',
        gridPos: { x: 16, y: 4, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q7',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'status' }],
          filters: []
        }],
        transformations: [],
        options: { 
          orientation: 'horizontal',
          stacking: 'none'
        },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Time series
      {
        id: 'panel-sd-8',
        title: 'Daily Ticket Volume vs Resolutions',
        type: 'line',
        gridPos: { x: 0, y: 10, w: 24, h: 6, minW: 12, minH: 4 },
        queries: [
          {
            id: 'q8a',
            dataSource: 'tickets',
            metrics: [{ field: '*', aggregation: 'count', alias: 'Created' }],
            groupBy: [{ field: 'created_at', interval: 'day' }],
            filters: []
          },
          {
            id: 'q8b',
            dataSource: 'tickets',
            metrics: [{ field: '*', aggregation: 'count', alias: 'Resolved' }],
            groupBy: [{ field: 'created_at', interval: 'day' }],
            filters: [{ field: 'status', operator: 'in', value: ['resolved', 'closed'] }]
          }
        ],
        transformations: [],
        options: { 
          lineWidth: 2,
          showPoints: 'auto',
          legend: { show: true, position: 'bottom' }
        },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Bottom stats and table
      {
        id: 'panel-sd-9',
        title: 'Detailed Breakdown',
        type: 'table',
        gridPos: { x: 0, y: 16, w: 24, h: 5, minW: 12, minH: 4 },
        queries: [{
          id: 'q9',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'priority' }, { field: 'status' }, { field: 'category' }],
          filters: []
        }],
        transformations: [],
        options: { showHeader: true, filterable: true },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      }
    ],
    tags: ['service-desk', 'sla', 'metrics', 'customer-service'],
    time_range: '14d',
    auto_refresh: true,
    refresh_interval: 60
  }
];

async function seedDashboards() {
  console.log('🚀 Starting complex dashboard seeding...\n');
  
  try {
    const userId = await getFirstUser();
    console.log(`📌 Using user ID: ${userId}`);
    console.log(`📌 Using tenant ID: ${TENANT_ID}\n`);

    for (const dashboard of complexDashboards) {
      console.log(`Creating dashboard: ${dashboard.name}...`);
      
      const query = `
        INSERT INTO dashboards (
          tenant_id, created_by, name, description, panels, 
          tags, time_range, auto_refresh, refresh_interval,
          is_public, is_template
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        ON CONFLICT DO NOTHING
        RETURNING id, name
      `;
      
      const result = await pool.query(query, [
        TENANT_ID,
        userId,
        dashboard.name,
        dashboard.description,
        JSON.stringify(dashboard.panels),
        dashboard.tags,
        dashboard.time_range,
        dashboard.auto_refresh,
        dashboard.refresh_interval,
        false, // is_public
        false  // is_template
      ]);
      
      if (result.rows.length > 0) {
        console.log(`  ✅ Created: ${result.rows[0].name} (ID: ${result.rows[0].id})`);
        console.log(`     - ${dashboard.panels.length} panels`);
        console.log(`     - Tags: ${dashboard.tags.join(', ')}`);
      } else {
        console.log(`  ⚠️  Dashboard "${dashboard.name}" already exists or failed to create`);
      }
    }
    
    console.log('\n✨ Dashboard seeding complete!');
    console.log(`\nCreated ${complexDashboards.length} complex dashboards with a total of ${complexDashboards.reduce((sum, d) => sum + d.panels.length, 0)} panels.`);
    console.log('\nTest these dashboards at: http://localhost:8080/dashboards');
    
  } catch (error) {
    console.error('❌ Error seeding dashboards:', error);
    throw error;
  } finally {
    await pool.end();
  }
}

seedDashboards();
