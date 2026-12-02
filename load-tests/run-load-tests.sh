#!/bin/bash

# Load Testing Suite Runner
# FlowTicket Performance Validation

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
BASE_URL="${BASE_URL:-http://localhost:3080}"
RESULTS_DIR="load-tests/results"
LOG_FILE="$RESULTS_DIR/test-run-$(date +%Y%m%d-%H%M%S).log"

# Test scenarios
declare -A TESTS=(
  ["smoke"]="Quick smoke test (1 minute, 1 VU)"
  ["auth"]="Authentication flow load test"
  ["tickets"]="Tickets CRUD operations"
  ["kb"]="Knowledge Base search"
  ["ai"]="AI Assistant and classification"
  ["analytics"]="Analytics and reporting"
  ["stress"]="Stress test (high load)"
  ["spike"]="Spike test (sudden traffic)"
  ["soak"]="Soak test (60 minutes)"
  ["all"]="Run all tests sequentially"
)

# Print banner
print_banner() {
  echo -e "${BLUE}"
  echo "╔════════════════════════════════════════╗"
  echo "║   FlowTicket Load Testing Suite       ║"
  echo "║   Performance Validation Tool          ║"
  echo "╚════════════════════════════════════════╝"
  echo -e "${NC}"
}

# Print usage
print_usage() {
  echo "Usage: ./run-load-tests.sh [test-name] [options]"
  echo ""
  echo "Available tests:"
  for test in "${!TESTS[@]}"; do
    printf "  %-12s - %s\n" "$test" "${TESTS[$test]}"
  done
  echo ""
  echo "Options:"
  echo "  --base-url URL    Base URL for testing (default: http://localhost:3080)"
  echo "  --dry-run         Show what would be executed without running tests"
  echo "  --help            Show this help message"
  echo ""
  echo "Examples:"
  echo "  ./run-load-tests.sh smoke"
  echo "  ./run-load-tests.sh auth --base-url https://staging.yourdomain.com"
  echo "  ./run-load-tests.sh all"
}

# Check prerequisites
check_prerequisites() {
  echo -e "${YELLOW}Checking prerequisites...${NC}"
  
  # Check if k6 is installed
  if ! command -v k6 &> /dev/null; then
    echo -e "${RED}Error: k6 is not installed${NC}"
    echo "Install k6 from: https://k6.io/docs/getting-started/installation/"
    echo ""
    echo "macOS: brew install k6"
    echo "Linux: sudo apt-get install k6"
    exit 1
  fi
  
  echo -e "${GREEN}✓ k6 installed: $(k6 version)${NC}"
  
  # Check if services are running
  echo -e "${YELLOW}Checking if FlowTicket services are running...${NC}"
  if curl -s -f -o /dev/null "$BASE_URL/health"; then
    echo -e "${GREEN}✓ Services are running at $BASE_URL${NC}"
  else
    echo -e "${RED}Warning: Cannot reach services at $BASE_URL${NC}"
    echo "Make sure FlowTicket is running before executing load tests"
    read -p "Continue anyway? (y/N) " -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Yy]$ ]]; then
      exit 1
    fi
  fi
  
  # Create results directory
  mkdir -p "$RESULTS_DIR"
  echo -e "${GREEN}✓ Results directory created: $RESULTS_DIR${NC}"
  echo ""
}

# Run a single test
run_test() {
  local test_name=$1
  local test_file="load-tests/${test_name}.js"
  
  if [ ! -f "$test_file" ]; then
    echo -e "${RED}Error: Test file not found: $test_file${NC}"
    return 1
  fi
  
  echo -e "${BLUE}========================================${NC}"
  echo -e "${BLUE}Running: ${test_name} test${NC}"
  echo -e "${BLUE}========================================${NC}"
  echo ""
  
  # Run k6 test
  if k6 run \
    --out json="$RESULTS_DIR/${test_name}-results.json" \
    -e BASE_URL="$BASE_URL" \
    "$test_file" | tee -a "$LOG_FILE"; then
    echo -e "${GREEN}✓ ${test_name} test completed successfully${NC}"
    return 0
  else
    echo -e "${RED}✗ ${test_name} test failed${NC}"
    return 1
  fi
}

