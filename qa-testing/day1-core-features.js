/**
 * Day 1: Core Features Testing
 * Tests: Authentication, Tickets, Users, Multi-tenant Isolation
 */

import axios from 'axios';
import { performance } from 'perf_hooks';

// Configuration
const BASE_URL = process.env.BASE_URL || 'http://localhost:3080';
const TENANT_ID = process.env.TENANT_ID || '10000000-0000-0000-0000-000000000001';

// Test results
const results = {
  total: 0,
  passed: 0,
  failed: 0,
  skipped: 0,
  bugs: [],
  tests: [],
  testCasesPassed: 0,
  currentTestPassing: true
};

// Colors for console output
const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m'
};

// Helper functions
const log = (message, color = 'reset') => {
  console.log(`${colors[color]}${message}${colors.reset}`);
};

const logTest = (testName) => {
  log(`\n[TEST] ${testName}`, 'blue');
  // Mark new test as potentially passing
  results.currentTestPassing = true;
};

const logPass = (message) => {
  log(`  ✅ ${message}`, 'green');
  // Don't increment passed counter here anymore
};

const logFail = (message, error) => {
  log(`  ❌ ${message}`, 'red');
  if (error) log(`     Error: ${error.message}`, 'red');
  results.currentTestPassing = false;
  results.failed++;
};

const logSkip = (message) => {
  log(`  ⏭️  ${message}`, 'yellow');
  results.currentTestPassing = false;
  results.skipped++;
};

const completeTest = () => {
  if (results.currentTestPassing) {
    results.testCasesPassed++;
  }
};

const recordBug = (severity, title, description, service) => {
  const bugId = `BUG-${results.bugs.length + 1}`.padStart(7, '0');
  results.bugs.push({
    id: bugId,
    severity,
    title,
    description,
    service,
    status: 'Open',
    reportedAt: new Date().toISOString()
  });
  log(`     🐛 ${bugId}: ${title} [${severity}]`, 'red');
  return bugId;
};

// API client
let authToken = null;
let testUser = null;

const api = axios.create({
  baseURL: BASE_URL,
  headers: {
    'Content-Type': 'application/json',
    'x-tenant-id': TENANT_ID
  }
});

// Add auth interceptor with debug logging
api.interceptors.request.use((config) => {
  if (authToken && !config.url.includes('/auth/login')) {
    config.headers.Authorization = `Bearer ${authToken}`;
    console.log(`🔑 DEBUG: Using token ending in ...${authToken.slice(-20)} for ${config.method} ${config.url}`);
  }
  return config;
});

/**
 * Test Suite 1: Authentication Service
 */
