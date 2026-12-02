#!/bin/bash

# ==============================================================================
# FlowTicket Elastic Stack Setup Script
# ==============================================================================
# This script sets up the complete Elastic Stack for:
# - APM (Application Performance Monitoring)
# - Service Maps
# - SIEM (Security Information & Event Management)
# ==============================================================================

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}============================================${NC}"
echo -e "${BLUE}  FlowTicket Elastic Stack Setup${NC}"
echo -e "${BLUE}============================================${NC}"
echo ""

# Check prerequisites
echo -e "${YELLOW}Checking prerequisites...${NC}"

if ! command -v docker &> /dev/null; then
    echo -e "${RED}Docker is not installed. Please install Docker first.${NC}"
    exit 1
fi

if ! command -v docker-compose &> /dev/null && ! docker compose version &> /dev/null; then
    echo -e "${RED}Docker Compose is not installed. Please install Docker Compose first.${NC}"
    exit 1
fi

echo -e "${GREEN}✓ Docker and Docker Compose found${NC}"

# Create .env file if not exists
if [ ! -f ".env.elastic" ]; then
    echo -e "${YELLOW}Creating .env.elastic file from template...${NC}"
    cp .env.elastic.example .env.elastic
    echo -e "${GREEN}✓ Created .env.elastic${NC}"
else
    echo -e "${GREEN}✓ .env.elastic already exists${NC}"
fi

# Load environment variables
source .env.elastic

# Ensure Docker network exists
echo -e "${YELLOW}Ensuring Docker network exists...${NC}"
docker network create flowticket-network 2>/dev/null || true
echo -e "${GREEN}✓ Network ready${NC}"

# Set vm.max_map_count for Elasticsearch (required on Linux)
if [[ "$OSTYPE" == "linux-gnu"* ]]; then
    echo -e "${YELLOW}Setting vm.max_map_count for Elasticsearch...${NC}"
    sudo sysctl -w vm.max_map_count=262144 || true
fi

# Start Elastic Stack
echo ""
echo -e "${YELLOW}Starting Elastic Stack...${NC}"
echo -e "${YELLOW}This may take 2-5 minutes on first run...${NC}"
echo ""

docker-compose -f docker-compose.elastic.yml up -d

# Wait for Elasticsearch
echo -e "${YELLOW}Waiting for Elasticsearch to be ready...${NC}"
until curl -s -u elastic:${ELASTIC_PASSWORD} http://localhost:9200/_cluster/health | grep -q '"status":"green"\|"status":"yellow"'; do
    echo -n "."
    sleep 5
done
echo ""
echo -e "${GREEN}✓ Elasticsearch is ready${NC}"

# Wait for Kibana
echo -e "${YELLOW}Waiting for Kibana to be ready...${NC}"
until curl -s http://localhost:5601/api/status | grep -q 'available'; do
    echo -n "."
    sleep 5
done
echo ""
echo -e "${GREEN}✓ Kibana is ready${NC}"

# Wait for APM Server
echo -e "${YELLOW}Waiting for APM Server to be ready...${NC}"
until curl -s http://localhost:8200/ | grep -q 'ok'; do
    echo -n "."
    sleep 3
done
echo ""
echo -e "${GREEN}✓ APM Server is ready${NC}"

# Set up kibana_system user password
echo -e "${YELLOW}Setting up Kibana system user...${NC}"
curl -s -X POST -u elastic:${ELASTIC_PASSWORD} \
    -H "Content-Type: application/json" \
    http://localhost:9200/_security/user/kibana_system/_password \
    -d "{\"password\": \"${KIBANA_PASSWORD}\"}" > /dev/null
echo -e "${GREEN}✓ Kibana user configured${NC}"

# Import APM index patterns and dashboards
echo -e "${YELLOW}Setting up APM assets in Kibana...${NC}"
curl -s -X POST -u elastic:${ELASTIC_PASSWORD} \
    "http://localhost:5601/api/apm/settings/custom_links" \
    -H "kbn-xsrf: true" \
    -H "Content-Type: application/json" \
    -d '{}' > /dev/null 2>&1 || true

# Enable SIEM detection rules
echo -e "${YELLOW}Enabling SIEM features...${NC}"
curl -s -X POST -u elastic:${ELASTIC_PASSWORD} \
    "http://localhost:5601/api/detection_engine/rules/_bulk_action" \
    -H "kbn-xsrf: true" \
    -H "Content-Type: application/json" \
    -d '{"query": "", "action": "enable"}' > /dev/null 2>&1 || true

echo ""
echo -e "${GREEN}============================================${NC}"
echo -e "${GREEN}  Elastic Stack Setup Complete!${NC}"
echo -e "${GREEN}============================================${NC}"
echo ""
echo -e "Access URLs:"
echo -e "  ${BLUE}Kibana:${NC}      http://localhost:5601"
echo -e "  ${BLUE}APM:${NC}         http://localhost:5601/app/apm"
echo -e "  ${BLUE}Service Map:${NC} http://localhost:5601/app/apm/service-map"
echo -e "  ${BLUE}SIEM:${NC}        http://localhost:5601/app/security"
echo -e "  ${BLUE}Logs:${NC}        http://localhost:5601/app/logs"
echo ""
echo -e "Credentials:"
echo -e "  ${YELLOW}Username:${NC} elastic"
echo -e "  ${YELLOW}Password:${NC} ${ELASTIC_PASSWORD}"
echo ""
echo -e "APM Server:"
echo -e "  ${BLUE}URL:${NC}   http://localhost:8200"
echo -e "  ${BLUE}Token:${NC} ${APM_SECRET_TOKEN}"
echo ""
echo -e "${YELLOW}Next Steps:${NC}"
echo -e "1. Update ecosystem.config.cjs to use Elastic APM"
echo -e "2. Restart your services: pm2 restart all"
echo -e "3. Generate some traffic to see data in APM"
echo -e "4. Configure SIEM rules in Kibana > Security > Rules"
echo ""
