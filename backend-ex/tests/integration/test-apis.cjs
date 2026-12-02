const fetch = require('node-fetch');

const BASE_URL = 'http://localhost:3080';
const API_URL = 'http://localhost:8080/api';

async function testAPIs() {
  console.log('=== COMPREHENSIVE API TESTING ===\n');
  
  try {
    // Test 1: API Gateway Health
    console.log('1. Testing API Gateway...');
    const gatewayHealth = await fetch(`${BASE_URL}/health`);
    const gatewayData = await gatewayHealth.json();
    console.log('✅ API Gateway:', gatewayData.status);
    
    // Test 2: Auth endpoint
    console.log('\n2. Testing Auth Service...');
    const authTest = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: {
        'Authorization': 'Bearer test-token',
        'Content-Type': 'application/json'
      }
    });
    console.log('Auth endpoint status:', authTest.status);
    
    // Test 3: Tickets endpoint
    console.log('\n3. Testing Tickets API...');
    const ticketsTest = await fetch(`${BASE_URL}/api/tickets`);
    console.log('Tickets endpoint status:', ticketsTest.status);
    
    // Test 4: Users endpoint  
    console.log('\n4. Testing Users API...');
    const usersTest = await fetch(`${BASE_URL}/api/users`);
    console.log('Users endpoint status:', usersTest.status);
    
    // Test 5: CMDB endpoint
    console.log('\n5. Testing CMDB API...');
    const cmdbTest = await fetch(`${BASE_URL}/api/cmdb/items`);
    console.log('CMDB endpoint status:', cmdbTest.status);
    
    // Test 6: Analytics endpoint
    console.log('\n6. Testing Analytics API...');
    const analyticsTest = await fetch(`${BASE_URL}/api/analytics/dashboard`);
    console.log('Analytics endpoint status:', analyticsTest.status);
    
    // Test 7: Knowledge Base
    console.log('\n7. Testing Knowledge Base API...');
    const kbTest = await fetch(`${BASE_URL}/api/knowledge-base/articles`);
    console.log('Knowledge Base endpoint status:', kbTest.status);
    
    // Test 8: Workflows
    console.log('\n8. Testing Workflows API...');
    const workflowTest = await fetch(`${BASE_URL}/api/workflows`);
    console.log('Workflows endpoint status:', workflowTest.status);
    
    // Test 9: Notifications
    console.log('\n9. Testing Notifications API...');
    const notifTest = await fetch(`${BASE_URL}/api/notifications`);
    console.log('Notifications endpoint status:', notifTest.status);
    
    // Test 10: Boards (Kanban)
    console.log('\n10. Testing Boards API...');
    const boardsTest = await fetch(`${BASE_URL}/api/boards`);
    console.log('Boards endpoint status:', boardsTest.status);
    
    console.log('\n=== API TEST COMPLETE ===');
    
  } catch (error) {
    console.error('❌ API Test Error:', error.message);
  }
}

testAPIs();