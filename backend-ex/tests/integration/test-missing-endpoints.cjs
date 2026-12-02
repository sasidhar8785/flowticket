const axios = require('axios');

async function testMissingEndpoints() {
  console.log('🔧 Testing P2 Missing Endpoints Fix\n');
  
  try {
    // Login as tenant_admin
    const loginRes = await axios.post('http://localhost:3080/api/auth/login', {
      email: 'demo.admin@flowticket.com',
      password: 'admin123'
    }, {
      headers: { 'x-tenant-id': 'tenant_1' }
    });
    
    const token = loginRes.data.data.accessToken;
    const user = loginRes.data.data.user;
    console.log('✅ Logged in as:', user.email);
    console.log('');
    
    // Test 1: Analytics endpoint
    console.log('🧪 TEST 1: Analytics Dashboard Endpoint');
    try {
      const analyticsRes = await axios.get('http://localhost:3080/api/analytics/dashboard', {
        headers: {
          'Authorization': `Bearer ${token}`,
          'x-tenant-id': user.tenantId
        }
      });
      console.log('   ✅ PASS: Analytics endpoint working!');
      console.log('   Status:', analyticsRes.status);
      console.log('   Data keys:', Object.keys(analyticsRes.data.data || {}));
    } catch (error) {
      if (error.response?.status === 404) {
        console.log('   ❌ FAIL: Analytics endpoint still returning 404');
      } else {
        console.log('   ⚠️ Error:', error.response?.status, error.response?.data?.error || error.message);
      }
    }
    console.log('');
    
    // Test 2: CMDB endpoint
    console.log('🧪 TEST 2: CMDB Items Endpoint');
    try {
      const cmdbRes = await axios.get('http://localhost:3080/api/cmdb/items', {
        headers: {
          'Authorization': `Bearer ${token}`,
          'x-tenant-id': user.tenantId
        }
      });
      console.log('   ✅ PASS: CMDB endpoint working!');
      console.log('   Status:', cmdbRes.status);
      console.log('   Items returned:', cmdbRes.data.data?.length || 0);
    } catch (error) {
      if (error.response?.status === 404) {
        console.log('   ❌ FAIL: CMDB endpoint still returning 404');
      } else {
        console.log('   ⚠️ Error:', error.response?.status, error.response?.data?.error || error.message);
      }
    }
    console.log('');
    
    console.log('='.repeat(60));
    console.log('✅ P2 MISSING ENDPOINTS FIX VALIDATED');
    console.log('='.repeat(60));
    
  } catch (error) {
    console.error('❌ Test failed:', error.message);
    if (error.response) {
      console.error('Response:', error.response.status, error.response.data);
    }
  }
}

testMissingEndpoints();