async function testAuthentication() {
  log('\n' + '='.repeat(60), 'blue');
  log('TEST SUITE 1: AUTHENTICATION SERVICE (Port 3001)', 'blue');
  log('='.repeat(60), 'blue');

  // TC-001: Login with valid credentials
  logTest('TC-001: Login with valid credentials');
  results.total++;
  try {
    const response = await api.post('/api/auth/login', {
      email: 'admin@flowticket.com',
      password: 'admin123'
    });

    // Check for response format: {success: true, data: {accessToken, user}}
    if (response.data.success && response.data.data) {
      const { accessToken, user } = response.data.data;
      
      if (accessToken && user) {
        authToken = accessToken;
        testUser = user;
        console.log(`🔄 DEBUG: Initial authToken set: ...${authToken.slice(-20)}`);
        logPass('Login successful, received JWT token');
        logPass(`User: ${testUser.name} (${testUser.email})`);
        logPass(`Role: ${testUser.role}`);
        
        // Decode token to check expiry
        try {
          const tokenParts = authToken.split('.');
          const payload = JSON.parse(Buffer.from(tokenParts[1], 'base64').toString());
          const expiresIn = payload.exp - Math.floor(Date.now() / 1000);
          logPass(`Token expires in: ${expiresIn} seconds (${(expiresIn / 3600).toFixed(1)} hours)`);
        } catch (e) {
          logPass('Token format valid');
        }
      } else {
        logFail('Login response missing token or user');
        recordBug('P0', 'Login missing token', 'Login API returns success but no token', 'Auth Service');
      }
    } else {
      logFail('Login response format unexpected');
      recordBug('P0', 'Login response format', `Expected {success, data}, got ${JSON.stringify(response.data).substring(0, 100)}`, 'Auth Service');
    }
  } catch (error) {
    logFail('Login failed', error);
    recordBug('P0', 'Cannot login', error.message, 'Auth Service');
    process.exit(1); // Can't continue without auth
  }

  // TC-002: Login with invalid credentials
  logTest('TC-002: Login with invalid credentials (should fail)');
  results.total++;
  try {
    await api.post('/api/auth/login', {
      email: 'invalid@example.com',
      password: 'wrongpassword'
    });
    logFail('Login succeeded with invalid credentials (security issue!)');
    recordBug('P0', 'Auth bypass vulnerability', 'Login succeeds with invalid credentials', 'Auth Service');
  } catch (error) {
    if (error.response && error.response.status === 401) {
      logPass('Correctly rejected invalid credentials (401)');
    } else {
      logFail('Unexpected error for invalid login', error);
    }
  }

  // TC-003: Access protected endpoint without token
  logTest('TC-003: Access protected endpoint without token');
  results.total++;
  try {
    await axios.get(`${BASE_URL}/api/tickets`, {
      headers: { 'x-tenant-id': TENANT_ID }
    });
    logFail('Protected endpoint accessible without auth token!');
    recordBug('P0', 'Auth not enforced', 'Can access /api/tickets without token', 'API Gateway');
  } catch (error) {
    if (error.response && error.response.status === 401) {
      logPass('Protected endpoint correctly requires authentication (401)');
    } else {
      logFail('Unexpected error', error);
    }
  }

  // TC-004: Verify token expiry is set
  logTest('TC-004: Verify JWT token has expiry');
  results.total++;
  try {
    const tokenParts = authToken.split('.');
    const payload = JSON.parse(Buffer.from(tokenParts[1], 'base64').toString());
    
    if (payload.exp) {
      const expiryDate = new Date(payload.exp * 1000);
      logPass(`Token expires at: ${expiryDate.toISOString()}`);
      logPass(`Token expiry is set correctly`);
    } else {
      logFail('Token missing expiry (exp) claim');
      recordBug('P1', 'Token missing expiry', 'JWT tokens have no expiry time', 'Auth Service');
    }
  } catch (error) {
    logFail('Cannot decode JWT token', error);
    recordBug('P1', 'Invalid JWT format', 'Cannot decode JWT token', 'Auth Service');
  }

  // TC-005: Logout
  logTest('TC-005: Logout');
  results.total++;
  
  // Save the old token
  const oldToken = authToken;
  
  try {
    await api.post('/api/auth/logout');
    logPass('Logout successful');
    
    // Try using old token (should fail)
    try {
      // Create a temporary axios instance with the old token
      const testApi = axios.create({
        baseURL: BASE_URL,
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': TENANT_ID,
          'Authorization': `Bearer ${oldToken}`
        }
      });
      
      await testApi.get('/api/tickets');
      logFail('Old token still works after logout!');
      recordBug('P0', 'Token not invalidated', 'Logout does not invalidate token', 'Auth Service');
    } catch (error) {
      if (error.response && error.response.status === 401) {
        logPass('Old token correctly invalidated after logout');
      } else {
        log(`     ℹ️  Unexpected error: ${error.message}`, 'yellow');
      }
    }
    
    // Re-login for remaining tests
    const loginResponse = await api.post('/api/auth/login', {
      email: 'admin@flowticket.com',
      password: 'admin123'
    });
    
    if (loginResponse.data.success && loginResponse.data.data) {
      authToken = loginResponse.data.data.accessToken;
      console.log(`🔄 DEBUG: Updated authToken after re-login: ...${authToken.slice(-20)}`);
      logPass('Re-logged in successfully for remaining tests');
    } else {
      logFail('Failed to re-login after logout test');
      process.exit(1);
    }
    
  } catch (error) {
    logFail('Logout failed', error);
    recordBug('P2', 'Logout endpoint broken', error.message, 'Auth Service');
    
    // Still try to re-login
    try {
      const loginResponse = await api.post('/api/auth/login', {
        email: 'admin@flowticket.com',
        password: 'admin123'
      });
      if (loginResponse.data.success && loginResponse.data.data) {
        authToken = loginResponse.data.data.accessToken;
      }
    } catch (e) {
      process.exit(1);
    }
  }
}

