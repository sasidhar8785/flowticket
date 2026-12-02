import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate } from 'k6/metrics';
import { config } from './config.js';

// Custom metrics
const analyticsSuccessRate = new Rate('analytics_success');

export const options = {
  scenarios: {
    analytics_dashboard: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m', target: 20 },
        { duration: '3m', target: 20 },
        { duration: '1m', target: 40 },
        { duration: '3m', target: 40 },
        { duration: '1m', target: 0 },
      ],
    },
  },
  thresholds: {
    'analytics_success': ['rate>0.98'],
    'http_req_duration{endpoint:analytics_overview}': ['p(95)<800'],
    'http_req_duration{endpoint:analytics_tickets}': ['p(95)<600'],
    'http_req_duration{endpoint:analytics_sla}': ['p(95)<700'],
    'http_req_duration{endpoint:reports_generate}': ['p(95)<1500'],
  },
};

export function setup() {
  const loginRes = http.post(
    `${config.baseUrl}/api/auth/login`,
    JSON.stringify({
      email: config.testUsers.admin.email,
      password: config.testUsers.admin.password,
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': config.testUsers.admin.tenantId,
      },
    }
  );
  
  if (loginRes.status === 200) {
    const tokens = JSON.parse(loginRes.body);
    return { token: tokens.token, tenantId: config.testUsers.admin.tenantId };
  }
  
  throw new Error('Setup failed: Unable to login');
}

export default function (data) {
  const baseUrl = config.baseUrl;
  const token = data.token;
  const tenantId = data.tenantId;
  
  const authHeaders = {
    'Authorization': `Bearer ${token}`,
    'x-tenant-id': tenantId,
  };
  
  // Test 1: Dashboard Overview
  const overviewParams = {
    headers: authHeaders,
    tags: { endpoint: 'analytics_overview' },
  };
  
  const overviewRes = http.get(`${baseUrl}/api/analytics/overview`, overviewParams);
  const overviewSuccess = check(overviewRes, {
    'overview status is 200': (r) => r.status === 200,
    'overview has metrics': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.totalTickets !== undefined && body.openTickets !== undefined;
      } catch (e) {
        return false;
      }
    },
    'overview response time < 800ms': (r) => r.timings.duration < 800,
  });
  
  analyticsSuccessRate.add(overviewSuccess);
  
  sleep(2);
  
  // Test 2: Ticket Analytics
  const ticketParams = {
    headers: authHeaders,
    tags: { endpoint: 'analytics_tickets' },
  };
  
  const timeRange = ['7d', '30d', '90d'][Math.floor(Math.random() * 3)];
  const ticketRes = http.get(
    `${baseUrl}/api/analytics/tickets?range=${timeRange}`,
    ticketParams
  );
  
  check(ticketRes, {
    'ticket analytics status is 200': (r) => r.status === 200,
    'ticket analytics has data': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.byStatus || body.byPriority || body.byCategory;
      } catch (e) {
        return false;
      }
    },
    'ticket analytics response time < 600ms': (r) => r.timings.duration < 600,
  });
  
  sleep(1);
  
  // Test 3: SLA Compliance
  const slaParams = {
    headers: authHeaders,
    tags: { endpoint: 'analytics_sla' },
  };
  
  const slaRes = http.get(`${baseUrl}/api/analytics/sla`, slaParams);
  check(slaRes, {
    'sla analytics status is 200': (r) => r.status === 200,
    'sla analytics response time < 700ms': (r) => r.timings.duration < 700,
  });
  
  sleep(2);
  
  // Test 4: Agent Performance
  const agentParams = {
    headers: authHeaders,
    tags: { endpoint: 'analytics_agents' },
  };
  
  const agentRes = http.get(`${baseUrl}/api/analytics/agents`, agentParams);
  check(agentRes, {
    'agent analytics status is 200': (r) => r.status === 200,
    'agent analytics response time < 600ms': (r) => r.timings.duration < 600,
  });
  
  sleep(1);
  
  // Test 5: Generate Custom Report
  const reportPayload = JSON.stringify({
    type: 'ticket-summary',
    dateRange: {
      start: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
      end: new Date().toISOString(),
    },
    filters: {
      status: ['open', 'in-progress'],
      priority: ['high', 'urgent'],
    },
    groupBy: 'category',
  });
  
  const reportParams = {
    headers: {
      ...authHeaders,
      'Content-Type': 'application/json',
    },
    tags: { endpoint: 'reports_generate' },
  };
  
  const reportRes = http.post(`${baseUrl}/api/reports/generate`, reportPayload, reportParams);
  check(reportRes, {
    'report generation status is 200 or 202': (r) => r.status === 200 || r.status === 202,
    'report response time < 1500ms': (r) => r.timings.duration < 1500,
  });
  
  sleep(2);
  
  // Test 6: Time Series Data
  const timeseriesParams = {
    headers: authHeaders,
    tags: { endpoint: 'analytics_timeseries' },
  };
  
  const timeseriesRes = http.get(
    `${baseUrl}/api/analytics/timeseries?metric=ticket_volume&range=30d&interval=day`,
    timeseriesParams
  );
  
  check(timeseriesRes, {
    'timeseries status is 200': (r) => r.status === 200,
    'timeseries has data points': (r) => {
      try {
        const body = JSON.parse(r.body);
        return Array.isArray(body.data) && body.data.length > 0;
      } catch (e) {
        return false;
      }
    },
    'timeseries response time < 700ms': (r) => r.timings.duration < 700,
  });
  
  sleep(1);
}

export function handleSummary(data) {
  return {
    'load-tests/results/analytics-summary.json': JSON.stringify(data, null, 2),
    stdout: `
    ========================================
    Analytics & Reporting Load Test Summary
    ========================================
    
    Total Requests: ${data.metrics.http_reqs.values.count}
    Request Rate: ${data.metrics.http_reqs.values.rate.toFixed(2)}/s
    
    Success Rate:
    - Analytics Success: ${(data.metrics.analytics_success?.values.rate * 100).toFixed(2)}%
    
    Endpoint Performance (p95):
    - Overview: ${data.metrics['http_req_duration{endpoint:analytics_overview}']?.values['p(95)'].toFixed(2)}ms
    - Tickets Analytics: ${data.metrics['http_req_duration{endpoint:analytics_tickets}']?.values['p(95)'].toFixed(2)}ms
    - SLA Analytics: ${data.metrics['http_req_duration{endpoint:analytics_sla}']?.values['p(95)'].toFixed(2)}ms
    - Agent Analytics: ${data.metrics['http_req_duration{endpoint:analytics_agents}']?.values['p(95)'].toFixed(2)}ms
    - Report Generation: ${data.metrics['http_req_duration{endpoint:reports_generate}']?.values['p(95)'].toFixed(2)}ms
    - Timeseries: ${data.metrics['http_req_duration{endpoint:analytics_timeseries}']?.values['p(95)'].toFixed(2)}ms
    
    Overall Performance:
    - Duration p50: ${data.metrics.http_req_duration?.values['p(50)'].toFixed(2)}ms
    - Duration p95: ${data.metrics.http_req_duration?.values['p(95)'].toFixed(2)}ms
    - Duration p99: ${data.metrics.http_req_duration?.values['p(99)'].toFixed(2)}ms
    
    ========================================
    `,
  };
}
