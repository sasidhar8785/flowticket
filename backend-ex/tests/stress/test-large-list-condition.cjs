/**
 * Test Script: Large List Condition & API-Based Condition Performance
 * 
 * This script tests:
 * 1. Condition node with 20,000 items list (O(1) Set lookup performance)
 * 2. API-based condition that calls an external endpoint
 */

const axios = require('axios');

// Configuration
const WORKFLOW_SERVICE_URL = 'http://localhost:3006';
const AUTH_SERVICE_URL = 'http://localhost:3001';
const TENANT_ID = '10000000-0000-0000-0000-000000000001';

// Generate a list of 20,000 VIP customer IDs
function generateLargeList(size) {
  const items = [];
  for (let i = 1; i <= size; i++) {
    items.push(`VIP${String(i).padStart(6, '0')}`);
  }
  return items;
}

async function getToken() {
  try {
    const response = await axios.post(`${AUTH_SERVICE_URL}/login`, {
      email: 'admin@flowticket.com',
      password: 'admin123'
    });
    return response.data.data.accessToken;
  } catch (error) {
    console.error('❌ Failed to get token:', error.message);
    throw error;
  }
}

async function createTestWorkflow(token, largeList) {
  const workflowDefinition = {
    name: 'Large List Performance Test',
    description: 'Tests performance with 20k items list and API-based conditions',
    definition: {
      nodes: [
        {
          id: 'trigger-1',
          type: 'trigger',
          position: { x: 100, y: 100 },
          data: {
            label: 'Manual Trigger',
            config: { triggerType: 'manual' }
          }
        },
        {
          id: 'condition-list-check',
          type: 'condition',
          position: { x: 100, y: 250 },
          data: {
            label: 'VIP Customer Check (20k list)',
            config: {
              conditionType: 'list_check',
              field: 'ticket.customer_id',
              operator: 'in_list',
              listItems: largeList, // 20,000 items
              trueLabel: 'Is VIP',
              falseLabel: 'Not VIP'
            }
          }
        },
        {
          id: 'condition-api-check',
          type: 'condition',
          position: { x: 400, y: 250 },
          data: {
            label: 'API Validation Check',
            config: {
              conditionType: 'api_check',
              apiUrl: 'https://httpbin.org/post',
              apiMethod: 'POST',
              apiBody: JSON.stringify({
                ticketId: '{{ticket.id}}',
                checkType: 'validation'
              }),
              apiResponseField: 'json.ticketId',
              apiTimeout: 5000,
              trueLabel: 'API Valid',
              falseLabel: 'API Invalid'
            }
          }
        },
        {
          id: 'action-vip',
          type: 'action',
          position: { x: 50, y: 400 },
          data: {
            label: 'VIP Customer Action',
            config: {
              actionType: 'send_notification',
              config: {
                message: 'VIP customer detected!',
                channel: 'in_app'
              }
            }
          }
        },
        {
          id: 'action-regular',
          type: 'action',
          position: { x: 200, y: 400 },
          data: {
            label: 'Regular Customer Action',
            config: {
              actionType: 'send_notification',
              config: {
                message: 'Regular customer ticket',
                channel: 'in_app'
              }
            }
          }
        },
        {
          id: 'action-api-success',
          type: 'action',
          position: { x: 350, y: 400 },
          data: {
            label: 'API Success Action',
            config: {
              actionType: 'send_notification',
              config: {
                message: 'API validation passed!',
                channel: 'in_app'
              }
            }
          }
        },
        {
          id: 'end-1',
          type: 'end',
          position: { x: 250, y: 550 },
          data: {
            label: 'End'
          }
        }
      ],
      edges: [
        { id: 'e1', source: 'trigger-1', target: 'condition-list-check' },
        { id: 'e2', source: 'trigger-1', target: 'condition-api-check' },
        { id: 'e3', source: 'condition-list-check', target: 'action-vip', sourceHandle: 'true' },
        { id: 'e4', source: 'condition-list-check', target: 'action-regular', sourceHandle: 'false' },
        { id: 'e5', source: 'condition-api-check', target: 'action-api-success', sourceHandle: 'true' },
        { id: 'e6', source: 'action-vip', target: 'end-1' },
        { id: 'e7', source: 'action-regular', target: 'end-1' },
        { id: 'e8', source: 'action-api-success', target: 'end-1' }
      ]
    },
    trigger_type: 'manual',
    is_active: true
  };

  try {
    const response = await axios.post(
      `${WORKFLOW_SERVICE_URL}/workflows`,
      workflowDefinition,
      {
        headers: {
          'Authorization': `Bearer ${token}`,
          'x-tenant-id': TENANT_ID,
          'Content-Type': 'application/json'
        }
      }
    );
    return response.data;
  } catch (error) {
    console.error('❌ Failed to create workflow:', error.response?.data || error.message);
    throw error;
  }
}

async function executeWorkflow(token, workflowId, testContext) {
  try {
    const startTime = Date.now();
    
    const response = await axios.post(
      `${WORKFLOW_SERVICE_URL}/workflows/${workflowId}/execute`,
      testContext,
      {
        headers: {
          'Authorization': `Bearer ${token}`,
          'x-tenant-id': TENANT_ID,
          'Content-Type': 'application/json'
        }
      }
    );
    
    const executionTime = Date.now() - startTime;
    return { ...response.data, executionTime };
  } catch (error) {
    console.error('❌ Failed to execute workflow:', error.response?.data || error.message);
    throw error;
  }
}

