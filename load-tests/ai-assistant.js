import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';
import { config } from './config.js';

// Custom metrics
const aiChatSuccessRate = new Rate('ai_chat_success');
const aiResponseLength = new Trend('ai_response_length');
const aiChatDuration = new Trend('ai_chat_duration');
const aiCostPerRequest = new Trend('ai_cost_per_request');

export const options = {
  scenarios: {
    ai_assistant: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '2m', target: 20 },
        { duration: '3m', target: 20 },
        { duration: '2m', target: 40 },
        { duration: '3m', target: 40 },
        { duration: '2m', target: 0 },
      ],
    },
  },
  thresholds: {
    'ai_chat_success': ['rate>0.95'],
    'http_req_duration{endpoint:ai_chat}': ['p(95)<2000'],
    'http_req_duration{endpoint:ai_classify}': ['p(95)<1500'],
    'ai_chat_duration': ['p(95)<2000'],
  },
};

export function setup() {
  const loginRes = http.post(
    `${config.baseUrl}/api/auth/login`,
    JSON.stringify({
      email: config.testUsers.user.email,
      password: config.testUsers.user.password,
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': config.testUsers.user.tenantId,
      },
    }
  );
  
  if (loginRes.status === 200) {
    const tokens = JSON.parse(loginRes.body);
    return { token: tokens.token, tenantId: config.testUsers.user.tenantId };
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
  
  // Test queries
  const queries = [
    'How do I reset my password?',
    'I cannot login to my account',
    'What are your pricing plans?',
    'How to create a support ticket?',
    'Tell me about two-factor authentication',
    'How do I integrate with your API?',
    'What is your SLA for high priority tickets?',
    'How to configure webhooks?',
  ];
  
  const query = queries[Math.floor(Math.random() * queries.length)];
  
  // Test 1: AI Chat
  const chatPayload = JSON.stringify({
    message: query,
    context: [],
  });
  
  const chatParams = {
    headers: authHeaders,
    tags: { endpoint: 'ai_chat' },
    timeout: '5s',
  };
  
  const chatStart = Date.now();
  const chatRes = http.post(`${baseUrl}/api/ai/chat`, chatPayload, chatParams);
  const chatDuration = Date.now() - chatStart;
  
  const chatSuccess = check(chatRes, {
    'ai chat status is 200': (r) => r.status === 200,
    'ai chat returns response': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.response && body.response.length > 0;
      } catch (e) {
        return false;
      }
    },
    'ai chat response time < 2000ms': (r) => r.timings.duration < 2000,
    'ai chat includes usage data': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.usage && body.usage.totalTokens > 0;
      } catch (e) {
        return false;
      }
    },
  });
  
  aiChatSuccessRate.add(chatSuccess);
  aiChatDuration.add(chatDuration);
  
  if (chatSuccess) {
    const chatData = JSON.parse(chatRes.body);
    aiResponseLength.add(chatData.response.length);
    
    if (chatData.usage && chatData.usage.cost) {
      aiCostPerRequest.add(chatData.usage.cost);
    }
  }
  
  sleep(3);
  
  // Test 2: Ticket Classification
  const classifyPayload = JSON.stringify({
    title: 'Cannot access my dashboard',
    description: 'I am getting a 404 error when I try to open the dashboard. This started happening after the latest update.',
  });
  
  const classifyParams = {
    headers: authHeaders,
    tags: { endpoint: 'ai_classify' },
    timeout: '5s',
  };
  
  const classifyRes = http.post(
    `${baseUrl}/api/ai/classify-ticket`,
    classifyPayload,
    classifyParams
  );
  
  check(classifyRes, {
    'classify status is 200': (r) => r.status === 200,
    'classify returns category': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.category && body.categoryConfidence > 0;
      } catch (e) {
        return false;
      }
    },
    'classify returns priority': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.priority && body.priorityConfidence > 0;
      } catch (e) {
        return false;
      }
    },
    'classify response time < 1500ms': (r) => r.timings.duration < 1500,
  });
  
  sleep(2);
  
  // Test 3: AI Chat with function calling
  const functionCallPayload = JSON.stringify({
    message: 'Search the knowledge base for password reset instructions',
    context: [],
  });
  
  const functionCallRes = http.post(
    `${baseUrl}/api/ai/chat`,
    functionCallPayload,
    chatParams
  );
  
  check(functionCallRes, {
    'function call status is 200': (r) => r.status === 200,
    'function call returns articles': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.articles && Array.isArray(body.articles);
      } catch (e) {
        return false;
      }
    },
  });
  
  sleep(3);
}

export function handleSummary(data) {
  const totalCost = (data.metrics.ai_cost_per_request?.values.count || 0) * 
                    (data.metrics.ai_cost_per_request?.values.avg || 0);
  
  return {
    'load-tests/results/ai-assistant-summary.json': JSON.stringify(data, null, 2),
    stdout: `
    ========================================
    AI Assistant Load Test Summary
    ========================================
    
    Total Requests: ${data.metrics.http_reqs.values.count}
    Request Rate: ${data.metrics.http_reqs.values.rate.toFixed(2)}/s
    
    AI Performance:
    - Chat Success Rate: ${(data.metrics.ai_chat_success?.values.rate * 100).toFixed(2)}%
    - Avg Response Length: ${data.metrics.ai_response_length?.values.avg.toFixed(0)} chars
    - Chat Duration p50: ${data.metrics.ai_chat_duration?.values['p(50)'].toFixed(2)}ms
    - Chat Duration p95: ${data.metrics.ai_chat_duration?.values['p(95)'].toFixed(2)}ms
    - Chat Duration p99: ${data.metrics.ai_chat_duration?.values['p(99)'].toFixed(2)}ms
    
    Cost Analysis:
    - Avg Cost per Request: $${(data.metrics.ai_cost_per_request?.values.avg || 0).toFixed(6)}
    - Total Test Cost: $${totalCost.toFixed(4)}
    - Estimated Monthly Cost (100 users, 10K chats): $${(totalCost / (data.metrics.ai_cost_per_request?.values.count || 1) * 10000).toFixed(2)}
    
    Endpoint Performance (p95):
    - AI Chat: ${data.metrics['http_req_duration{endpoint:ai_chat}']?.values['p(95)'].toFixed(2)}ms
    - AI Classify: ${data.metrics['http_req_duration{endpoint:ai_classify}']?.values['p(95)'].toFixed(2)}ms
    
    ========================================
    `,
  };
}
