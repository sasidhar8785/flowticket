/**
 * Seed Default Dashboard Templates
 * 
 * These templates are available to all tenants and can be instantiated
 * as new dashboards for any tenant.
 * 
 * Usage: node scripts/seed-dashboard-templates.cjs
 */

const { Pool } = require('pg');

const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5434'),
  database: process.env.DB_NAME || 'flowticket',
  user: process.env.DB_USER || 'flowticket',
  password: process.env.DB_PASSWORD || 'flowticket123'
});

// Dashboard Templates
const dashboardTemplates = [
  // =====================================
  // 1. EXECUTIVE OVERVIEW DASHBOARD
  // =====================================
  {
    name: 'Executive Overview',
    description: 'High-level KPIs and metrics for executive review - includes total tickets, status breakdown, priority distribution, and trend analysis',
    category: 'Executive',
    tags: ['executive', 'overview', 'kpi', 'trending'],
    time_range: '30d',
    is_system_template: true,
    panels: [
      // Row 1: KPI Stats
      {
        id: 'exec-1',
        title: 'Total Tickets',
        type: 'stat',
        gridPos: { x: 0, y: 0, w: 4, h: 3, minW: 2, minH: 2 },
        queries: [{
          id: 'q1',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [],
          limit: 1
        }],
        transformations: [],
        options: { colorMode: 'value', graphMode: 'area' },
        fieldConfig: {
          defaults: {
            unit: 'none',
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#22c55e' },
                { value: 100, color: '#f59e0b' },
                { value: 500, color: '#ef4444' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'exec-2',
        title: 'Open Tickets',
        type: 'stat',
        gridPos: { x: 4, y: 0, w: 4, h: 3, minW: 2, minH: 2 },
        queries: [{
          id: 'q2',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'in', value: ['open', 'in_progress'], enabled: true }],
          limit: 1
        }],
        transformations: [],
        options: { colorMode: 'background' },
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
        id: 'exec-3',
        title: 'Critical Priority',
        type: 'stat',
        gridPos: { x: 8, y: 0, w: 4, h: 3, minW: 2, minH: 2 },
        queries: [{
          id: 'q3',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'priority', operator: 'eq', value: 'critical', enabled: true }],
          limit: 1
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
        id: 'exec-4',
        title: 'Resolved This Period',
        type: 'stat',
        gridPos: { x: 12, y: 0, w: 4, h: 3, minW: 2, minH: 2 },
        queries: [{
          id: 'q4',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'in', value: ['resolved', 'closed'], enabled: true }],
          limit: 1
        }],
        transformations: [],
        options: { colorMode: 'value' },
        fieldConfig: {
          defaults: {
            unit: 'none',
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#ef4444' },
                { value: 10, color: '#f59e0b' },
                { value: 25, color: '#22c55e' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'exec-5',
        title: 'Active Users',
        type: 'stat',
        gridPos: { x: 16, y: 0, w: 4, h: 3, minW: 2, minH: 2 },
        queries: [{
          id: 'q5',
          dataSource: 'users',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [],
          limit: 1
        }],
        transformations: [],
        options: { colorMode: 'none' },
        fieldConfig: { defaults: { unit: 'none' }, overrides: [] },
        links: []
      },
      {
        id: 'exec-6',
        title: 'High Priority',
        type: 'stat',
        gridPos: { x: 20, y: 0, w: 4, h: 3, minW: 2, minH: 2 },
        queries: [{
          id: 'q6',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'priority', operator: 'eq', value: 'high', enabled: true }],
          limit: 1
        }],
        transformations: [],
        options: {},
        fieldConfig: { defaults: { unit: 'none' }, overrides: [] },
        links: []
      },
      // Row 2: Charts
      {
        id: 'exec-7',
        title: 'Tickets by Status',
        type: 'pie',
        gridPos: { x: 0, y: 3, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q7',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'status' }],
          filters: [],
          limit: 20
        }],
        transformations: [],
        options: { legend: { show: true, position: 'right' } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'exec-8',
        title: 'Tickets by Priority',
        type: 'bar',
        gridPos: { x: 8, y: 3, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q8',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'priority' }],
          filters: [],
          limit: 10
        }],
        transformations: [],
        options: { legend: { show: false }, orientation: 'vertical' },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'exec-9',
        title: 'Tickets by Category',
        type: 'donut',
        gridPos: { x: 16, y: 3, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q9',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'category' }],
          filters: [],
          limit: 15
        }],
        transformations: [],
        options: { legend: { show: true, position: 'bottom' } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Row 3: Trends
      {
        id: 'exec-10',
        title: 'Ticket Trend',
        type: 'line',
        gridPos: { x: 0, y: 9, w: 12, h: 6, minW: 6, minH: 4 },
        queries: [{
          id: 'q10',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'created_at', interval: 'day' }],
          filters: [],
          limit: 60
        }],
        transformations: [],
        options: { legend: { show: true }, lineWidth: 2, fillOpacity: 20, showPoints: 'auto' },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'exec-11',
        title: 'Resolution Trend',
        type: 'area',
        gridPos: { x: 12, y: 9, w: 12, h: 6, minW: 6, minH: 4 },
        queries: [{
          id: 'q11',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'created_at', interval: 'day' }],
          filters: [{ field: 'status', operator: 'in', value: ['resolved', 'closed'], enabled: true }],
          limit: 60
        }],
        transformations: [],
        options: { legend: { show: true }, fillOpacity: 50 },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Row 4: Table
      {
        id: 'exec-12',
        title: 'Status Summary',
        type: 'table',
        gridPos: { x: 0, y: 15, w: 24, h: 5, minW: 12, minH: 4 },
        queries: [{
          id: 'q12',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'status' }],
          filters: [],
          limit: 50
        }],
        transformations: [],
        options: { showHeader: true, filterable: true },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      }
    ]
  },

  // =====================================
  // 2. OPERATIONS COMMAND CENTER
  // =====================================
  {
    name: 'Operations Command Center',
    description: 'Real-time operational metrics for ops teams - monitors incident status, priority distribution, and hourly volume',
    category: 'Operations',
    tags: ['operations', 'real-time', 'incidents', 'monitoring'],
    time_range: '24h',
    is_system_template: true,
    panels: [
      // Row 1: Status Stats
      {
        id: 'ops-1',
        title: 'Open Incidents',
        type: 'stat',
        gridPos: { x: 0, y: 0, w: 6, h: 4, minW: 3, minH: 3 },
        queries: [{
          id: 'q1',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'eq', value: 'open', enabled: true }],
          limit: 1
        }],
        transformations: [],
        options: { colorMode: 'value', graphMode: 'area' },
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
        id: 'ops-2',
        title: 'In Progress',
        type: 'stat',
        gridPos: { x: 6, y: 0, w: 6, h: 4, minW: 3, minH: 3 },
        queries: [{
          id: 'q2',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'eq', value: 'in_progress', enabled: true }],
          limit: 1
        }],
        transformations: [],
        options: { colorMode: 'background' },
        fieldConfig: {
          defaults: { color: { mode: 'fixed', fixedColor: '#3b82f6' } },
          overrides: []
        },
        links: []
      },
      {
        id: 'ops-3',
        title: 'Pending Review',
        type: 'stat',
        gridPos: { x: 12, y: 0, w: 6, h: 4, minW: 3, minH: 3 },
        queries: [{
          id: 'q3',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'eq', value: 'pending', enabled: true }],
          limit: 1
        }],
        transformations: [],
        options: { colorMode: 'background' },
        fieldConfig: {
          defaults: { color: { mode: 'fixed', fixedColor: '#a855f7' } },
          overrides: []
        },
        links: []
      },
      {
        id: 'ops-4',
        title: 'Resolved',
        type: 'stat',
        gridPos: { x: 18, y: 0, w: 6, h: 4, minW: 3, minH: 3 },
        queries: [{
          id: 'q4',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'in', value: ['resolved', 'closed'], enabled: true }],
          limit: 1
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
      // Row 2: Charts
      {
        id: 'ops-5',
        title: 'Priority Distribution',
        type: 'bar',
        gridPos: { x: 0, y: 4, w: 12, h: 7, minW: 6, minH: 5 },
        queries: [{
          id: 'q5',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'priority' }],
          filters: [],
          limit: 10
        }],
        transformations: [],
        options: { orientation: 'horizontal', legend: { show: false } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'ops-6',
        title: 'Category Breakdown',
        type: 'pie',
        gridPos: { x: 12, y: 4, w: 12, h: 7, minW: 6, minH: 5 },
        queries: [{
          id: 'q6',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'category' }],
          filters: [],
          limit: 15
        }],
        transformations: [],
        options: { legend: { show: true, position: 'right' } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Row 3: Trends
      {
        id: 'ops-7',
        title: 'Hourly Volume',
        type: 'line',
        gridPos: { x: 0, y: 11, w: 16, h: 6, minW: 8, minH: 4 },
        queries: [{
          id: 'q7',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'created_at', interval: 'hour' }],
          filters: [],
          limit: 48
        }],
        transformations: [],
        options: { lineWidth: 2, showPoints: 'always', pointSize: 4 },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'ops-8',
        title: 'Status Summary',
        type: 'table',
        gridPos: { x: 16, y: 11, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q8',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'status' }],
          filters: [],
          limit: 20
        }],
        transformations: [],
        options: { showHeader: true, filterable: true },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      }
    ]
  },

  // =====================================
  // 3. TEAM PERFORMANCE
  // =====================================
  {
    name: 'Team Performance',
    description: 'Team metrics and workload distribution - tracks agent workload, ticket assignments, and weekly trends',
    category: 'Team',
    tags: ['team', 'performance', 'workload', 'agents'],
    time_range: '7d',
    is_system_template: true,
    panels: [
      // Row 1: Stats
      {
        id: 'team-1',
        title: 'Total Team Members',
        type: 'stat',
        gridPos: { x: 0, y: 0, w: 6, h: 3, minW: 3, minH: 2 },
        queries: [{
          id: 'q1',
          dataSource: 'users',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [],
          limit: 1
        }],
        transformations: [],
        options: { colorMode: 'none' },
        fieldConfig: { defaults: { unit: 'none' }, overrides: [] },
        links: []
      },
      {
        id: 'team-2',
        title: 'Total Tickets',
        type: 'stat',
        gridPos: { x: 6, y: 0, w: 6, h: 3, minW: 3, minH: 2 },
        queries: [{
          id: 'q2',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [],
          limit: 1
        }],
        transformations: [],
        options: { colorMode: 'value' },
        fieldConfig: {
          defaults: {
            decimals: 0,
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
        id: 'team-3',
        title: 'Open Tickets',
        type: 'stat',
        gridPos: { x: 12, y: 0, w: 6, h: 3, minW: 3, minH: 2 },
        queries: [{
          id: 'q3',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'eq', value: 'open', enabled: true }],
          limit: 1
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
        id: 'team-4',
        title: 'Resolved Count',
        type: 'stat',
        gridPos: { x: 18, y: 0, w: 6, h: 3, minW: 3, minH: 2 },
        queries: [{
          id: 'q4',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'in', value: ['resolved', 'closed'], enabled: true }],
          limit: 1
        }],
        transformations: [],
        options: {},
        fieldConfig: { defaults: { unit: 'none' }, overrides: [] },
        links: []
      },
      // Row 2: Charts
      {
        id: 'team-5',
        title: 'Workload by Status',
        type: 'bar',
        gridPos: { x: 0, y: 3, w: 12, h: 6, minW: 6, minH: 4 },
        queries: [{
          id: 'q5',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'status' }],
          filters: [],
          limit: 10
        }],
        transformations: [],
        options: { orientation: 'vertical', stacking: 'none', legend: { show: true, position: 'bottom' } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'team-6',
        title: 'Priority Mix',
        type: 'donut',
        gridPos: { x: 12, y: 3, w: 12, h: 6, minW: 6, minH: 4 },
        queries: [{
          id: 'q6',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'priority' }],
          filters: [],
          limit: 10
        }],
        transformations: [],
        options: { legend: { show: true, position: 'right' } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Row 3: Trend
      {
        id: 'team-7',
        title: 'Weekly Trend',
        type: 'area',
        gridPos: { x: 0, y: 9, w: 24, h: 6, minW: 12, minH: 4 },
        queries: [{
          id: 'q7',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'created_at', interval: 'day' }],
          filters: [],
          limit: 30
        }],
        transformations: [],
        options: { fillOpacity: 30, lineWidth: 2, legend: { show: true } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Row 4: Table
      {
        id: 'team-8',
        title: 'Category Distribution',
        type: 'table',
        gridPos: { x: 0, y: 15, w: 24, h: 5, minW: 12, minH: 4 },
        queries: [{
          id: 'q8',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'category' }],
          filters: [],
          limit: 30
        }],
        transformations: [],
        options: { showHeader: true, filterable: true },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      }
    ]
  },

  // =====================================
  // 4. SERVICE DESK METRICS
  // =====================================
  {
    name: 'Service Desk Metrics',
    description: 'Service desk performance metrics - gauge-based health indicators, category breakdown, and daily volume tracking',
    category: 'Service Desk',
    tags: ['service-desk', 'metrics', 'support', 'sla'],
    time_range: '14d',
    is_system_template: true,
    panels: [
      // Row 1: Gauges
      {
        id: 'sd-1',
        title: 'Total Tickets',
        type: 'gauge',
        gridPos: { x: 0, y: 0, w: 6, h: 4, minW: 4, minH: 3 },
        queries: [{
          id: 'q1',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [],
          limit: 1
        }],
        transformations: [],
        options: {},
        fieldConfig: {
          defaults: {
            unit: 'none',
            min: 0,
            max: 500,
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#22c55e' },
                { value: 200, color: '#f59e0b' },
                { value: 400, color: '#ef4444' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'sd-2',
        title: 'Open Tickets',
        type: 'gauge',
        gridPos: { x: 6, y: 0, w: 6, h: 4, minW: 4, minH: 3 },
        queries: [{
          id: 'q2',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'eq', value: 'open', enabled: true }],
          limit: 1
        }],
        transformations: [],
        options: {},
        fieldConfig: {
          defaults: {
            unit: 'none',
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
      {
        id: 'sd-3',
        title: 'Resolved Tickets',
        type: 'gauge',
        gridPos: { x: 12, y: 0, w: 6, h: 4, minW: 4, minH: 3 },
        queries: [{
          id: 'q3',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'in', value: ['resolved', 'closed'], enabled: true }],
          limit: 1
        }],
        transformations: [],
        options: {},
        fieldConfig: {
          defaults: {
            unit: 'none',
            min: 0,
            max: 500,
            thresholds: {
              mode: 'absolute',
              steps: [
                { value: 0, color: '#ef4444' },
                { value: 100, color: '#f59e0b' },
                { value: 200, color: '#22c55e' }
              ]
            }
          },
          overrides: []
        },
        links: []
      },
      {
        id: 'sd-4',
        title: 'Pending Tickets',
        type: 'gauge',
        gridPos: { x: 18, y: 0, w: 6, h: 4, minW: 4, minH: 3 },
        queries: [{
          id: 'q4',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [],
          filters: [{ field: 'status', operator: 'eq', value: 'pending', enabled: true }],
          limit: 1
        }],
        transformations: [],
        options: {},
        fieldConfig: {
          defaults: {
            min: 0,
            max: 50,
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
      // Row 2: Charts
      {
        id: 'sd-5',
        title: 'Tickets by Category',
        type: 'pie',
        gridPos: { x: 0, y: 4, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q5',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'category' }],
          filters: [],
          limit: 15
        }],
        transformations: [],
        options: { legend: { show: true, position: 'bottom' } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'sd-6',
        title: 'Tickets by Status',
        type: 'bar',
        gridPos: { x: 8, y: 4, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q6',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'status' }],
          filters: [],
          limit: 10
        }],
        transformations: [],
        options: { orientation: 'vertical', legend: { show: false } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      {
        id: 'sd-7',
        title: 'Priority Breakdown',
        type: 'bar',
        gridPos: { x: 16, y: 4, w: 8, h: 6, minW: 4, minH: 4 },
        queries: [{
          id: 'q7',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'priority' }],
          filters: [],
          limit: 10
        }],
        transformations: [],
        options: { orientation: 'horizontal', stacking: 'none' },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Row 3: Volume Trend
      {
        id: 'sd-8',
        title: 'Daily Ticket Volume',
        type: 'line',
        gridPos: { x: 0, y: 10, w: 24, h: 6, minW: 12, minH: 4 },
        queries: [{
          id: 'q8',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'created_at', interval: 'day' }],
          filters: [],
          limit: 60
        }],
        transformations: [],
        options: { lineWidth: 2, showPoints: 'auto', legend: { show: true, position: 'bottom' } },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      },
      // Row 4: Table
      {
        id: 'sd-9',
        title: 'Status Summary',
        type: 'table',
        gridPos: { x: 0, y: 16, w: 24, h: 5, minW: 12, minH: 4 },
        queries: [{
          id: 'q9',
          dataSource: 'tickets',
          metrics: [{ field: '*', aggregation: 'count', alias: 'value' }],
          groupBy: [{ field: 'status' }],
          filters: [],
          limit: 20
        }],
        transformations: [],
        options: { showHeader: true, filterable: true },
        fieldConfig: { defaults: {}, overrides: [] },
        links: []
      }
    ]
  }
];

async function seedDashboardTemplates() {
  console.log('🚀 Seeding Dashboard Templates...\n');

  try {
    // Clear existing templates with same names
    const names = dashboardTemplates.map(t => t.name);
    await pool.query(
      'DELETE FROM dashboard_templates WHERE name = ANY($1)',
      [names]
    );
    console.log(`✅ Cleared existing templates with names: ${names.join(', ')}`);

    // Insert each template
    for (const template of dashboardTemplates) {
      await pool.query(`
        INSERT INTO dashboard_templates (
          name, description, category, panels, tags, time_range, is_system_template
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [
        template.name,
        template.description,
        template.category,
        JSON.stringify(template.panels),
        template.tags,
        template.time_range,
        template.is_system_template
      ]);
      console.log(`✅ Created template: "${template.name}" (${template.panels.length} panels)`);
    }

    // Verify insertion
    const result = await pool.query(
      'SELECT id, name, category, jsonb_array_length(panels) as panel_count FROM dashboard_templates WHERE name = ANY($1)',
      [names]
    );
    
    console.log('\n📊 Templates Created:');
    console.table(result.rows);

    console.log('\n✨ Dashboard templates seeded successfully!');
    console.log('   Users can now create dashboards from these templates.');

  } catch (error) {
    console.error('❌ Error seeding dashboard templates:', error);
    throw error;
  } finally {
    await pool.end();
  }
}

seedDashboardTemplates().catch(console.error);
