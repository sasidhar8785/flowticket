const fetch = require('node-fetch');

const BASE_URL = 'http://localhost:3080';

async function testRealAPIs() {
  console.log('=== TESTING REAL API ENDPOINTS ===\n');
  
  try {
    // Test 1: Dashboard/Analytics
    console.log('1. Testing Dashboard API...');
    const dashboardTest = await fetch(`${BASE_URL}/api/dashboard/stats`);
    console.log('Dashboard status:', dashboardTest.status);
    if (dashboardTest.status === 200) {
      const dashboardData = await dashboardTest.text();
      console.log('Dashboard data preview:', dashboardData.substring(0, 100) + '...');
    }
    
    // Test 2: Tickets with full path
    console.log('\n2. Testing Tickets API...');
    const ticketsTest = await fetch(`${BASE_URL}/api/tickets/list`);
    console.log('Tickets status:', ticketsTest.status);
    
    // Test 3: Users with full path
    console.log('\n3. Testing Users API...');
    const usersTest = await fetch(`${BASE_URL}/api/users/list`);
    console.log('Users status:', usersTest.status);
    
    // Test 4: CMDB with proper path
    console.log('\n4. Testing CMDB API...');
    const cmdbTest = await fetch(`${BASE_URL}/api/cmdb/assets`);
    console.log('CMDB status:', cmdbTest.status);
    
    // Test 5: Knowledge Base with kb path
    console.log('\n5. Testing Knowledge Base API...');
    const kbTest = await fetch(`${BASE_URL}/api/kb/articles`);
    console.log('Knowledge Base status:', kbTest.status);
    
    // Test 6: Workflows
    console.log('\n6. Testing Workflows API...');
    const workflowTest = await fetch(`${BASE_URL}/api/workflows/list`);
    console.log('Workflows status:', workflowTest.status);
    
    // Test 7: Notifications
    console.log('\n7. Testing Notifications API...');
    const notifTest = await fetch(`${BASE_URL}/api/notifications/list`);
    console.log('Notifications status:', notifTest.status);
    
    // Test 8: Reports
    console.log('\n8. Testing Reports API...');
    const reportsTest = await fetch(`${BASE_URL}/api/reports/list`);
    console.log('Reports status:', reportsTest.status);
    
    console.log('\n=== DETAILED SERVICE TESTS ===\n');
    
    // Direct service tests
    const services = [
      { name: 'Auth Service', port: 3001, path: '/health' },
      { name: 'Ticket Service', port: 3002, path: '/health' },
      { name: 'Analytics Service', port: 3003, path: '/health' },
      { name: 'User Service', port: 3004, path: '/health' },
      { name: 'Tenant Service', port: 3005, path: '/health' },
      { name: 'Workflow Service', port: 3006, path: '/health' },
      { name: 'Reports Service', port: 3007, path: '/health' },
      { name: 'Knowledge Base Service', port: 3008, path: '/health' },
      { name: 'Notification Service', port: 3009, path: '/health' },
      { name: 'Files Service', port: 3010, path: '/health' },
      { name: 'Configuration Service', port: 3011, path: '/health' },
      { name: 'CMDB Service', port: 3012, path: '/health' }
    ];
    
    for (const service of services) {
      try {
        const response = await fetch(`http://localhost:${service.port}${service.path}`, {
          timeout: 5000
        });
        const status = response.status === 200 ? '✅ HEALTHY' : `❌ STATUS: ${response.status}`;
        console.log(`${service.name}: ${status}`);
      } catch (error) {
        console.log(`${service.name}: ❌ ERROR: ${error.message}`);
      }
    }
    
  } catch (error) {
    console.error('❌ Test Error:', error.message);
  }
}

testRealAPIs();