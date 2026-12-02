#!/bin/bash

# Flow Ticket Verse - Setup Validation Script
# Validates that all components are properly installed and configured

echo "🔍 Flow Ticket Verse - Setup Validation"
echo "======================================="

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

# Counters
PASSED=0
FAILED=0

# Function to check status
check_status() {
    local name=$1
    local command=$2
    local expected=$3
    
    echo -e "\n${BLUE}Checking: $name${NC}"
    
    result=$(eval "$command" 2>/dev/null)
    exit_code=$?
    
    if [ $exit_code -eq 0 ]; then
        if [ -n "$expected" ] && [[ "$result" == *"$expected"* ]]; then
            echo -e "${GREEN}✅ $name: OK${NC}"
            if [ -n "$result" ]; then
                echo -e "${BLUE}   $result${NC}"
            fi
            ((PASSED++))
        elif [ -z "$expected" ]; then
            echo -e "${GREEN}✅ $name: OK${NC}"
            if [ -n "$result" ]; then
                echo -e "${BLUE}   $result${NC}"
            fi
            ((PASSED++))
        else
            echo -e "${RED}❌ $name: Unexpected result${NC}"
            echo -e "${RED}   Got: $result${NC}"
            echo -e "${RED}   Expected: $expected${NC}"
            ((FAILED++))
        fi
    else
        echo -e "${RED}❌ $name: Not available or failed${NC}"
        ((FAILED++))
    fi
}

# Function to check service status
check_service() {
    local name=$1
    local url=$2
    local timeout=${3:-5}
    
    echo -e "\n${BLUE}Checking Service: $name${NC}"
    echo "URL: $url"
    
    response=$(curl -s -w "%{http_code}" -m $timeout "$url" 2>/dev/null)
    http_code="${response: -3}"
    
    if [ "$http_code" -eq 200 ]; then
        echo -e "${GREEN}✅ $name: Running (HTTP $http_code)${NC}"
        ((PASSED++))
    elif [ "$http_code" -eq 404 ]; then
        echo -e "${YELLOW}⚠️  $name: Running but endpoint not found (HTTP $http_code)${NC}"
        ((PASSED++))
    else
        echo -e "${RED}❌ $name: Not responding (HTTP: $http_code)${NC}"
        ((FAILED++))
    fi
}

# Function to check Docker container
check_docker_container() {
    local name=$1
    local container_name=$2
    
    echo -e "\n${BLUE}Checking Docker Container: $name${NC}"
    
    status=$(docker ps --filter "name=$container_name" --format "{{.Status}}" 2>/dev/null)
    
    if [ -n "$status" ]; then
        if [[ "$status" == *"Up"* ]]; then
            echo -e "${GREEN}✅ $name: Running${NC}"
            echo -e "${BLUE}   Status: $status${NC}"
            ((PASSED++))
        else
            echo -e "${RED}❌ $name: Not running${NC}"
            echo -e "${RED}   Status: $status${NC}"
            ((FAILED++))
        fi
    else
        echo -e "${RED}❌ $name: Container not found${NC}"
        ((FAILED++))
    fi
}

echo -e "${YELLOW}🔧 Checking Prerequisites${NC}"
echo "============================"

# Check Node.js
check_status "Node.js" "node --version" "v18"

# Check npm
check_status "npm" "npm --version"

# Check Docker
check_status "Docker" "docker --version" "Docker"

# Check Docker Compose
check_status "Docker Compose" "docker-compose --version" "compose"

# Check PM2
check_status "PM2" "pm2 --version"

echo -e "\n${YELLOW}🐳 Checking Docker Containers${NC}"
echo "================================"

# Check PostgreSQL
check_docker_container "PostgreSQL" "flowticket-postgres"

# Check Redis
check_docker_container "Redis" "flowticket-redis"

# Check Adminer
check_docker_container "Adminer" "flowticket-adminer"

echo -e "\n${YELLOW}🗄️  Checking Database Connectivity${NC}"
echo "====================================="

# Test PostgreSQL connection
echo -e "\n${BLUE}Testing PostgreSQL Connection${NC}"
pg_test=$(docker exec flowticket-postgres pg_isready -U flowticket -d flowticket 2>/dev/null)
if [ $? -eq 0 ]; then
    echo -e "${GREEN}✅ PostgreSQL: Connected${NC}"
    
    # Check if tables exist
    table_count=$(docker exec flowticket-postgres psql -U flowticket -d flowticket -t -c "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public';" 2>/dev/null | tr -d ' ')
    if [ "$table_count" -gt 0 ]; then
        echo -e "${GREEN}✅ Database Tables: $table_count tables found${NC}"
        ((PASSED++))
    else
        echo -e "${RED}❌ Database Tables: No tables found${NC}"
        ((FAILED++))
    fi
    ((PASSED++))
else
    echo -e "${RED}❌ PostgreSQL: Connection failed${NC}"
    ((FAILED++))
fi

# Test Redis connection
echo -e "\n${BLUE}Testing Redis Connection${NC}"
redis_test=$(docker exec flowticket-redis redis-cli -a "$REDIS_PASSWORD" ping 2>/dev/null)
if [[ "$redis_test" == *"PONG"* ]]; then
    echo -e "${GREEN}✅ Redis: Connected${NC}"
    
    # Check Redis memory usage
    memory_info=$(docker exec flowticket-redis redis-cli -a "$REDIS_PASSWORD" INFO memory 2>/dev/null | grep used_memory_human)
    if [ -n "$memory_info" ]; then
        echo -e "${BLUE}   $memory_info${NC}"
    fi
    ((PASSED++))