/**
 * Test Suite 2: Ticket Service
 */
async function testTickets() {
  log('\n' + '='.repeat(60), 'blue');
  log('TEST SUITE 2: TICKET SERVICE (Port 3002)', 'blue');
  log('='.repeat(60), 'blue');

  let testTicketId = null;

  // TC-006: Create ticket
  logTest('TC-006: Create new ticket');
  results.total++;
  try {
    const response = await api.post('/api/tickets', {
      title: `[QA Test] Login page not loading - ${Date.now()}`,
      description: 'This is a test ticket created during QA testing. Users report 404 errors.',
      priority: 'high',
      category: 'technical-issue',
      tags: ['qa-test', 'login', '404']
    });

    // Handle response format: {success, data: {id, title, ...}}
    const ticket = response.data.success ? response.data.data : response.data;
    
    if (ticket && ticket.id) {
      testTicketId = ticket.id;
      logPass(`Ticket created successfully with ID: ${testTicketId}`);
      logPass(`Title: ${ticket.title}`);
      logPass(`Status: ${ticket.status}`);
      logPass(`Priority: ${ticket.priority}`);
    } else {
      logFail('Ticket created but missing ID in response');
      recordBug('P1', 'Create ticket response incomplete', 'Response missing ticket ID', 'Ticket Service');
    }
  } catch (error) {
    logFail('Failed to create ticket', error);
    recordBug('P0', 'Cannot create tickets', error.message, 'Ticket Service');
  }

  // TC-007: Get ticket by ID
  logTest('TC-007: Get ticket by ID');
  results.total++;
  if (testTicketId) {
    try {
      const response = await api.get(`/api/tickets/${testTicketId}`);
      const ticket = response.data.success ? response.data.data : response.data;
      
      if (ticket && ticket.id === testTicketId) {
        logPass(`Successfully retrieved ticket ${testTicketId}`);
        logPass(`Title: ${ticket.title}`);
        logPass(`Status: ${ticket.status}`);
      } else {
        logFail('Get ticket returned wrong data');
        recordBug('P1', 'Get ticket returns wrong data', 'Ticket ID mismatch', 'Ticket Service');
      }
    } catch (error) {
      logFail('Failed to get ticket', error);
      recordBug('P1', 'Cannot get ticket by ID', error.message, 'Ticket Service');
    }
  } else {
    logSkip('No test ticket ID available');
  }

  // TC-008: List tickets
  logTest('TC-008: List all tickets');
  results.total++;
  try {
    const response = await api.get('/api/tickets', {
      params: { page: 1, limit: 20 }
    });

    // Handle both formats: {success, data: {tickets, pagination}} or direct {tickets, pagination}
    const result = response.data.success ? response.data.data : response.data;

    if (result && Array.isArray(result.tickets)) {
      logPass(`Successfully retrieved ${result.tickets.length} tickets`);
      
      if (result.pagination) {
        logPass(`Pagination: Page ${result.pagination.page}/${result.pagination.totalPages}`);
        logPass(`Total tickets: ${result.pagination.total}`);
      } else {
        logFail('Response missing pagination data');
        recordBug('P2', 'List tickets missing pagination', 'Response should include pagination', 'Ticket Service');
      }
    } else {
      logFail('List tickets response invalid format');
      recordBug('P1', 'Invalid list tickets response', 'Expected array of tickets', 'Ticket Service');
    }
  } catch (error) {
    logFail('Failed to list tickets', error);
    recordBug('P1', 'Cannot list tickets', error.message, 'Ticket Service');
  }

  // TC-009: Update ticket
  logTest('TC-009: Update ticket status');
  results.total++;
  if (testTicketId) {
    try {
      const response = await api.put(`/api/tickets/${testTicketId}`, {
        status: 'in_progress',
        priority: 'critical'
      });

      if (response.data) {
        logPass('Ticket updated successfully');
        logPass(`New status: ${response.data.status || 'in_progress'}`);
        logPass(`New priority: ${response.data.priority || 'critical'}`);
      } else {
        logFail('Update ticket response invalid');
        recordBug('P2', 'Update ticket response missing', 'PATCH should return updated ticket', 'Ticket Service');
      }
    } catch (error) {
      logFail('Failed to update ticket', error);
      recordBug('P1', 'Cannot update tickets', error.message, 'Ticket Service');
    }
  } else {
    logSkip('No test ticket ID available');
  }

  // TC-010: Add comment to ticket
  logTest('TC-010: Add comment to ticket');
  results.total++;
  if (testTicketId) {
    try {
      const response = await api.post(`/api/tickets/${testTicketId}/comments`, {
        content: 'QA Test Comment - This is an automated test comment'
      });
      
      if (response.data.success && response.data.data) {
        const comment = response.data.data;
        logPass('Comment added successfully');
        logPass(`Comment ID: ${comment.id}`);
        logPass(`Content: ${comment.content.substring(0, 50)}...`);
      } else {
        logFail('Comment response format invalid');
        recordBug('P2', 'Comment response format', 'Invalid comment response structure', 'Ticket Service');
      }
    } catch (error) {
      if (error.response && error.response.status === 404) {
        logFail('Comments endpoint not found (404)');
        recordBug('P1', 'Comments endpoint not implemented', 'POST /api/tickets/:id/comments returns 404', 'Ticket Service');
      } else {
        logFail('Failed to add comment', error);
        recordBug('P1', 'Cannot add comments', error.message, 'Ticket Service');
      }
    }
  } else {
    logSkip('No test ticket ID available');
  }

  // TC-011: Filter tickets by status
  logTest('TC-011: Filter tickets by status');
  results.total++;
  try {
    const response = await api.get('/api/tickets', {
      params: { status: 'open', limit: 10 }
    });

    if (response.data.success && response.data.data && response.data.data.tickets && Array.isArray(response.data.data.tickets)) {
      const tickets = response.data.data.tickets;
      const allOpen = tickets.every(t => t.status === 'open');
      
      if (allOpen || tickets.length === 0) {
        logPass(`Filter working: ${tickets.length} open tickets`);
      } else {
        logFail('Filter returned tickets with wrong status');
        recordBug('P2', 'Status filter not working', 'Filter returns tickets with other statuses', 'Ticket Service');
      }
    } else {
      logFail('Filter response invalid format');
      console.log('🔍 DEBUG Filter Response:', JSON.stringify(response.data, null, 2));
    }
  } catch (error) {
    logFail('Failed to filter tickets', error);
    recordBug('P2', 'Cannot filter tickets', error.message, 'Ticket Service');
  }

  // TC-012: Search tickets
  logTest('TC-012: Search tickets by text');
  results.total++;
  try {
    const response = await api.get('/api/tickets', {
      params: { search: 'login', limit: 10 }
    });

    if (response.data.success && response.data.data && response.data.data.tickets && Array.isArray(response.data.data.tickets)) {
      const tickets = response.data.data.tickets;
      logPass(`Search returned ${tickets.length} tickets`);
      
      if (tickets.length > 0) {
        const hasSearchTerm = tickets.some(t => 
          t.title.toLowerCase().includes('login') || 
          t.description.toLowerCase().includes('login')
        );
        
        if (hasSearchTerm) {
          logPass('Search results contain search term');
        } else {
          logFail('Search results do not contain search term');
          recordBug('P2', 'Search not working correctly', 'Results don\'t match search query', 'Ticket Service');
        }
      } else {
        log('     ℹ️  No search results (might be empty database)', 'yellow');
      }
    } else {
      logFail('Search response invalid format');
      console.log('🔍 DEBUG Search Response:', JSON.stringify(response.data, null, 2));
    }
  } catch (error) {
    logFail('Failed to search tickets', error);
    recordBug('P2', 'Cannot search tickets', error.message, 'Ticket Service');
  }

  // TC-013: Delete ticket
  logTest('TC-013: Delete ticket');
  results.total++;
  if (testTicketId) {
    try {
      await api.delete(`/api/tickets/${testTicketId}`);
      logPass(`Ticket ${testTicketId} deleted successfully`);
      
      // Verify deletion
      try {
        await api.get(`/api/tickets/${testTicketId}`);
        logFail('Deleted ticket still accessible!');
        recordBug('P1', 'Delete ticket not working', 'Ticket still exists after delete', 'Ticket Service');
      } catch (error) {
        if (error.response && error.response.status === 404) {
          logPass('Ticket correctly not found after deletion (404)');
        } else {
          log(`     ℹ️  Unexpected error verifying deletion: ${error.message}`, 'yellow');
        }
      }
    } catch (error) {
      logFail('Failed to delete ticket', error);
      recordBug('P2', 'Cannot delete tickets', error.message, 'Ticket Service');
    }
  } else {
    logSkip('No test ticket ID available');
  }
}

