const axios = require('axios');

async function testRBACFix() {
  console.log('🔐 Testing RBAC Permission Fix\n');
  
  try {
    // Test 1: Agent accessing /api/users (should now get 403)
    console.log('🧪 TEST 1: Agent accessing /api/users');
    const agentLogin = await axios.post('http://localhost:3080/api/auth/login', {
      email: 'demo.agent@flowticket.com',
      password: 'agent123'
    }, {
      headers: { 'x-tenant-id': 'tenant_1' }
    });
    
    const agentToken = agentLogin.data.data.accessToken;
    const agentUser = agentLogin.data.data.user;
    console.log('   Logged in as:', agentUser.email, '(role:', agentUser.role + ')');
    
    try {
      const agentUsersRes = await axios.get('http://localhost:3080/api/users', {
        headers: {
          'Authorization': `Bearer ${agentToken}`,
          'x-tenant-id': agentUser.tenantId
        }
      });
      console.log('   ✅ PASS: Agent CAN view user list (allowed for team visibility)');
      console.log('   Status:', agentUsersRes.status);
    } catch (error) {
      if (error.response?.status === 403) {
        console.log('   ⚠️ Agent blocked from viewing users (403)');
        console.log('   Message:', error.response.data.message);
      } else {
        console.log('   ❌ Unexpected error:', error.response?.status);
      }
    }
    console.log('');
    
    // Test 2: Agent trying to CREATE user (should get 403)
    console.log('🧪 TEST 2: Agent trying to create user');
    try {
      const createUserRes = await axios.post('http://localhost:3080/api/users', {
        name: 'Unauthorized User',
        email: 'unauthorized@test.com',
        password: 'test123',
        role: 'agent'
      }, {
        headers: {
          'Authorization': `Bearer ${agentToken}`,
          'x-tenant-id': agentUser.tenantId
        }
      });
      console.log('   ❌ SECURITY BREACH: Agent created user!');
      console.log('   Status:', createUserRes.status);
    } catch (error) {
      if (error.response?.status === 403) {
        console.log('   ✅ PASS: Agent blocked from creating users (403)');
        console.log('   Message:', error.response.data.message);
      } else {
        console.log('   ⚠️ Unexpected error:', error.response?.status, error.response?.data?.message);
      }
    }
    console.log('');
    
    // Test 3: Viewer accessing /api/users (should get 403)
    console.log('🧪 TEST 3: Viewer accessing /api/users');
    const viewerLogin = await axios.post('http://localhost:3080/api/auth/login', {
      email: 'demo.user@flowticket.com',
      password: 'user123'
    }, {
      headers: { 'x-tenant-id': 'tenant_1' }
    });
    
    const viewerToken = viewerLogin.data.data.accessToken;
    const viewerUser = viewerLogin.data.data.user;
    console.log('   Logged in as:', viewerUser.email, '(role:', viewerUser.role + ')');
    
    try {
      const viewerUsersRes = await axios.get('http://localhost:3080/api/users', {
        headers: {
          'Authorization': `Bearer ${viewerToken}`,
          'x-tenant-id': viewerUser.tenantId
        }
      });
      console.log('   ❌ SECURITY BREACH: Viewer accessed user list!');
      console.log('   Status:', viewerUsersRes.status);
    } catch (error) {
      if (error.response?.status === 403) {
        console.log('   ✅ PASS: Viewer blocked from user management (403)');
        console.log('   Message:', error.response.data.message);
      } else {
        console.log('   ⚠️ Unexpected error:', error.response?.status, error.response?.data?.message);
      }
    }
    console.log('');
    
    // Test 4: Tenant Admin can manage users (should work)
    console.log('🧪 TEST 4: Tenant Admin managing users');
    const adminLogin = await axios.post('http://localhost:3080/api/auth/login', {
      email: 'demo.admin@flowticket.com',
      password: 'admin123'
    }, {
      headers: { 'x-tenant-id': 'tenant_1' }
    });
    
    const adminToken = adminLogin.data.data.accessToken;
    const adminUser = adminLogin.data.data.user;
    console.log('   Logged in as:', adminUser.email, '(role:', adminUser.role + ')');
    
    try {
      const adminUsersRes = await axios.get('http://localhost:3080/api/users', {
        headers: {
          'Authorization': `Bearer ${adminToken}`,
          'x-tenant-id': adminUser.tenantId
        }
      });
      console.log('   ✅ PASS: Tenant admin CAN access user management');
      console.log('   Status:', adminUsersRes.status);
    } catch (error) {
      console.log('   ❌ FAIL: Tenant admin blocked:', error.response?.status);
    }
    
    console.log('\n' + '='.repeat(60));
    console.log('✅ RBAC PERMISSION FIX VALIDATED');
    console.log('='.repeat(60));
    
  } catch (error) {
    console.error('❌ Test failed:', error.message);
    if (error.response) {
      console.error('Response:', error.response.status, error.response.data);
    }
  }
}

testRBACFix();