else
    echo -e "${RED}❌ Redis: Connection failed${NC}"
    ((FAILED++))
fi

echo -e "\n${YELLOW}🚀 Checking Backend Services${NC}"
echo "=============================="

# Check PM2 processes
echo -e "\n${BLUE}Checking PM2 Services${NC}"
pm2_list=$(pm2 jlist 2>/dev/null)
if [ $? -eq 0 ]; then
    service_count=$(echo "$pm2_list" | jq length 2>/dev/null)
    if [ "$service_count" -gt 0 ]; then
        echo -e "${GREEN}✅ PM2 Services: $service_count services found${NC}"
        
        # List running services
        echo "$pm2_list" | jq -r '.[] | "   \(.name): \(.pm2_env.status)"' 2>/dev/null | while read line; do
            if [[ "$line" == *"online"* ]]; then
                echo -e "${GREEN}✅ $line${NC}"
            else
                echo -e "${RED}❌ $line${NC}"
            fi
        done
        ((PASSED++))
    else
        echo -e "${RED}❌ PM2 Services: No services running${NC}"
        ((FAILED++))
    fi
else
    echo -e "${RED}❌ PM2: Not available or no processes${NC}"
    ((FAILED++))
fi

# Test service endpoints
check_service "Analytics Service" "http://localhost:3003/health"
check_service "API Gateway" "http://localhost:3080/health"
check_service "User Service" "http://localhost:3004/health"
check_service "Ticket Service" "http://localhost:3002/health"
check_service "Tenant Service" "http://localhost:3005/health"

echo -e "\n${YELLOW}📊 Checking Analytics Pro Functionality${NC}"
echo "========================================="

# Test Analytics Pro endpoints
check_service "Analytics Dashboard" "http://localhost:3003/pro/dashboard?tenantId=10000000-0000-0000-0000-000000000001&period=30d"
check_service "Cache Status" "http://localhost:3003/cache/status"

echo -e "\n${YELLOW}🌐 Checking Frontend${NC}"
echo "===================="

# Check if frontend is running
frontend_check=$(curl -s -w "%{http_code}" -m 5 "http://localhost:8081" 2>/dev/null)
frontend_code="${frontend_check: -3}"

if [ "$frontend_code" -eq 200 ]; then
    echo -e "${GREEN}✅ Frontend: Running on http://localhost:8081${NC}"
    ((PASSED++))
else
    echo -e "${YELLOW}⚠️  Frontend: Not running (start with 'npm run dev')${NC}"
    echo -e "${BLUE}   Expected URL: http://localhost:8081${NC}"
fi

echo -e "\n${YELLOW}📁 Checking Project Structure${NC}"
echo "==============================="

# Check key files
key_files=(
    "package.json"
    "backend-ex/.env"
    "backend-ex/docker-compose.yml"
    "backend-ex/start-microservices.sh"
    "docs/DEVELOPMENT.md"
    "README.md"
)

for file in "${key_files[@]}"; do
    if [ -f "$file" ]; then
        echo -e "${GREEN}✅ $file: Present${NC}"
        ((PASSED++))
    else
        echo -e "${RED}❌ $file: Missing${NC}"
        ((FAILED++))
    fi
done

echo -e "\n${YELLOW}🔧 Configuration Validation${NC}"
echo "============================="

# Check .env file
if [ -f "backend-ex/.env" ]; then
    echo -e "\n${BLUE}Checking .env Configuration${NC}"
    
    # Check key environment variables
    env_vars=("DB_HOST" "DB_PASSWORD" "REDIS_HOST" "REDIS_PASSWORD" "JWT_SECRET")
    
    for var in "${env_vars[@]}"; do
        value=$(grep "^$var=" backend-ex/.env 2>/dev/null | cut -d'=' -f2)
        if [ -n "$value" ] && [ "$value" != "" ]; then
            echo -e "${GREEN}✅ $var: Configured${NC}"
            ((PASSED++))
        else
            echo -e "${RED}❌ $var: Missing or empty${NC}"
            ((FAILED++))
        fi
    done
fi

echo -e "\n${YELLOW}📋 Validation Summary${NC}"
echo "====================="

total=$((PASSED + FAILED))
success_rate=$((PASSED * 100 / total))

echo -e "${GREEN}✅ Passed: $PASSED${NC}"
echo -e "${RED}❌ Failed: $FAILED${NC}"
echo -e "${BLUE}📊 Success Rate: $success_rate%${NC}"

if [ $FAILED -eq 0 ]; then
    echo -e "\n${GREEN}🎉 All checks passed! Your setup is ready.${NC}"
    echo -e "${BLUE}🚀 You can start developing with confidence!${NC}"
    exit 0
elif [ $success_rate -ge 80 ]; then
    echo -e "\n${YELLOW}⚠️  Most checks passed. Review failed items above.${NC}"
    echo -e "${BLUE}📚 Check docs/DEVELOPMENT.md for troubleshooting.${NC}"
    exit 1
else
    echo -e "\n${RED}❌ Several issues found. Please fix them before proceeding.${NC}"
    echo -e "${BLUE}📚 Check docs/DEVELOPMENT.md for setup instructions.${NC}"
    exit 2
fi