# Run all tests
run_all_tests() {
  local failed_tests=()
  
  echo -e "${BLUE}Running all load tests...${NC}"
  echo ""
  
  # Run tests in order
  local test_order=("auth" "tickets" "kb" "analytics" "ai")
  
  for test in "${test_order[@]}"; do
    if run_test "$test-flow" 2>/dev/null || run_test "$test" 2>/dev/null; then
      echo ""
      sleep 5  # Brief pause between tests
    else
      failed_tests+=("$test")
    fi
  done
  
  # Print summary
  echo ""
  echo -e "${BLUE}========================================${NC}"
  echo -e "${BLUE}All Tests Complete${NC}"
  echo -e "${BLUE}========================================${NC}"
  echo ""
  
  if [ ${#failed_tests[@]} -eq 0 ]; then
    echo -e "${GREEN}✓ All tests passed!${NC}"
    return 0
  else
    echo -e "${RED}✗ ${#failed_tests[@]} test(s) failed:${NC}"
    for test in "${failed_tests[@]}"; do
      echo -e "${RED}  - $test${NC}"
    done
    return 1
  fi
}

# Generate HTML report
generate_report() {
  echo ""
  echo -e "${YELLOW}Generating HTML report...${NC}"
  
  if [ -f "$RESULTS_DIR/auth-flow-results.json" ]; then
    # Note: k6 HTML report generation requires additional tool
    echo "To generate HTML reports, install k6-reporter:"
    echo "  npm install -g k6-reporter"
    echo "  k6-reporter $RESULTS_DIR/auth-flow-results.json"
  fi
}

# Main script
main() {
  print_banner
  
  # Parse arguments
  local test_name=""
  local dry_run=false
  
  while [[ $# -gt 0 ]]; do
    case $1 in
      --base-url)
        BASE_URL="$2"
        shift 2
        ;;
      --dry-run)
        dry_run=true
        shift
        ;;
      --help)
        print_usage
        exit 0
        ;;
      *)
        test_name="$1"
        shift
        ;;
    esac
  done
  
  # If no test specified, show usage
  if [ -z "$test_name" ]; then
    print_usage
    exit 1
  fi
  
  # Validate test name
  if [ "$test_name" != "all" ] && [ -z "${TESTS[$test_name]}" ]; then
    echo -e "${RED}Error: Unknown test: $test_name${NC}"
    echo ""
    print_usage
    exit 1
  fi
  
  # Dry run
  if [ "$dry_run" = true ]; then
    echo "Dry run mode - would execute:"
    echo "  Test: $test_name"
    echo "  Base URL: $BASE_URL"
    echo "  Results: $RESULTS_DIR"
    exit 0
  fi
  
  # Check prerequisites
  check_prerequisites
  
  # Run tests
  echo "Starting load tests at $(date)" | tee "$LOG_FILE"
  echo "Base URL: $BASE_URL" | tee -a "$LOG_FILE"
  echo "" | tee -a "$LOG_FILE"
  
  local exit_code=0
  
  if [ "$test_name" = "all" ]; then
    run_all_tests || exit_code=$?
  else
    # Map test names to file names
    case $test_name in
      smoke)
        run_test "config" || exit_code=$?
        ;;
      auth)
        run_test "auth-flow" || exit_code=$?
        ;;
      tickets)
        run_test "tickets-crud" || exit_code=$?
        ;;
      kb)
        run_test "kb-search" || exit_code=$?
        ;;
      ai)
        run_test "ai-assistant" || exit_code=$?
        ;;
      analytics)
        run_test "analytics" || exit_code=$?
        ;;
      *)
        run_test "$test_name" || exit_code=$?
        ;;
    esac
  fi
  
  # Generate report
  generate_report
  
  echo ""
  echo "Tests completed at $(date)" | tee -a "$LOG_FILE"
  echo "Full log: $LOG_FILE"
  echo ""
  
  if [ $exit_code -eq 0 ]; then
    echo -e "${GREEN}✓ Load testing completed successfully!${NC}"
  else
    echo -e "${RED}✗ Some tests failed. Check logs for details.${NC}"
  fi
  
  exit $exit_code
}

# Run main function
main "$@"
