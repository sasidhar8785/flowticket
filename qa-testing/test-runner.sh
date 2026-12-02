#!/bin/bash

##############################################################################
# FlowTicket Comprehensive QA Test Runner
# 
# This script runs all QA tests and generates a comprehensive report
##############################################################################

set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Directories
QA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$QA_DIR")"
RESULTS_DIR="$QA_DIR/results"
LOGS_DIR="$QA_DIR/logs"

# Configuration
BASE_URL="${BASE_URL:-http://localhost:3080}"
TENANT_ID="${TENANT_ID:-10000000-0000-0000-0000-000000000001}"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)

# Test counters
TOTAL_TESTS=0
PASSED_TESTS=0
FAILED_TESTS=0
SKIPPED_TESTS=0

##############################################################################
# Helper Functions
##############################################################################

log_info() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

log_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

log_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

log_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

log_test() {
    echo -e "${BLUE}[TEST]${NC} $1"
}

# Create directories
mkdir -p "$RESULTS_DIR"
mkdir -p "$LOGS_DIR"

# Start test report
REPORT_FILE="$RESULTS_DIR/qa_report_${TIMESTAMP}.md"

cat > "$REPORT_FILE" << EOF
# FlowTicket QA Test Report
**Date**: $(date)
**Test Run ID**: $TIMESTAMP
**Base URL**: $BASE_URL
**Tenant ID**: $TENANT_ID

---

## Test Execution Summary

EOF

##############################################################################
# Pre-flight Checks
##############################################################################

log_info "Starting pre-flight checks..."

check_service() {
    local service_name=$1
    local port=$2
    
    if curl -s -f "http://localhost:${port}/health" > /dev/null 2>&1; then
        log_success "$service_name is running (port $port)"
        return 0
    else
        log_error "$service_name is NOT running (port $port)"
        return 1
    fi
}

log_info "Checking if all services are running..."

# Check critical services
SERVICES_OK=true

check_service "API Gateway" 3080 || SERVICES_OK=false
check_service "Auth Service" 3001 || SERVICES_OK=false
check_service "Ticket Service" 3002 || SERVICES_OK=false
check_service "Analytics Service" 3003 || SERVICES_OK=false

if [ "$SERVICES_OK" = false ]; then
    log_error "Not all critical services are running. Please start them first."
    echo ""
    echo "Run: cd backend-ex && pm2 start ecosystem.config.cjs"
    exit 1
fi

log_success "All critical services are running!"

# Check database
log_info "Checking database connection..."
if PGPASSWORD="${DB_PASSWORD:-}" psql -h "${DB_HOST:-localhost}" -p "${DB_PORT:-5432}" -U "${DB_USER:-postgres}" -d "${DB_NAME:-flowticket}" -c "SELECT 1;" > /dev/null 2>&1; then
    log_success "Database connection OK"
else
    log_error "Cannot connect to database"
    exit 1
fi

# Check Redis
log_info "Checking Redis connection..."
if redis-cli -p 6380 ping > /dev/null 2>&1; then
    log_success "Redis connection OK"
else
    log_error "Cannot connect to Redis"
    exit 1
fi

# Check MeiliSearch
log_info "Checking MeiliSearch..."
if curl -s "http://localhost:7700/health" > /dev/null 2>&1; then
    log_success "MeiliSearch is running"
else
    log_warning "MeiliSearch is not running (search features will fail)"
fi

##############################################################################
# Day 1: Core Features Testing
##############################################################################

log_info ""
log_info "========================================="
log_info "DAY 1: CORE FEATURES TESTING"
log_info "========================================="
log_info ""

cat >> "$REPORT_FILE" << EOF
## Day 1: Core Features Testing

**Focus**: Authentication, Tickets, Users
**Start Time**: $(date)

### Test Results

EOF

# We'll run the actual tests next
log_info "Executing Day 1 tests..."
node "$QA_DIR/day1-core-features.js" 2>&1 | tee "$LOGS_DIR/day1_${TIMESTAMP}.log"

# Capture exit code
DAY1_EXIT_CODE=${PIPESTATUS[0]}

if [ $DAY1_EXIT_CODE -eq 0 ]; then
    log_success "Day 1 tests completed successfully"
    cat >> "$REPORT_FILE" << EOF
**Status**: ✅ PASSED
**Exit Code**: 0

EOF
else
    log_error "Day 1 tests failed with exit code $DAY1_EXIT_CODE"
    cat >> "$REPORT_FILE" << EOF
**Status**: ❌ FAILED
**Exit Code**: $DAY1_EXIT_CODE

EOF
fi

##############################################################################
# Generate Final Report
##############################################################################

log_info ""
log_info "========================================="
log_info "GENERATING FINAL REPORT"
log_info "========================================="
log_info ""

cat >> "$REPORT_FILE" << EOF

---

## Overall Summary

**Total Tests**: $TOTAL_TESTS
**Passed**: $PASSED_TESTS ($(( PASSED_TESTS * 100 / TOTAL_TESTS ))%)
**Failed**: $FAILED_TESTS ($(( FAILED_TESTS * 100 / TOTAL_TESTS ))%)
**Skipped**: $SKIPPED_TESTS

**Test Duration**: X minutes
**Report Generated**: $(date)

---

## Production Readiness Assessment

Based on test results:

**Infrastructure**: 100% ✅
**Feature Functionality**: XX%
**Test Coverage**: XX%
**Bug-Free**: XX%
**Performance**: XX%

**OVERALL PRODUCTION READY**: XX%

---

## Recommendations

1. Fix all P0 bugs before production deployment
2. Address P1 bugs or create mitigation plans
3. Document known P2/P3 issues
4. Rerun failed tests after bug fixes
5. Conduct user acceptance testing (UAT)

---

## Sign-off

- [ ] QA Lead Approval
- [ ] Tech Lead Approval
- [ ] Product Owner Approval

---

**Report Location**: $REPORT_FILE
**Logs Location**: $LOGS_DIR/
**Timestamp**: $TIMESTAMP

EOF

log_success "QA report generated: $REPORT_FILE"

log_info ""
log_info "========================================="
log_info "QA TEST RUN COMPLETE"
log_info "========================================="
log_info ""
log_info "Results: $RESULTS_DIR/"
log_info "Logs: $LOGS_DIR/"
log_info "Report: $REPORT_FILE"
log_info ""

# Open report in default viewer (macOS)
if [[ "$OSTYPE" == "darwin"* ]]; then
    open "$REPORT_FILE"
fi

exit 0