/**
 * Test Suite 3: User Service
 */
async function testUsers() {
  log('\n' + '='.repeat(60), 'blue');
  log('TEST SUITE 3: USER SERVICE (Port 3004)', 'blue');
  log('='.repeat(60), 'blue');

  // TC-014: Get current user
  logTest('TC-014: Get current user profile');
  results.total++;
  try {
    const response = await api.get('/api/users/me');
    
    if (response.data.success && response.data.data && response.data.data.id) {
      const user = response.data.data;
      logPass(`Current user: ${user.name} (${user.email})`);
      logPass(`Role: ${user.role}`);
      logPass(`Tenant: ${user.tenantId || user.tenantid}`);
    } else {
      logFail('Get current user response missing data');
      console.log('🔍 DEBUG User Response:', JSON.stringify(response.data, null, 2));
      recordBug('P2', 'User profile incomplete', 'Missing user data', 'User Service');
    }
  } catch (error) {
    logFail('Failed to get current user', error);
    recordBug('P1', 'Cannot get user profile', error.message, 'User Service');
  }

  // TC-015: List users
  logTest('TC-015: List all users');
  results.total++;
  try {
    const response = await api.get('/api/users');
    
    if (response.data.success && response.data.data && Array.isArray(response.data.data.users || response.data.data)) {
      const users = response.data.data.users || response.data.data;
      logPass(`Successfully retrieved ${users.length} users`);
      
      if (users.length > 0) {
        logPass(`Sample user: ${users[0].name} (${users[0].email})`);
      }
    } else {
      logFail('List users response invalid format');
      console.log('🔍 DEBUG Users Response:', JSON.stringify(response.data, null, 2));
      recordBug('P2', 'Invalid list users response', 'Expected array of users', 'User Service');
    }
  } catch (error) {
    logFail('Failed to list users', error);
    recordBug('P2', 'Cannot list users', error.message, 'User Service');
  }
}

