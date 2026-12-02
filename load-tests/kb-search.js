import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';
import { config, testData } from './config.js';

// Custom metrics
const searchSuccessRate = new Rate('search_success_rate');
const searchResultCount = new Trend('search_result_count');
const kbSearchDuration = new Trend('kb_search_duration');

export const options = {
  scenarios: {
    knowledge_base_search: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m', target: 30 },
        { duration: '3m', target: 30 },
        { duration: '1m', target: 60 },
        { duration: '3m', target: 60 },
        { duration: '1m', target: 0 },
      ],
    },
  },
  thresholds: {
    'search_success_rate': ['rate>0.99'],
    'http_req_duration{endpoint:kb_search}': ['p(95)<600'],
    'http_req_duration{endpoint:kb_article}': ['p(95)<300'],
    'http_req_duration{endpoint:kb_list}': ['p(95)<400'],
    'kb_search_duration': ['p(95)<600'],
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
  };
  
  // Search queries to test
  const searchQueries = [
    'password reset',
    'login issue',
    'billing',
    'how to create ticket',
    'account settings',
    'two factor authentication',
    'api integration',
    'webhook configuration',
  ];
  
  const query = searchQueries[Math.floor(Math.random() * searchQueries.length)];
  
  // Test 1: Search knowledge base
  const searchParams = {
    headers: authHeaders,
    tags: { endpoint: 'kb_search' },
  };
  
  const searchStart = Date.now();
  const searchRes = http.get(
    `${baseUrl}/api/knowledge-base/search?q=${encodeURIComponent(query)}`,
    searchParams
  );
  const searchDuration = Date.now() - searchStart;
  
  const searchSuccess = check(searchRes, {
    'kb search status is 200': (r) => r.status === 200,
    'kb search returns results': (r) => {
      try {
        const body = JSON.parse(r.body);
        return Array.isArray(body.articles);
      } catch (e) {
        return false;
      }
    },
    'kb search response time < 600ms': (r) => r.timings.duration < 600,
  });
  
  searchSuccessRate.add(searchSuccess);
  kbSearchDuration.add(searchDuration);
  
  if (searchSuccess) {
    const results = JSON.parse(searchRes.body);
    searchResultCount.add(results.articles.length);
    
    // If results found, get one article
    if (results.articles.length > 0) {
      const articleId = results.articles[0].id;
      
      sleep(1);
      
      // Test 2: Get article details
      const articleParams = {
        headers: authHeaders,
        tags: { endpoint: 'kb_article' },
      };
      
      const articleRes = http.get(
        `${baseUrl}/api/knowledge-base/articles/${articleId}`,
        articleParams
      );
      
      check(articleRes, {
        'get article status is 200': (r) => r.status === 200,
        'article has content': (r) => {
          try {
            const body = JSON.parse(r.body);
            return body.content && body.content.length > 0;
          } catch (e) {
            return false;
          }
        },
        'article response time < 300ms': (r) => r.timings.duration < 300,
      });
    }
  }
  
  sleep(2);
  
  // Test 3: List articles by category
  const categories = ['troubleshooting', 'how-to', 'faq', 'guide'];
  const category = categories[Math.floor(Math.random() * categories.length)];
  
  const listParams = {
    headers: authHeaders,
    tags: { endpoint: 'kb_list' },
  };
  
  const listRes = http.get(
    `${baseUrl}/api/knowledge-base/articles?category=${category}&limit=10`,
    listParams
  );
  
  check(listRes, {
    'list articles status is 200': (r) => r.status === 200,
    'list returns articles': (r) => {
      try {
        const body = JSON.parse(r.body);
        return Array.isArray(body.articles);
      } catch (e) {
        return false;
      }
    },
    'list response time < 400ms': (r) => r.timings.duration < 400,
  });
  
  sleep(2);
  
  // Test 4: Semantic search (if Pinecone enabled)
  const semanticParams = {
    headers: authHeaders,
    tags: { endpoint: 'kb_semantic_search' },
  };
  
  const semanticRes = http.get(
    `${baseUrl}/api/knowledge-base/semantic-search?q=${encodeURIComponent(query)}&limit=5`,
    semanticParams
  );
  
  check(semanticRes, {
    'semantic search status is 200': (r) => r.status === 200 || r.status === 404,
    'semantic search response time < 800ms': (r) => r.timings.duration < 800,
  });
  
  sleep(1);
}

export function handleSummary(data) {
  return {
    'load-tests/results/kb-search-summary.json': JSON.stringify(data, null, 2),
    stdout: `
    ========================================
    Knowledge Base Search Load Test Summary
    ========================================
    
    Total Requests: ${data.metrics.http_reqs.values.count}
    Request Rate: ${data.metrics.http_reqs.values.rate.toFixed(2)}/s
    
    Search Performance:
    - Search Success Rate: ${(data.metrics.search_success_rate?.values.rate * 100).toFixed(2)}%
    - Avg Results per Search: ${data.metrics.search_result_count?.values.avg.toFixed(2)}
    - Search Duration p50: ${data.metrics.kb_search_duration?.values['p(50)'].toFixed(2)}ms
    - Search Duration p95: ${data.metrics.kb_search_duration?.values['p(95)'].toFixed(2)}ms
    - Search Duration p99: ${data.metrics.kb_search_duration?.values['p(99)'].toFixed(2)}ms
    
    Endpoint Performance (p95):
    - KB Search: ${data.metrics['http_req_duration{endpoint:kb_search}']?.values['p(95)'].toFixed(2)}ms
    - KB Article: ${data.metrics['http_req_duration{endpoint:kb_article}']?.values['p(95)'].toFixed(2)}ms
    - KB List: ${data.metrics['http_req_duration{endpoint:kb_list}']?.values['p(95)'].toFixed(2)}ms
    - Semantic Search: ${data.metrics['http_req_duration{endpoint:kb_semantic_search}']?.values['p(95)'].toFixed(2)}ms
    
    ========================================
    `,
  };
}
