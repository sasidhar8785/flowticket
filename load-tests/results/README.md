# Load Testing Results

This directory contains the results from k6 load tests.

## Directory Structure

```
results/
├── auth-flow-summary.json          # Authentication flow test results
├── tickets-crud-summary.json       # Ticket CRUD operations results
├── kb-search-summary.json          # Knowledge base search results
├── ai-assistant-summary.json       # AI assistant performance results
├── analytics-summary.json          # Analytics dashboard results
├── *-results.json                  # Raw k6 JSON output
└── test-run-*.log                  # Test execution logs
```

## Result Files

Each test generates two types of files:

1. **Summary JSON** (`*-summary.json`) - Human-readable summary with:
   - Success rates
   - Response time percentiles (p50, p95, p99)
   - Endpoint-specific metrics
   - Custom metrics (e.g., AI cost, search result count)

2. **Raw Results** (`*-results.json`) - Complete k6 JSON output for detailed analysis

## Analyzing Results

### View Summary
```bash
cat results/auth-flow-summary.json
```

### Check Response Times
```bash
cat results/tickets-crud-summary.json | jq '.metrics.http_req_duration.values'
```

### Compare Test Runs
```bash
# Compare p95 latency between runs
cat results/auth-flow-summary.json | jq '.metrics.http_req_duration.values["p(95)"]'
```

### Generate HTML Report
```bash
# Install k6-reporter
npm install -g k6-reporter

# Generate HTML
k6-reporter results/auth-flow-results.json --output results/auth-flow-report.html
```

## Performance Baselines

Target SLAs for FlowTicket:

| Metric | Target | Critical |
|--------|--------|----------|
| p50 latency | < 200ms | < 300ms |
| p95 latency | < 500ms | < 1000ms |
| p99 latency | < 1000ms | < 2000ms |
| Error rate | < 0.1% | < 1% |
| AI chat p95 | < 2000ms | < 3000ms |

## Retention Policy

- Keep last 30 days of results
- Archive monthly summaries
- Delete raw JSON after 7 days (large files)