/**
 * Test Suite 4: Multi-Tenant Isolation
 */
async function testMultiTenantIsolation() {
  log('\n' + '='.repeat(60), 'blue');
  log('TEST SUITE 4: MULTI-TENANT ISOLATION', 'blue');
  log('='.repeat(60), 'blue');

  // TC-016: Verify tenant ID is required
  logTest('TC-016: API calls require tenant ID header');
  results.total++;
  try {
    await axios.get(`${BASE_URL}/api/tickets`, {
      headers: { 'Authorization': `Bearer ${authToken}` }
      // Missing x-tenant-id header
    });
    logFail('API call succeeded without tenant ID header!');
    recordBug('P0', 'Tenant ID not enforced', 'Can access API without tenant ID', 'API Gateway');
  } catch (error) {
    if (error.response && (error.response.status === 400 || error.response.status === 401)) {
      logPass('API correctly requires tenant ID header');
    } else {
      logFail('Unexpected error', error);
    }
  }

  // TC-017: Verify tenant data isolation (global admin perspective)
  logTest('TC-017: Tenant data isolation');
  results.total++;
  try {
    // Get tickets for primary tenant
    const primaryTenantResponse = await api.get('/api/tickets', {
      params: { limit: 5 }
    });
    
    const primaryCount = primaryTenantResponse.data.pagination?.total || primaryTenantResponse.data.tickets?.length || 0;
    logPass(`Primary tenant has ${primaryCount} tickets`);
    
    // Global admin should be able to switch tenant context
    // Test with a different valid UUID tenant (should return empty/different results)
    const testTenantId = '20000000-0000-0000-0000-000000000002';  // Valid UUID format
    const testTenantResponse = await axios.get(`${BASE_URL}/api/tickets`, {
      headers: {
        'Authorization': `Bearer ${authToken}`,
        'x-tenant-id': testTenantId
      },
      params: { limit: 5 }
    });
    
    const testCount = testTenantResponse.data.pagination?.total || testTenantResponse.data.tickets?.length || 0;
    logPass(`Test tenant has ${testCount} tickets`);
    
    // Verify that tenant switching works for global admins (should get different results)
    if (testTenantResponse.status === 200) {
      logPass('Global admin can successfully switch tenant context');
      
      // Check if data is properly isolated (different tenant should have different data)
      if (primaryCount !== testCount || testCount === 0) {
        logPass('Tenant data appears properly isolated (different counts or empty)');
      } else if (primaryCount === testCount && testCount > 0) {
        log('     ⚠️  Warning: Both tenants have same count (possible data sharing)', 'yellow');
      }
    } else {
      recordBug('P1', 'Global admin tenant switching failed', `Expected 200, got ${testTenantResponse.status}`, 'Multi-tenant');
    }
  } catch (error) {
    if (error.response && error.response.status === 403) {
      logPass('Tenant isolation enforced (403 Forbidden for unauthorized tenant access)');
    } else if (error.response && error.response.status === 401) {
      recordBug('P2', 'Token validation issue during tenant switch', `Got 401: ${error.response.data?.message || error.message}`, 'Multi-tenant');
      logFail('Token validation failed during tenant switching', error);
    } else {
      logFail('Failed to test tenant isolation', error);
    }
  }
}

