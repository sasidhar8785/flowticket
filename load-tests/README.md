# Load Testing Suite
## FlowTicket Performance Validation

This directory contains comprehensive load tests for FlowTicket using [k6](https://k6.io/), an open-source load testing tool.

## 📋 Table of Contents

- [Quick Start](#quick-start)
- [Test Scenarios](#test-scenarios)
- [Prerequisites](#prerequisites)
- [Running Tests](#running-tests)
- [Interpreting Results](#interpreting-results)
- [Performance Baselines](#performance-baselines)
- [CI/CD Integration](#cicd-integration)

## 🚀 Quick Start

```bash
# Install k6 (macOS)
brew install k6

# Install k6 (Linux)
sudo apt-get install k6

# Run smoke test (quick validation)
./run-load-tests.sh smoke

# Run authentication flow test
./run-load-tests.sh auth

# Run all tests
./run-load-tests.sh all
```

## 📊 Test Scenarios

### 1. Authentication Flow (`auth-flow.js`)
Tests JWT authentication with token refresh.

**Scenario**: Ramping from 0 → 50 → 100 VUs over 10 minutes

**Endpoints**:
- `POST /api/auth/login` - User login
- `POST /api/auth/refresh` - Token refresh
- `POST /api/auth/logout` - User logout
- `GET /api/users/me` - Token verification

**Thresholds**:
- Auth success rate: > 99%
- Login p95: < 300ms
- Refresh p95: < 200ms

**Metrics**:
- `auth_success_rate` - Percentage of successful authentications
- `auth_duration` - Time to complete full auth flow
- `token_refresh_rate` - Token refresh success rate

### 2. Tickets CRUD (`tickets-crud.js`)
Tests ticket management operations.

**Scenario**: Ramping from 0 → 50 → 100 VUs over 16 minutes

**Endpoints**:
- `GET /api/tickets` - List tickets (paginated)
- `POST /api/tickets` - Create ticket
- `GET /api/tickets/:id` - Get single ticket
- `PATCH /api/tickets/:id` - Update ticket
- `POST /api/tickets/:id/comments` - Add comment
- `DELETE /api/tickets/:id` - Delete ticket

**Thresholds**:
- Create success rate: > 98%
- List p95: < 400ms
- Create p95: < 500ms
- Update p95: < 500ms

**Metrics**:
- `tickets_created_total` - Total tickets created
- `tickets_updated_total` - Total tickets updated
- `ticket_create_success` - Create operation success rate

### 3. Knowledge Base Search (`kb-search.js`)
Tests knowledge base search and retrieval.

**Scenario**: Ramping from 0 → 30 → 60 VUs over 9 minutes

**Endpoints**:
- `GET /api/knowledge-base/search` - Search articles
- `GET /api/knowledge-base/articles/:id` - Get article
- `GET /api/knowledge-base/articles` - List by category
- `GET /api/knowledge-base/semantic-search` - Pinecone semantic search

**Thresholds**:
- Search success rate: > 99%
- Search p95: < 600ms
- Article retrieval p95: < 300ms

**Metrics**:
- `search_result_count` - Average results per search
- `kb_search_duration` - Search execution time

### 4. AI Assistant (`ai-assistant.js`)
Tests AI chat and ticket classification.

**Scenario**: Ramping from 0 → 20 → 40 VUs over 12 minutes

**Endpoints**:
- `POST /api/ai/chat` - AI chat completion
- `POST /api/ai/classify-ticket` - Ticket classification

**Thresholds**:
- AI chat success rate: > 95%
- Chat p95: < 2000ms
- Classification p95: < 1500ms

**Metrics**:
- `ai_response_length` - Response character count
- `ai_cost_per_request` - OpenAI API cost per request
- `ai_chat_duration` - End-to-end chat latency

### 5. Analytics & Reporting (`analytics.js`)
Tests dashboard and reporting endpoints.

**Scenario**: Ramping from 0 → 20 → 40 VUs over 9 minutes

**Endpoints**:
- `GET /api/analytics/overview` - Dashboard overview
- `GET /api/analytics/tickets` - Ticket analytics
- `GET /api/analytics/sla` - SLA compliance
- `GET /api/analytics/agents` - Agent performance
- `POST /api/reports/generate` - Custom report generation
- `GET /api/analytics/timeseries` - Time series data

**Thresholds**:
- Analytics success rate: > 98%
- Overview p95: < 800ms
- Report generation p95: < 1500ms

## 🔧 Prerequisites

### 1. Install k6

**macOS**:
```bash
brew install k6
```

**Linux (Debian/Ubuntu)**:
```bash
sudo gpg -k
sudo gpg --no-default-keyring --keyring /usr/share/keyrings/k6-archive-keyring.gpg --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3415A3642D57D77C6C491D6AC1D69
echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" | sudo tee /etc/apt/sources.list.d/k6.list
sudo apt-get update
sudo apt-get install k6
```

**Windows**:
```powershell
choco install k6
```

**Docker**:
```bash
docker pull grafana/k6
```

### 2. Start FlowTicket Services

```bash
# Start databases
cd backend-ex
docker-compose up -d postgres redis meilisearch

# Start all microservices
pm2 start ecosystem.config.cjs

# Start frontend (optional)
npm run dev
```

### 3. Verify Services

```bash
curl http://localhost:3080/health
```

## 🎯 Running Tests

### Single Test

```bash
# Run specific test
./run-load-tests.sh auth
./run-load-tests.sh tickets
./run-load-tests.sh kb
./run-load-tests.sh ai
./run-load-tests.sh analytics
```

### All Tests

```bash
./run-load-tests.sh all
```

### Custom Base URL

```bash
./run-load-tests.sh auth --base-url https://staging.yourdomain.com
```

### Dry Run (Preview)

```bash
./run-load-tests.sh auth --dry-run
```

### Manual k6 Execution

```bash
# Direct k6 command
k6 run -e BASE_URL=http://localhost:3080 auth-flow.js

# With custom VUs and duration
k6 run --vus 50 --duration 5m tickets-crud.js

# Output to JSON
k6 run --out json=results/custom-test.json tickets-crud.js
```

## 📈 Interpreting Results

### Console Output

Each test prints a summary to stdout:

```
========================================
Authentication Flow Load Test Summary
========================================

Total Requests: 1,234
Request Rate: 12.34/s

Success Rates:
- Auth Success: 99.8%
- Token Refresh: 99.5%
- HTTP Success: 99.9%

Response Times:
- Auth Duration p50: 150.23ms
- Auth Duration p95: 287.45ms
- Auth Duration p99: 456.78ms

Endpoint Performance:
- Login p95: 295.12ms
- Refresh p95: 189.34ms
- Logout p95: 145.67ms

========================================
```

### Key Metrics

**Percentiles (p50, p95, p99)**:
- **p50 (median)**: 50% of requests are faster than this
- **p95**: 95% of requests are faster than this (SLA target)
- **p99**: 99% of requests are faster than this (edge cases)

**Success Rates**:
- Target: > 99% for critical endpoints
- > 95% for AI endpoints (external dependencies)

**Request Rate**:
- Measures throughput (requests per second)
- Higher is better, but watch for errors

### Result Files

```bash
# View summary
cat results/auth-flow-summary.json

# Extract specific metric
cat results/tickets-crud-summary.json | jq '.metrics.http_req_duration.values["p(95)"]'

# Check error rate
cat results/tickets-crud-summary.json | jq '.metrics.http_req_failed.values.rate'
```

## 🎯 Performance Baselines

### Target SLAs

| Endpoint Category | p50 | p95 | p99 | Error Rate |
|-------------------|-----|-----|-----|------------|
| Authentication | < 150ms | < 300ms | < 500ms | < 0.1% |
| Ticket CRUD | < 200ms | < 500ms | < 1000ms | < 0.5% |
| Knowledge Base | < 250ms | < 600ms | < 1000ms | < 0.1% |
| Analytics | < 400ms | < 800ms | < 1500ms | < 1% |
| AI Chat | < 1000ms | < 2000ms | < 3000ms | < 5% |

### Load Capacities

| Scenario | Concurrent Users | Request Rate | Notes |
|----------|------------------|--------------|-------|
| Normal Load | 50-100 | 50-100 req/s | Daily operations |
| Peak Load | 200-300 | 200-300 req/s | End of month, incidents |
| Stress Test | 500+ | 500+ req/s | Identify breaking point |

## 🔄 CI/CD Integration

### GitHub Actions

Add to `.github/workflows/load-test.yml`:

```yaml
name: Load Testing

on:
  schedule:
    - cron: '0 2 * * *'  # Daily at 2 AM
  workflow_dispatch:

jobs:
  load-test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      
      - name: Install k6
        run: |
          sudo gpg --no-default-keyring --keyring /usr/share/keyrings/k6-archive-keyring.gpg --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3415A3642D57D77C6C491D6AC1D69
          echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" | sudo tee /etc/apt/sources.list.d/k6.list
          sudo apt-get update
          sudo apt-get install k6
      
      - name: Run Load Tests
        run: |
          cd load-tests
          ./run-load-tests.sh all --base-url ${{ secrets.STAGING_URL }}
      
      - name: Upload Results
        uses: actions/upload-artifact@v3
        with:
          name: load-test-results
          path: load-tests/results/
```

### Prometheus/Grafana Integration

k6 can output metrics to Prometheus:

```bash
k6 run --out experimental-prometheus-rw auth-flow.js
```

## 🛠️ Advanced Usage

### Custom Scenarios

Edit `config.js` to create custom scenarios:

```javascript
scenarios: {
  custom_load: {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '5m', target: 100 },
      { duration: '10m', target: 100 },
      { duration: '5m', target: 0 },
    ],
  },
}
```

### Custom Thresholds

Add thresholds to test files:

```javascript
export const options = {
  thresholds: {
    'http_req_duration': ['p(95)<500'],
    'http_req_failed': ['rate<0.01'],
    'custom_metric': ['value>100'],
  },
};
```

### Environment Variables

Pass custom variables:

```bash
k6 run -e CUSTOM_VAR=value auth-flow.js
```

Access in test:

```javascript
const customVar = __ENV.CUSTOM_VAR;
```

## 📚 Resources

- [k6 Documentation](https://k6.io/docs/)
- [k6 Examples](https://k6.io/docs/examples/)
- [Performance Testing Best Practices](https://k6.io/blog/performance-testing-best-practices/)
- [FlowTicket API Documentation](../docs/api/API_DOCUMENTATION.md)

## 🤝 Contributing

When adding new tests:

1. Create test file in `load-tests/` directory
2. Follow naming convention: `{feature}-{type}.js`
3. Use config from `config.js`
4. Add thresholds and custom metrics
5. Include summary handler
6. Document in this README
7. Add to `run-load-tests.sh`

## 📝 License

MIT License - See LICENSE file for details
