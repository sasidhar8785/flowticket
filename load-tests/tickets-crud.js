import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend, Counter } from 'k6/metrics';
import { config, testData } from './config.js';

// Custom metrics
const ticketCreateRate = new Rate('ticket_create_success');
const ticketUpdateRate = new Rate('ticket_update_success');
const ticketDeleteRate = new Rate('ticket_delete_success');
const ticketsCreated = new Counter('tickets_created_total');
const ticketsUpdated = new Counter('tickets_updated_total');

export const options = {
  scenarios: {
    ticket_operations: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '2m', target: 50 },
        { duration: '5m', target: 50 },
        { duration: '2m', target: 100 },
        { duration: '5m', target: 100 },
        { duration: '2m', target: 0 },
      ],
    },
  },
  thresholds: {
    'ticket_create_success': ['rate>0.98'],
    'ticket_update_success': ['rate>0.98'],
    'http_req_duration{endpoint:tickets_list}': ['p(95)<400'],
    'http_req_duration{endpoint:tickets_create}': ['p(95)<500'],
    'http_req_duration{endpoint:tickets_get}': ['p(95)<300'],
    'http_req_duration{endpoint:tickets_update}': ['p(95)<500'],
    'http_req_duration{endpoint:tickets_delete}': ['p(95)<300'],
  },
};

let accessToken = null;

export function setup() {
  // Login to get access token
  const loginRes = http.post(
    `${config.baseUrl}/api/auth/login`,
    JSON.stringify({
      email: config.testUsers.agent.email,
      password: config.testUsers.agent.password,
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': config.testUsers.agent.tenantId,
      },
    }
  );
  
  if (loginRes.status === 200) {
    const tokens = JSON.parse(loginRes.body);
    return { token: tokens.token, tenantId: config.testUsers.agent.tenantId };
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
    'Content-Type': 'application/json',
  };
  
  // Test 1: List tickets (paginated)
  const listParams = {
    headers: authHeaders,
    tags: { endpoint: 'tickets_list' },
  };
  
  const listRes = http.get(`${baseUrl}/api/tickets?page=1&limit=20`, listParams);
  check(listRes, {
    'list tickets status is 200': (r) => r.status === 200,
    'list tickets returns array': (r) => {
      try {
        const body = JSON.parse(r.body);
        return Array.isArray(body.tickets);
      } catch (e) {
        return false;
      }
    },
    'list tickets response time < 400ms': (r) => r.timings.duration < 400,
  });
  
  sleep(1);
  
  // Test 2: Create ticket
  const newTicket = testData.generateTicket();
  const createParams = {
    headers: authHeaders,
    tags: { endpoint: 'tickets_create' },
  };
  
  const createRes = http.post(
    `${baseUrl}/api/tickets`,
    JSON.stringify(newTicket),
    createParams
  );
  
  const createSuccess = check(createRes, {
    'create ticket status is 201': (r) => r.status === 201,
    'create ticket returns id': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.id && body.id > 0;
      } catch (e) {
        return false;
      }
    },
    'create ticket response time < 500ms': (r) => r.timings.duration < 500,
  });
  
  ticketCreateRate.add(createSuccess);
  if (createSuccess) {
    ticketsCreated.add(1);
  }
  
  if (!createSuccess || createRes.status !== 201) {
    console.error(`Create ticket failed: ${createRes.status} - ${createRes.body}`);
    sleep(2);
    return;
  }
  
  const createdTicket = JSON.parse(createRes.body);
  const ticketId = createdTicket.id;
  
  sleep(2);
  
  // Test 3: Get single ticket
  const getParams = {
    headers: authHeaders,
    tags: { endpoint: 'tickets_get' },
  };
  
  const getRes = http.get(`${baseUrl}/api/tickets/${ticketId}`, getParams);
  check(getRes, {
    'get ticket status is 200': (r) => r.status === 200,
    'get ticket returns correct id': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.id === ticketId;
      } catch (e) {
        return false;
      }
    },
    'get ticket response time < 300ms': (r) => r.timings.duration < 300,
  });
  
  sleep(1);
  
  // Test 4: Update ticket
  const updateData = {
    title: `Updated: ${newTicket.title}`,
    priority: 'high',
    status: 'in-progress',
  };
  
  const updateParams = {
    headers: authHeaders,
    tags: { endpoint: 'tickets_update' },
  };
  
  const updateRes = http.patch(
    `${baseUrl}/api/tickets/${ticketId}`,
    JSON.stringify(updateData),
    updateParams
  );
  
  const updateSuccess = check(updateRes, {
    'update ticket status is 200': (r) => r.status === 200,
    'update ticket reflects changes': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.priority === 'high' && body.status === 'in-progress';
      } catch (e) {
        return false;
      }
    },
    'update ticket response time < 500ms': (r) => r.timings.duration < 500,
  });
  
  ticketUpdateRate.add(updateSuccess);
  if (updateSuccess) {
    ticketsUpdated.add(1);
  }
  
  sleep(1);
  
  // Test 5: Add comment to ticket
  const comment = testData.generateComment();
  const commentParams = {
    headers: authHeaders,
    tags: { endpoint: 'tickets_comment' },
  };
  
  const commentRes = http.post(
    `${baseUrl}/api/tickets/${ticketId}/comments`,
    JSON.stringify(comment),
    commentParams
  );
  
  check(commentRes, {
    'add comment status is 201': (r) => r.status === 201,
    'comment response time < 400ms': (r) => r.timings.duration < 400,
  });
  
  sleep(2);
  
  // Test 6: Search tickets
  const searchParams = {
    headers: authHeaders,
    tags: { endpoint: 'tickets_search' },
  };
  
  const searchRes = http.get(
    `${baseUrl}/api/tickets?search=${encodeURIComponent('Load Test')}&status=open`,
    searchParams
  );
  
  check(searchRes, {
    'search tickets status is 200': (r) => r.status === 200,
    'search returns results': (r) => {
      try {
        const body = JSON.parse(r.body);
        return Array.isArray(body.tickets);
      } catch (e) {
        return false;
      }
    },
    'search response time < 500ms': (r) => r.timings.duration < 500,
  });
  
  sleep(1);
  
  // Test 7: Delete ticket (cleanup)
  const deleteParams = {
    headers: authHeaders,
    tags: { endpoint: 'tickets_delete' },
  };
  
  const deleteRes = http.del(`${baseUrl}/api/tickets/${ticketId}`, null, deleteParams);
  const deleteSuccess = check(deleteRes, {
    'delete ticket status is 200 or 204': (r) => r.status === 200 || r.status === 204,
    'delete response time < 300ms': (r) => r.timings.duration < 300,
  });
  
  ticketDeleteRate.add(deleteSuccess);
  
  sleep(2);
}