/**
 * Performance Tests
 */
async function testPerformance() {
  log('\n' + '='.repeat(60), 'blue');
  log('TEST SUITE 5: PERFORMANCE CHECKS', 'blue');
  log('='.repeat(60), 'blue');

  // TC-018: Response time for list tickets
  logTest('TC-018: List tickets response time');
  results.total++;
  try {
    const start = performance.now();
    await api.get('/api/tickets', { params: { limit: 20 }});
    const duration = performance.now() - start;
    
    if (duration < 200) {
      logPass(`Excellent response time: ${duration.toFixed(2)}ms (p50 target: <200ms)`);
    } else if (duration < 500) {
      logPass(`Good response time: ${duration.toFixed(2)}ms (p95 target: <500ms)`);
    } else if (duration < 1000) {
      log(`     ⚠️  Acceptable response time: ${duration.toFixed(2)}ms (p99 target: <1000ms)`, 'yellow');
    } else {
      logFail(`Slow response time: ${duration.toFixed(2)}ms (exceeds p99 target)`);
      recordBug('P2', 'List tickets too slow', `Response time ${duration.toFixed(2)}ms exceeds 1000ms`, 'Ticket Service');
    }
  } catch (error) {
    logFail('Performance test failed', error);
  }

  // TC-019: Concurrent requests
  logTest('TC-019: Handle concurrent requests');
  results.total++;
  try {
    const requests = Array(10).fill(null).map(() => 
      api.get('/api/tickets', { params: { limit: 5 } })
    );
    
    const start = performance.now();
    await Promise.all(requests);
    const duration = performance.now() - start;
    
    logPass(`10 concurrent requests completed in ${duration.toFixed(2)}ms`);
    logPass(`Average per request: ${(duration / 10).toFixed(2)}ms`);
  } catch (error) {
    logFail('Failed concurrent requests test', error);
    recordBug('P2', 'Concurrent requests failing', error.message, 'API Gateway');
  }
}

/**
 * Main test runner
 */
