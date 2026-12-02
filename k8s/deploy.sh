#!/bin/bash

# Complete deployment script for FlowTicket to Kubernetes
# This script deploys the entire stack in the correct order

set -e

NAMESPACE="flowticket"
REGISTRY="your-registry.azurecr.io"  # Change to your container registry

echo "🚀 FlowTicket Kubernetes Deployment Script"
echo "==========================================="
echo ""

# Check if kubectl is available
if ! command -v kubectl &> /dev/null; then
    echo "❌ kubectl not found. Please install kubectl first."
    exit 1
fi

# Check if cluster is accessible
if ! kubectl cluster-info &> /dev/null; then
    echo "❌ Cannot connect to Kubernetes cluster. Please check your kubeconfig."
    exit 1
fi

echo "✅ Kubernetes cluster is accessible"
echo ""

# Function to wait for resources
wait_for_pods() {
    local label=$1
    local timeout=${2:-300}
    echo "⏳ Waiting for pods with label $label to be ready..."
    kubectl wait --for=condition=ready pod -l "$label" -n "$NAMESPACE" --timeout="${timeout}s" || true
}

# Step 1: Create namespace
echo "📦 Step 1: Creating namespace..."
kubectl apply -f k8s/base/namespace.yaml
echo "✅ Namespace created"
echo ""

# Step 2: Create ConfigMaps
echo "⚙️  Step 2: Creating ConfigMaps..."
kubectl apply -f k8s/base/configmaps/
echo "✅ ConfigMaps created"
echo ""

# Step 3: Create Secrets
echo "🔐 Step 3: Creating Secrets..."
echo "⚠️  WARNING: Using template secrets. In production, use real secrets!"
echo "   Generate real secrets with: kubectl create secret generic ..."
kubectl apply -f k8s/base/secrets/
echo "✅ Secrets created"
echo ""

# Step 4: Deploy infrastructure (databases, cache, search)
echo "🗄️  Step 4: Deploying infrastructure..."
kubectl apply -f k8s/infrastructure/postgres-statefulset.yaml
kubectl apply -f k8s/infrastructure/redis-statefulset.yaml
kubectl apply -f k8s/infrastructure/meilisearch-statefulset.yaml
echo "⏳ Waiting for infrastructure to be ready (this may take a few minutes)..."
wait_for_pods "app=postgres" 180
wait_for_pods "app=redis" 120
wait_for_pods "app=meilisearch" 120
echo "✅ Infrastructure deployed"
echo ""

# Step 5: Deploy API Gateway
echo "🚪 Step 5: Deploying API Gateway..."
kubectl apply -f k8s/services/api-gateway-deployment.yaml
wait_for_pods "app=api-gateway" 120
echo "✅ API Gateway deployed"
echo ""

# Step 6: Deploy all microservices
echo "🔧 Step 6: Deploying microservices..."
for file in k8s/services/*-deployment.yaml; do
    if [[ "$file" != *"api-gateway"* ]]; then
        echo "   Deploying $(basename $file)..."
        kubectl apply -f "$file"
    fi
done
echo "⏳ Waiting for microservices to be ready..."
sleep 30  # Give services time to start
echo "✅ Microservices deployed"
echo ""

# Step 7: Deploy Ingress
echo "🌐 Step 7: Deploying Ingress..."
echo "⚠️  Note: Make sure NGINX Ingress Controller is installed:"
echo "   kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/controller-v1.8.1/deploy/static/provider/cloud/deploy.yaml"
kubectl apply -f k8s/infrastructure/ingress.yaml
echo "✅ Ingress deployed"
echo ""

# Step 8: Verify deployment
echo "🔍 Step 8: Verifying deployment..."
echo ""
echo "Namespace status:"
kubectl get all -n "$NAMESPACE"
echo ""
echo "Pod status:"
kubectl get pods -n "$NAMESPACE" -o wide
echo ""
echo "Service status:"
kubectl get svc -n "$NAMESPACE"
echo ""
echo "Ingress status:"
kubectl get ingress -n "$NAMESPACE"
echo ""

# Step 9: Check for any issues
echo "🏥 Step 9: Health check..."
failed_pods=$(kubectl get pods -n "$NAMESPACE" --field-selector=status.phase!=Running,status.phase!=Succeeded -o json | jq -r '.items | length')
if [ "$failed_pods" -gt 0 ]; then
    echo "⚠️  Warning: $failed_pods pod(s) are not in Running state"
    echo "Check logs with: kubectl logs <pod-name> -n $NAMESPACE"
else
    echo "✅ All pods are running successfully!"
fi
echo ""

# Step 10: Get access information
echo "🎉 Deployment Complete!"
echo "======================="
echo ""
echo "📝 Next steps:"
echo "1. Update DNS records to point to your ingress IP:"
kubectl get svc -n ingress-nginx ingress-nginx-controller 2>/dev/null | grep LoadBalancer || echo "   (Install NGINX Ingress Controller first)"
echo ""
echo "2. Verify API Gateway is accessible:"
echo "   kubectl port-forward -n $NAMESPACE svc/api-gateway 3080:3080"
echo "   curl http://localhost:3080/health"
echo ""
echo "3. Check logs of any service:"
echo "   kubectl logs -f -n $NAMESPACE deployment/auth-service"
echo ""
echo "4. Scale services if needed:"
echo "   kubectl scale deployment/auth-service -n $NAMESPACE --replicas=5"
echo ""
echo "5. Monitor with:"
echo "   kubectl top pods -n $NAMESPACE"
echo "   kubectl get hpa -n $NAMESPACE"
echo ""
echo "🔐 Security reminders:"
echo "- Replace all template secrets with real secrets"
echo "- Update Ingress domain names"
echo "- Configure TLS certificates"
echo "- Review resource limits"
echo ""