export function handleSummary(data) {
  return {
    'load-tests/results/tickets-crud-summary.json': JSON.stringify(data, null, 2),
    stdout: `
    ========================================
    Tickets CRUD Load Test Summary
    ========================================
    
    Total Requests: ${data.metrics.http_reqs.values.count}
    Request Rate: ${data.metrics.http_reqs.values.rate.toFixed(2)}/s
    
    Operations:
    - Tickets Created: ${data.metrics.tickets_created_total?.values.count || 0}
    - Tickets Updated: ${data.metrics.tickets_updated_total?.values.count || 0}
    
    Success Rates:
    - Create Success: ${(data.metrics.ticket_create_success?.values.rate * 100).toFixed(2)}%
    - Update Success: ${(data.metrics.ticket_update_success?.values.rate * 100).toFixed(2)}%
    - Delete Success: ${(data.metrics.ticket_delete_success?.values.rate * 100).toFixed(2)}%
    
    Endpoint Performance (p95):
    - List Tickets: ${data.metrics['http_req_duration{endpoint:tickets_list}']?.values['p(95)'].toFixed(2)}ms
    - Create Ticket: ${data.metrics['http_req_duration{endpoint:tickets_create}']?.values['p(95)'].toFixed(2)}ms
    - Get Ticket: ${data.metrics['http_req_duration{endpoint:tickets_get}']?.values['p(95)'].toFixed(2)}ms
    - Update Ticket: ${data.metrics['http_req_duration{endpoint:tickets_update}']?.values['p(95)'].toFixed(2)}ms
    - Delete Ticket: ${data.metrics['http_req_duration{endpoint:tickets_delete}']?.values['p(95)'].toFixed(2)}ms
    - Search Tickets: ${data.metrics['http_req_duration{endpoint:tickets_search}']?.values['p(95)'].toFixed(2)}ms
    
    Overall HTTP Performance:
    - Duration p50: ${data.metrics.http_req_duration?.values['p(50)'].toFixed(2)}ms
    - Duration p95: ${data.metrics.http_req_duration?.values['p(95)'].toFixed(2)}ms
    - Duration p99: ${data.metrics.http_req_duration?.values['p(99)'].toFixed(2)}ms
    - Failed Rate: ${(data.metrics.http_req_failed?.values.rate * 100).toFixed(2)}%
    
    ========================================
    `,
  };
}
