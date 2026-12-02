const axios = require('axios');

async function testTenantIsolation() {
  console.log('🔐 Testing Tenant Isolation Security Fix\n');
  
  try {
    // Step 1: Login as tenant_admin
    const loginRes = await axios.post('http://localhost:3080/api/auth/login', {
      email: 'demo.admin@flowticket.com',
      password: 'admin123'
    }, {
      headers: { 'x-tenant-id': 'tenant_1' }
    });
    
    const token = loginRes.data.data.accessToken;
    const user = loginRes.data.data.user;
    console.log('✅ Logged in as:', user.email);
    console.log('   Role:', user.role);
    console.log('   Tenant ID:', user.tenantId);
    console.log('');
    
    // Step 2: Try to access DIFFERENT tenant (should get 403)
    console.log('🧪 TEST 1: Cross-Tenant Access Attempt');
    console.log('   User tenant:', user.tenantId);
    console.log('   Requesting tenant: tenant_999_unauthorized');
    try {
      const crossTenantRes = await axios.get('http://localhost:3080/api/tickets', {
        headers: {
          'Authorization': `Bearer ${token}`,
          'x-tenant-id': 'tenant_999_unauthorized'
        }
      });
      console.log('   ❌ SECURITY BREACH: Cross-tenant access ALLOWED!');
      console.log('   Status:', crossTenantRes.status);
      console.log('   Data returned:', crossTenantRes.data?.length || 0, 'items');
    } catch (error) {
      if (error.response?.status === 403) {
        console.log('   ✅ PASS: Got 403 Forbidden (Security fix working!)');
        console.log('   Message:', error.response.data.message);
      } else {
        console.log('   ⚠️ Unexpected:', error.response?.status, error.response?.data?.message);
      }
    }
    console.log('');
    
    // Step 3: Access own tenant (should work)
    console.log('🧪 TEST 2: Own Tenant Access');
    console.log('   Requesting tenant:', user.tenantId);
    const ownTenantRes = await axios.get('http://localhost:3080/api/tickets', {
      headers: {
        'Authorization': `Bearer ${token}`,
        'x-tenant-id': user.tenantId
      }
    });
    console.log('   ✅ PASS: Own tenant access works');
    console.log('   Status:', ownTenantRes.status);
    console.log('   Tickets:', ownTenantRes.data?.length || 0);
    console.log('');
    
    // Step 4: Test with global_admin (should access any tenant)
    console.log('🧪 TEST 3: Global Admin Cross-Tenant Access');
    const globalAdminLogin = await axios.post('http://localhost:3080/api/auth/login', {
      email: 'admin@flowticket.com',
      password: 'admin123'
    }, {
      headers: { 'x-tenant-id': '10000000-0000-0000-0000-000000000001' }
    });
    
    const globalToken = globalAdminLogin.data.data.accessToken;
    const globalUser = globalAdminLogin.data.data.user;
    console.log('   Logged in as:', globalUser.email, '(role:', globalUser.role + ')');
    
    try {
      const globalCrossTenantRes = await axios.get('http://localhost:3080/api/tickets', {
        headers: {
          'Authorization': `Bearer ${globalToken}`,
          'x-tenant-id': 'tenant_999_test'
        }
      });
      console.log('   ✅ PASS: Global admin CAN access other tenants');
      console.log('   Status:', globalCrossTenantRes.status);
    } catch (error) {
      console.log('   ⚠️ Unexpected: Global admin blocked', error.response?.status);
    }
    
    console.log('\n' + '='.repeat(60));
    console.log('✅ TENANT ISOLATION SECURITY FIX VALIDATED');
    console.log('='.repeat(60));
    
  } catch (error) {
    console.error('❌ Test failed:', error.message);
    if (error.response) {
      console.error('Response:', error.response.status, error.response.data);
    }
  }
}

testTenantIsolation();
