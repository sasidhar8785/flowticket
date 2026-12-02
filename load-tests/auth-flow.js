import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';
import { config } from './config.js';

// Custom metrics
const authSuccessRate = new Rate('auth_success_rate');
const authDuration = new Trend('auth_duration');
const tokenRefreshRate = new Rate('token_refresh_rate');

export const options = {
  scenarios: {
    auth_load: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m', target: 50 },
        { duration: '3m', target: 50 },
        { duration: '1m', target: 100 },
        { duration: '3m', target: 100 },
        { duration: '1m', target: 0 },
      ],
    },
  },
  thresholds: {
    'auth_success_rate': ['rate>0.99'],
    'auth_duration': ['p(95)<300'],
    'http_req_duration{endpoint:login}': ['p(95)<300'],
    'http_req_duration{endpoint:refresh}': ['p(95)<200'],
    'http_req_duration{endpoint:logout}': ['p(95)<200'],
  },
};

export default function () {
  const baseUrl = config.baseUrl;
  
  // Test 1: Login
  const loginPayload = JSON.stringify({
    email: config.testUsers.user.email,
    password: config.testUsers.user.password,
  });
  
  const loginParams = {
    headers: {
      'Content-Type': 'application/json',
      'x-tenant-id': config.testUsers.user.tenantId,
    },
    tags: { endpoint: 'login' },
  };
  
  const loginStart = Date.now();
  const loginRes = http.post(`${baseUrl}/api/auth/login`, loginPayload, loginParams);
  const loginDuration = Date.now() - loginStart;
  
  const loginSuccess = check(loginRes, {
    'login status is 200': (r) => r.status === 200,
    'login returns token': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.token && body.token.length > 0;
      } catch (e) {
        return false;
      }
    },
    'login returns refresh token': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.refreshToken && body.refreshToken.length > 0;
      } catch (e) {
        return false;
      }
    },
    'login response time < 300ms': (r) => r.timings.duration < 300,
  });
  
  authSuccessRate.add(loginSuccess);
  authDuration.add(loginDuration);
  
  if (!loginSuccess || loginRes.status !== 200) {
    console.error(`Login failed: ${loginRes.status} - ${loginRes.body}`);
    sleep(1);
    return;
  }
  
  const tokens = JSON.parse(loginRes.body);
  const accessToken = tokens.token;
  const refreshToken = tokens.refreshToken;
  
  sleep(1);
  
  // Test 2: Verify token with protected endpoint
  const verifyParams = {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'x-tenant-id': config.testUsers.user.tenantId,
    },
    tags: { endpoint: 'verify_token' },
  };
  
  const verifyRes = http.get(`${baseUrl}/api/users/me`, verifyParams);
  check(verifyRes, {
    'verify token status is 200': (r) => r.status === 200,
    'verify returns user data': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.id && body.email;
      } catch (e) {
        return false;
      }
    },
  });
  
  sleep(2);
  
  // Test 3: Refresh token
  const refreshPayload = JSON.stringify({
    refreshToken: refreshToken,
  });
  
  const refreshParams = {
    headers: {
      'Content-Type': 'application/json',
      'x-tenant-id': config.testUsers.user.tenantId,
    },
    tags: { endpoint: 'refresh' },
  };
  
  const refreshRes = http.post(`${baseUrl}/api/auth/refresh`, refreshPayload, refreshParams);
  const refreshSuccess = check(refreshRes, {
    'refresh status is 200': (r) => r.status === 200,
    'refresh returns new token': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.token && body.token.length > 0;
      } catch (e) {
        return false;
      }
    },
    'refresh response time < 200ms': (r) => r.timings.duration < 200,
  });
  
  tokenRefreshRate.add(refreshSuccess);
  
  sleep(1);
  
  // Test 4: Logout
  const logoutParams = {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'x-tenant-id': config.testUsers.user.tenantId,
    },
    tags: { endpoint: 'logout' },
  };
  
  const logoutRes = http.post(`${baseUrl}/api/auth/logout`, null, logoutParams);
  check(logoutRes, {
    'logout status is 200': (r) => r.status === 200,
    'logout response time < 200ms': (r) => r.timings.duration < 200,
  });
  
  sleep(1);
  
  // Test 5: Verify token is invalid after logout
  const invalidTokenRes = http.get(`${baseUrl}/api/users/me`, verifyParams);
  check(invalidTokenRes, {
    'token invalid after logout': (r) => r.status === 401,
  });
  
  sleep(2);
}

export function handleSummary(data) {
  return {
    'load-tests/results/auth-flow-summary.json': JSON.stringify(data, null, 2),
    stdout: `
    ========================================
    Authentication Flow Load Test Summary
    ========================================
    
    Total Requests: ${data.metrics.http_reqs.values.count}
    Request Rate: ${data.metrics.http_reqs.values.rate.toFixed(2)}/s
    
    Success Rates:
    - Auth Success: ${(data.metrics.auth_success_rate?.values.rate * 100).toFixed(2)}%
    - Token Refresh: ${(data.metrics.token_refresh_rate?.values.rate * 100).toFixed(2)}%
    - HTTP Success: ${((1 - data.metrics.http_req_failed?.values.rate) * 100).toFixed(2)}%
    
    Response Times:
    - Auth Duration p50: ${data.metrics.auth_duration?.values['p(50)'].toFixed(2)}ms
    - Auth Duration p95: ${data.metrics.auth_duration?.values['p(95)'].toFixed(2)}ms
    - Auth Duration p99: ${data.metrics.auth_duration?.values['p(99)'].toFixed(2)}ms
    
    Endpoint Performance:
    - Login p95: ${data.metrics['http_req_duration{endpoint:login}']?.values['p(95)'].toFixed(2)}ms
    - Refresh p95: ${data.metrics['http_req_duration{endpoint:refresh}']?.values['p(95)'].toFixed(2)}ms
    - Logout p95: ${data.metrics['http_req_duration{endpoint:logout}']?.values['p(95)'].toFixed(2)}ms
    
    ========================================
    `,
  };
}
