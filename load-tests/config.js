// Load Testing Configuration
// FlowTicket Performance Baseline Configuration

export const config = {
  // Base URL for all tests
  baseUrl: __ENV.BASE_URL || 'http://localhost:3080',
  
  // Test scenarios
  scenarios: {
    // Smoke test - Verify basic functionality
    smoke: {
      executor: 'constant-vus',
      vus: 1,
      duration: '1m',
    },
    
    // Load test - Normal traffic
    load: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '2m', target: 50 },   // Ramp up to 50 users
        { duration: '5m', target: 50 },   // Stay at 50 users
        { duration: '2m', target: 100 },  // Ramp up to 100 users
        { duration: '5m', target: 100 },  // Stay at 100 users
        { duration: '2m', target: 0 },    // Ramp down to 0
      ],
      gracefulRampDown: '30s',
    },
    
    // Stress test - High traffic
    stress: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '2m', target: 100 },  // Ramp up to 100
        { duration: '5m', target: 100 },  // Stay at 100
        { duration: '2m', target: 200 },  // Ramp to 200
        { duration: '5m', target: 200 },  // Stay at 200
        { duration: '2m', target: 300 },  // Ramp to 300
        { duration: '5m', target: 300 },  // Stay at 300
        { duration: '2m', target: 0 },    // Ramp down
      ],
      gracefulRampDown: '30s',
    },
    
    // Spike test - Sudden traffic surge
    spike: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m', target: 100 },   // Normal load
        { duration: '30s', target: 500 },  // Spike to 500
        { duration: '3m', target: 500 },   // Stay at spike
        { duration: '1m', target: 100 },   // Drop back to normal
        { duration: '1m', target: 0 },     // Ramp down
      ],
      gracefulRampDown: '30s',
    },
    
    // Soak test - Prolonged normal load
    soak: {
      executor: 'constant-vus',
      vus: 100,
      duration: '60m',
    },
  },
  
  // Performance thresholds (SLAs)
  thresholds: {
    // HTTP request duration
    'http_req_duration': [
      'p(50)<200',   // 50th percentile < 200ms
      'p(95)<500',   // 95th percentile < 500ms
      'p(99)<1000',  // 99th percentile < 1000ms
    ],
    
    // HTTP request failure rate
    'http_req_failed': ['rate<0.01'],  // < 1% failures
    
    // Individual endpoint thresholds
    'http_req_duration{endpoint:auth}': ['p(95)<300'],
    'http_req_duration{endpoint:tickets_list}': ['p(95)<400'],
    'http_req_duration{endpoint:tickets_create}': ['p(95)<500'],
    'http_req_duration{endpoint:tickets_update}': ['p(95)<500'],
    'http_req_duration{endpoint:kb_search}': ['p(95)<600'],
    'http_req_duration{endpoint:analytics}': ['p(95)<800'],
    'http_req_duration{endpoint:ai_chat}': ['p(95)<2000'],
  },
  
  // Test data
  testUsers: {
    admin: {
      email: __ENV.LOADTEST_ADMIN_EMAIL || 'admin@example.com',
      password: __ENV.LOADTEST_ADMIN_PASSWORD,
      tenantId: '10000000-0000-0000-0000-000000000001',
    },
    agent: {
      email: __ENV.LOADTEST_AGENT_EMAIL || 'agent@example.com',
      password: __ENV.LOADTEST_AGENT_PASSWORD,
      tenantId: '10000000-0000-0000-0000-000000000001',
    },
    user: {
      email: __ENV.LOADTEST_USER_EMAIL || 'user@example.com',
      password: __ENV.LOADTEST_USER_PASSWORD,
      tenantId: '10000000-0000-0000-0000-000000000001',
    },
  },
  
  // Rate limiting settings
  rateLimiting: {
    requestsPerMinute: 100,
    burstSize: 20,
  },
};

// Helper functions
export function getRandomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

export function getRandomItem(array) {
  return array[getRandomInt(0, array.length - 1)];
}

export function getRandomString(length = 10) {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(getRandomInt(0, chars.length - 1));
  }
  return result;
}

// Test data generators
export const testData = {
  priorities: ['low', 'medium', 'high', 'urgent'],
  categories: ['technical-issue', 'account', 'billing', 'feature-request', 'bug', 'question'],
  statuses: ['open', 'in-progress', 'pending', 'resolved', 'closed'],
  
  generateTicket: () => ({
    title: `Load Test Ticket ${getRandomString(8)}`,
    description: `This is a load test ticket created at ${new Date().toISOString()}\n\nRandom data: ${getRandomString(100)}`,
    priority: getRandomItem(testData.priorities),
    category: getRandomItem(testData.categories),
    tags: ['load-test', `test-${getRandomString(5)}`],
  }),
  
  generateComment: () => ({
    content: `Load test comment at ${new Date().toISOString()}\n\n${getRandomString(50)}`,
  }),
  
  generateKBArticle: () => ({
    title: `KB Article ${getRandomString(8)}`,
    content: `# ${getRandomString(20)}\n\n${getRandomString(200)}\n\n## Section\n\n${getRandomString(150)}`,
    category: getRandomItem(['troubleshooting', 'how-to', 'faq', 'guide']),
    tags: ['load-test', `kb-${getRandomString(5)}`],
    status: 'published',
  }),
  
  generateUser: () => ({
    email: `loadtest-${getRandomString(10)}@example.com`,
    name: `Load Test User ${getRandomString(6)}`,
    password: __ENV.LOADTEST_NEW_USER_PASSWORD || getRandomString(16),
    role: getRandomItem(['agent', 'user']),
  }),
  
  generateCMDBItem: () => ({
    name: `Server-${getRandomString(8)}`,
    type: getRandomItem(['server', 'network-device', 'software', 'database']),
    status: getRandomItem(['active', 'inactive', 'maintenance']),
    attributes: {
      hostname: `host-${getRandomString(8)}.example.com`,
      ip_address: `192.168.${getRandomInt(1, 254)}.${getRandomInt(1, 254)}`,
      os: getRandomItem(['Ubuntu 22.04', 'Windows Server 2022', 'RHEL 8', 'CentOS 7']),
      cpu: `${getRandomInt(2, 32)} cores`,
      memory: `${getRandomInt(4, 256)}GB`,
    },
  }),
};

export default config;