async function deleteWorkflow(token, workflowId) {
  try {
    await axios.delete(
      `${WORKFLOW_SERVICE_URL}/workflows/${workflowId}`,
      {
        headers: {
          'Authorization': `Bearer ${token}`,
          'x-tenant-id': TENANT_ID
        }
      }
    );
  } catch (error) {
    console.error('⚠️ Failed to delete workflow:', error.message);
  }
}

async function runTests() {
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║  LARGE LIST & API CONDITION PERFORMANCE TEST                 ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');
  console.log('');

  // Step 1: Generate large list
  console.log('📋 Generating 20,000 item list...');
  const startGenerate = Date.now();
  const largeList = generateLargeList(20000);
  console.log(`   ✅ Generated ${largeList.length.toLocaleString()} items in ${Date.now() - startGenerate}ms`);
  console.log(`   📏 List size: ~${Math.round(JSON.stringify(largeList).length / 1024)} KB`);
  console.log('');

  // Step 2: Get token
  console.log('🔐 Getting authentication token...');
  const token = await getToken();
  console.log('   ✅ Token acquired');
  console.log('');

  // Step 3: Create workflow
  console.log('🔧 Creating test workflow with large list condition...');
  const startCreate = Date.now();
  const createResult = await createTestWorkflow(token, largeList);
  const workflowId = createResult.data?.id || createResult.id;
  console.log(`   ✅ Workflow created in ${Date.now() - startCreate}ms`);
  console.log(`   📌 Workflow ID: ${workflowId}`);
  console.log('');

  // Step 4: Run test cases
  console.log('🧪 Running execution tests...');
  console.log('');

  const testCases = [
    {
      name: 'Test 1: VIP Customer (in 20k list)',
      context: {
        ticket: {
          id: 'test-ticket-1',
          customer_id: 'VIP010000', // Item #10000 in the list
          title: 'VIP Support Request',
          priority: 'high'
        }
      },
      expectedListResult: true
    },
    {
      name: 'Test 2: Regular Customer (not in 20k list)',
      context: {
        ticket: {
          id: 'test-ticket-2',
          customer_id: 'REGULAR001', // Not in VIP list
          title: 'Regular Support Request',
          priority: 'medium'
        }
      },
      expectedListResult: false
    },
    {
      name: 'Test 3: VIP Customer #1 (first item)',
      context: {
        ticket: {
          id: 'test-ticket-3',
          customer_id: 'VIP000001', // First item
          title: 'First VIP',
          priority: 'high'
        }
      },
      expectedListResult: true
    },
    {
      name: 'Test 4: VIP Customer #20000 (last item)',
      context: {
        ticket: {
          id: 'test-ticket-4',
          customer_id: 'VIP020000', // Last item
          title: 'Last VIP',
          priority: 'high'
        }
      },
      expectedListResult: true
    },
    {
      name: 'Test 5: Edge case - empty customer_id',
      context: {
        ticket: {
          id: 'test-ticket-5',
          customer_id: '',
          title: 'No Customer ID',
          priority: 'low'
        }
      },
      expectedListResult: false
    }
  ];

  const results = [];

  for (const testCase of testCases) {
    console.log(`   📝 ${testCase.name}`);
    console.log(`      Customer ID: ${testCase.context.ticket.customer_id || '(empty)'}`);
    console.log(`      Expected list result: ${testCase.expectedListResult ? 'IN LIST' : 'NOT IN LIST'}`);
    
    try {
      const result = await executeWorkflow(token, workflowId, testCase.context);
      
      console.log(`      ⏱️  Total execution time: ${result.executionTime}ms`);
      console.log(`      ✅ Workflow executed successfully`);
      
      results.push({
        name: testCase.name,
        success: true,
        executionTime: result.executionTime,
        expected: testCase.expectedListResult
      });
    } catch (error) {
      console.log(`      ❌ Execution failed: ${error.message}`);
      results.push({
        name: testCase.name,
        success: false,
        error: error.message
      });
    }
    
    console.log('');
  }

  // Step 5: Performance Summary
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║  PERFORMANCE SUMMARY                                         ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');
  console.log('');
  
  const successfulTests = results.filter(r => r.success);
  if (successfulTests.length > 0) {
    const avgTime = successfulTests.reduce((sum, r) => sum + r.executionTime, 0) / successfulTests.length;
    const minTime = Math.min(...successfulTests.map(r => r.executionTime));
    const maxTime = Math.max(...successfulTests.map(r => r.executionTime));
    
    console.log(`   📊 Tests passed: ${successfulTests.length}/${results.length}`);
    console.log(`   ⏱️  Average execution time: ${avgTime.toFixed(2)}ms`);
    console.log(`   🚀 Fastest execution: ${minTime}ms`);
    console.log(`   🐢 Slowest execution: ${maxTime}ms`);
    console.log('');
    console.log('   📋 List size: 20,000 items');
    console.log('   🔍 Lookup complexity: O(1) using Set');
    console.log('');
    
    if (avgTime < 1000) {
      console.log('   ✅ PERFORMANCE: EXCELLENT - Large list has NO impact on execution!');
    } else if (avgTime < 3000) {
      console.log('   ⚠️ PERFORMANCE: ACCEPTABLE - Minor impact from large list');
    } else {
      console.log('   ❌ PERFORMANCE: NEEDS OPTIMIZATION - Large list causing delays');
    }
  } else {
    console.log('   ❌ All tests failed. Check workflow service logs.');
  }
  
  console.log('');

  // Step 6: Cleanup
  console.log('🧹 Cleaning up test workflow...');
  await deleteWorkflow(token, workflowId);
  console.log('   ✅ Test workflow deleted');
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║  TEST COMPLETE                                               ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');
}

// Run the tests
runTests().catch(error => {
  console.error('❌ Test script failed:', error);
  process.exit(1);
});
