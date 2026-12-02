# Load Testing Quick Reference Guide

## 🚀 Quick Commands

### Run Tests
```bash
cd load-tests

# Individual tests
./run-load-tests.sh auth       # Authentication (10 min)
./run-load-tests.sh tickets    # Tickets CRUD (16 min)
./run-load-tests.sh kb         # Knowledge Base (9 min)
./run-load-tests.sh ai         # AI Assistant (12 min)
./run-load-tests.sh analytics  # Analytics (9 min)

# All tests
./run-load-tests.sh all        # Complete suite (60 min)

# Custom URL
./run-load-tests.sh auth --base-url https://staging.yourdomain.com
```

### View Results
```bash
# Summary
cat results/auth-flow-summary.json

# Response times
cat results/tickets-crud-summary.json | jq '.metrics.http_req_duration.values'

# Error rate
cat results/tickets-crud-summary.json | jq '.metrics.http_req_failed.values.rate'

# Logs
tail -f results/test-run-*.log
```

## 📊 Performance Targets

| Endpoint | p50 | p95 | p99 | Error |
|----------|-----|-----|-----|-------|
| Auth | <150ms | <300ms | <500ms | <0.1% |
| Tickets | <200ms | <500ms | <1000ms | <0.5% |
| KB Search | <250ms | <600ms | <1000ms | <0.1% |
| Analytics | <400ms | <800ms | <1500ms | <1% |
| AI Chat | <1000ms | <2000ms | <3000ms | <5% |

## 🔧 Prerequisites

```bash
# Install k6 (macOS)
brew install k6

# Install k6 (Linux)
sudo apt-get install k6

# Start services
cd backend-ex
docker-compose up -d postgres redis meilisearch
pm2 start ecosystem.config.cjs

# Verify
curl http://localhost:3080/health
```

## 📈 Success Criteria

✅ **PASS**: All thresholds met, error rate < 1%  
⚠️ **WARNING**: Some thresholds exceeded by 10-20%  
❌ **FAIL**: Error rate > 2% or critical latency issues

## 🐛 Common Issues

**High Latency**:
- Check database indexes
- Enable Redis caching
- Review query plans

**Timeouts**:
- Increase service timeouts
- Add retry logic
- Check network connectivity

**Memory Issues**:
- Increase HPA limits
- Check for memory leaks
- Optimize query results

## 📝 NPM Scripts

```bash
npm run test:auth       # Auth test
npm run test:tickets    # Tickets test
npm run test:kb         # KB test
npm run test:ai         # AI test
npm run test:analytics  # Analytics test
npm run test:all        # All tests
npm run test:smoke      # Quick smoke test
npm run test:stress     # Stress test (300 VUs)
npm run clean           # Clean results
```

## 🔄 CI/CD

Load tests run automatically:
- ✅ Every commit to `main`
- ✅ Daily at 2 AM
- ✅ Manual trigger via GitHub Actions

## 📚 Documentation

- Full Guide: `load-tests/README.md`
- Implementation: `WEEK16_LOAD_TESTING_COMPLETE.md`
- Results: `load-tests/results/README.md`
