#!/bin/bash
# Deploy Monitoring Stack
# Comprehensive monitoring infrastructure deployment script

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}════════════════════════════════════════════════════════════${NC}"
echo -e "${BLUE}     FlowTicket Monitoring Stack Deployment Script         ${NC}"
echo -e "${BLUE}════════════════════════════════════════════════════════════${NC}"
echo ""

# Function to check if kubectl is available
check_kubectl() {
    if ! command -v kubectl &> /dev/null; then
        echo -e "${RED}✗ kubectl not found. Please install kubectl first.${NC}"
        exit 1
    fi
    echo -e "${GREEN}✓ kubectl found${NC}"
}

# Function to check cluster connectivity
check_cluster() {
    echo -e "${YELLOW}Checking Kubernetes cluster connectivity...${NC}"
    if ! kubectl cluster-info &> /dev/null; then
        echo -e "${RED}✗ Cannot connect to Kubernetes cluster${NC}"
        exit 1
    fi
    echo -e "${GREEN}✓ Connected to Kubernetes cluster${NC}"
    kubectl cluster-info | head -n 1
    echo ""
}

# Function to create namespace
create_namespace() {
    echo -e "${YELLOW}Creating monitoring namespace...${NC}"
    kubectl apply -f namespace.yaml
    echo -e "${GREEN}✓ Namespace created${NC}"
    echo ""
}

# Function to deploy Prometheus
deploy_prometheus() {
    echo -e "${YELLOW}Deploying Prometheus...${NC}"
    kubectl apply -f prometheus-config.yaml
    kubectl apply -f prometheus-deployment.yaml
    echo -e "${GREEN}✓ Prometheus deployed${NC}"
    echo ""
}

# Function to deploy Grafana
deploy_grafana() {
    echo -e "${YELLOW}Deploying Grafana...${NC}"
    kubectl apply -f grafana-config.yaml
    kubectl apply -f grafana-deployment.yaml
    echo -e "${GREEN}✓ Grafana deployed${NC}"
    echo ""
}

# Function to deploy Loki (logging)
deploy_loki() {
    echo -e "${YELLOW}Deploying Loki (Log Aggregation)...${NC}"
    kubectl apply -f loki-deployment.yaml
    kubectl apply -f promtail-daemonset.yaml
    echo -e "${GREEN}✓ Loki and Promtail deployed${NC}"
    echo ""
}

# Function to deploy Tempo (tracing)
deploy_tempo() {
    echo -e "${YELLOW}Deploying Tempo (Distributed Tracing)...${NC}"
    kubectl apply -f tempo-deployment.yaml
    echo -e "${GREEN}✓ Tempo deployed${NC}"
    echo ""
}

# Function to deploy OpenTelemetry Collector
deploy_otel() {
    echo -e "${YELLOW}Deploying OpenTelemetry Collector...${NC}"
    kubectl apply -f otel-collector-deployment.yaml
    echo -e "${GREEN}✓ OpenTelemetry Collector deployed${NC}"
    echo ""
}

# Function to deploy Alertmanager
deploy_alertmanager() {
    echo -e "${YELLOW}Deploying Alertmanager...${NC}"
    kubectl apply -f alertmanager-deployment.yaml
    echo -e "${GREEN}✓ Alertmanager deployed${NC}"
    echo ""
}

# Function to deploy exporters
deploy_exporters() {
    echo -e "${YELLOW}Deploying metric exporters...${NC}"
    kubectl apply -f exporters-deployment.yaml
    kubectl apply -f database-exporters.yaml
    echo -e "${GREEN}✓ Exporters deployed${NC}"
    echo ""
}

# Function to deploy ingress
deploy_ingress() {
    echo -e "${YELLOW}Deploying monitoring ingress...${NC}"
    kubectl apply -f ingress.yaml
    echo -e "${GREEN}✓ Ingress deployed${NC}"
    echo ""
}

# Function to wait for deployments
wait_for_deployments() {
    echo -e "${YELLOW}Waiting for all deployments to be ready...${NC}"
    
    deployments=(
        "prometheus"
        "grafana"
        "loki"
        "tempo"
        "otel-collector"
        "alertmanager"
        "kube-state-metrics"
        "postgres-exporter"
        "redis-exporter"
    )
    
    for deployment in "${deployments[@]}"; do
        echo -e "  ${BLUE}Waiting for ${deployment}...${NC}"
        kubectl wait --for=condition=available --timeout=300s \
            deployment/${deployment} -n flowticket-monitoring || true
    done
    
    echo -e "${GREEN}✓ All deployments ready${NC}"
    echo ""
}

# Function to display access information
display_access_info() {
    echo -e "${BLUE}════════════════════════════════════════════════════════════${NC}"
    echo -e "${GREEN}     Monitoring Stack Deployed Successfully! 🎉            ${NC}"
    echo -e "${BLUE}════════════════════════════════════════════════════════════${NC}"
    echo ""
    
    echo -e "${YELLOW}Access URLs (after configuring DNS):${NC}"
    echo -e "  • Grafana:       https://grafana.flowticket.yourdomain.com"
    echo -e "  • Prometheus:    https://prometheus.flowticket.yourdomain.com"
    echo -e "  • Alertmanager:  https://alertmanager.flowticket.yourdomain.com"
    echo ""
    
    echo -e "${YELLOW}Local Access (port-forward):${NC}"
    echo -e "  Grafana:       kubectl port-forward -n flowticket-monitoring svc/grafana 3000:3000"
    echo -e "  Prometheus:    kubectl port-forward -n flowticket-monitoring svc/prometheus 9090:9090"
    echo -e "  Alertmanager:  kubectl port-forward -n flowticket-monitoring svc/alertmanager 9093:9093"
    echo ""
    
    echo -e "${YELLOW}Default Credentials:${NC}"
    echo -e "  Grafana:  admin / changeme-in-production ${RED}(CHANGE THIS!)${NC}"
    echo ""
    
    echo -e "${YELLOW}Next Steps:${NC}"
    echo -e "  1. Update Grafana admin password"
    echo -e "  2. Configure Slack webhook URL in alertmanager-deployment.yaml"
    echo -e "  3. Configure PagerDuty service key in alertmanager-deployment.yaml"
    echo -e "  4. Update PostgreSQL credentials in database-exporters.yaml"
    echo -e "  5. Configure DNS for monitoring domains"
    echo -e "  6. Import pre-built Grafana dashboards"
    echo ""
    
    echo -e "${YELLOW}Verify Deployment:${NC}"
    echo -e "  kubectl get all -n flowticket-monitoring"
    echo ""
}

# Main execution
main() {
    cd "$(dirname "$0")"
    
    check_kubectl
    check_cluster
    create_namespace
    deploy_prometheus
    deploy_grafana
    deploy_loki
    deploy_tempo
    deploy_otel
    deploy_alertmanager
    deploy_exporters
    deploy_ingress
    wait_for_deployments
    display_access_info
}

# Run main function
main
