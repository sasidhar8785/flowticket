const axios = require('axios');

async function testTicketCreation() {
  console.log('🎫 Testing Ticket Creation Fix\n');
  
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
    
    // Test ticket creation
    console.log('🧪 TEST: Creating a ticket');
    try {
      const createRes = await axios.post('http://localhost:3080/api/tickets', {
        title: 'Test Ticket from QA',
        description: 'Testing ticket creation validation',
        priority: 'medium',
        category: 'bug',
        status: 'open'
      }, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'x-tenant-id': user.tenantId
        }
      });
      console.log('   ✅ PASS: Ticket created successfully!');
      console.log('   Status:', createRes.status);
      console.log('   Ticket ID:', createRes.data.data?.id);
    } catch (error) {
      console.log('   ❌ FAIL: Ticket creation failed');
      console.log('   Status:', error.response?.status);
      console.log('   Error:', error.response?.data);
    }
    
  } catch (error) {
    console.error('❌ Test failed:', error.message);
    if (error.response) {
      console.error('Response:', error.response.status, error.response.data);
    }
  }
}

testTicketCreation();