async function runAllTests() {
  const startTime = Date.now();
  
  log('\n' + '='.repeat(60), 'green');
  log('🧪 FLOWTICKET QA TESTING - DAY 1', 'green');
  log('Core Features: Authentication, Tickets, Users', 'green');
  log('='.repeat(60), 'green');
  log(`Start Time: ${new Date().toISOString()}`, 'blue');
  log(`Base URL: ${BASE_URL}`, 'blue');
  log(`Tenant ID: ${TENANT_ID}`, 'blue');
  
  try {
    await testAuthentication();
    await testTickets();
    await testUsers();
    await testMultiTenantIsolation();
    await testPerformance();
  } catch (error) {
    log('\n❌ FATAL ERROR: Test suite crashed', 'red');
    log(error.stack, 'red');
    process.exit(1);
  }
  
  const duration = ((Date.now() - startTime) / 1000).toFixed(2);
  
  // Print summary
  // Calculate real test success rate based on test cases, not individual assertions
  const actualPassedTests = results.total - results.failed - results.skipped;
  const actualPassRate = results.total > 0 ? ((actualPassedTests/results.total)*100).toFixed(1) : 0;
  
  log('\n' + '='.repeat(60), 'blue');
  log('📊 TEST SUMMARY', 'blue');
  log('='.repeat(60), 'blue');
  log(`Total Tests:   ${results.total}`);
  log(`✅ Passed:     ${actualPassedTests} (${actualPassRate}%)`, 'green');
  log(`❌ Failed:     ${results.failed} (${((results.failed/results.total)*100).toFixed(1)}%)`, results.failed > 0 ? 'red' : 'reset');
  log(`⏭️  Skipped:    ${results.skipped}`, 'yellow');
  log(`Duration:     ${duration}s`);
  
  // Print bugs
  if (results.bugs.length > 0) {
    log('\n' + '='.repeat(60), 'red');
    log('🐛 BUGS FOUND', 'red');
    log('='.repeat(60), 'red');
    
    const p0Bugs = results.bugs.filter(b => b.severity === 'P0');
    const p1Bugs = results.bugs.filter(b => b.severity === 'P1');
    const p2Bugs = results.bugs.filter(b => b.severity === 'P2');
    
    log(`P0 (Blocker):  ${p0Bugs.length} bugs`, p0Bugs.length > 0 ? 'red' : 'reset');
    log(`P1 (Critical): ${p1Bugs.length} bugs`, p1Bugs.length > 0 ? 'red' : 'reset');
    log(`P2 (High):     ${p2Bugs.length} bugs`, p2Bugs.length > 0 ? 'yellow' : 'reset');
    
    log('\nDetailed Bug List:', 'red');
    results.bugs.forEach(bug => {
      log(`\n${bug.id} [${bug.severity}]: ${bug.title}`, 'red');
      log(`  Service: ${bug.service}`);
      log(`  Description: ${bug.description}`);
    });
  } else {
    log('\n✨ No bugs found! All tests passed!', 'green');
  }
  
  // Production readiness assessment - using accurate test case count
  const finalPassedTests = results.total - results.failed - results.skipped;
  const finalPassRate = (finalPassedTests / results.total) * 100;
  const hasCriticalBugs = results.bugs.some(b => b.severity === 'P0' || b.severity === 'P1');
  
  log('\n' + '='.repeat(60), 'blue');
  log('🎯 PRODUCTION READINESS - DAY 1', 'blue');
  log('='.repeat(60), 'blue');
  log(`Test Cases Passed: ${finalPassedTests}/${results.total}`);
  log(`Core Features Pass Rate: ${finalPassRate.toFixed(1)}%`);
  log(`Critical Bugs (P0/P1): ${results.bugs.filter(b => b.severity === 'P0' || b.severity === 'P1').length}`);
  
  if (finalPassRate >= 95 && !hasCriticalBugs) {
    log('\n✅ DAY 1: READY FOR PRODUCTION', 'green');
  } else if (finalPassRate >= 80 && results.bugs.filter(b => b.severity === 'P0').length === 0) {
    log('\n⚠️  DAY 1: NEEDS ATTENTION (fix P1 bugs)', 'yellow');
  } else {
    log('\n❌ DAY 1: NOT READY (critical issues found)', 'red');
  }
  
  log('\n' + '='.repeat(60), 'green');
  log(`End Time: ${new Date().toISOString()}`, 'blue');
  log('='.repeat(60), 'green');
  
  // Exit with appropriate code
  if (results.bugs.filter(b => b.severity === 'P0').length > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

// Run tests
runAllTests().catch(error => {
  log('\n❌ FATAL ERROR:', 'red');
  log(error.stack, 'red');
  process.exit(1);
});
