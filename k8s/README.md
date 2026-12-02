# FlowTicket Kubernetes Deployment Guide

This directory contains all Kubernetes manifests for deploying FlowTicket to a production Kubernetes cluster.

## 📁 Directory Structure

```
k8s/
├── base/
│   ├── namespace.yaml              # Namespace, ResourceQuota, LimitRange
│   ├── configmaps/
│   │   └── app-config.yaml         # Application configuration
│   └── secrets/
│       └── database-secret.yaml    # Secrets (template - replace in production)
├── infrastructure/
│   ├── postgres-statefulset.yaml   # PostgreSQL database
│   ├── redis-statefulset.yaml      # Redis cache
│   ├── meilisearch-statefulset.yaml# MeiliSearch
│   └── ingress.yaml                # NGINX Ingress + TLS
├── services/
│   ├── api-gateway-deployment.yaml
│   ├── auth-service-deployment.yaml
│   ├── ticket-service-deployment.yaml
│   └── ... (24 more services)
├── deploy.sh                       # Complete deployment script
└── generate-service-manifests.sh   # Script to generate service manifests
```

## 🚀 Quick Start

### Prerequisites

1. **Kubernetes Cluster** (1.24+)
   - Minimum 3 nodes, 8 CPU, 16GB RAM
   - Storage class configured for persistent volumes

2. **kubectl** configured with cluster access

3. **Container Registry** (Docker Hub, AWS ECR, Azure ACR, GCR)
   ```bash
   export REGISTRY="your-registry.azurecr.io"
   ```

4. **NGINX Ingress Controller**
   ```bash
   kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/controller-v1.8.1/deploy/static/provider/cloud/deploy.yaml
   ```

5. **cert-manager** (for TLS certificates)
   ```bash
   kubectl apply -f https://github.com/cert-manager/cert-manager/releases/download/v1.13.0/cert-manager.yaml
   ```

### Deployment Steps

#### 1. Build and Push Docker Images

```bash
# Navigate to backend directory
cd backend-ex

# Build all images
./scripts/build-all-images.sh

# Tag images for your registry
for service in auth-service ticket-service analytics-service ...; do
  docker tag flowticket/$service:latest $REGISTRY/flowticket/$service:latest
  docker push $REGISTRY/flowticket/$service:latest
done
```

#### 2. Update Configuration

Edit `k8s/base/configmaps/app-config.yaml`:
- Update service URLs if needed
- Configure feature flags

Edit `k8s/infrastructure/ingress.yaml`:
- Replace `flowticket.yourdomain.com` with your domain
- Update email for Let's Encrypt

#### 3. Create Real Secrets

**DO NOT use template secrets in production!**

```bash
# Database secrets
kubectl create secret generic flowticket-database-secret \
  --from-literal=DB_USER=flowticket \
  --from-literal=DB_PASSWORD=$(openssl rand -base64 32) \
  --namespace=flowticket

# Redis secret
kubectl create secret generic flowticket-redis-secret \
  --from-literal=REDIS_PASSWORD=$(openssl rand -base64 32) \
  --namespace=flowticket

# JWT secrets
kubectl create secret generic flowticket-jwt-secret \
  --from-literal=JWT_SECRET=$(openssl rand -base64 64) \
  --from-literal=JWT_REFRESH_SECRET=$(openssl rand -base64 64) \
  --namespace=flowticket

# MeiliSearch secret
kubectl create secret generic flowticket-meili-secret \
  --from-literal=MEILI_MASTER_KEY=$(openssl rand -base64 32) \
  --namespace=flowticket

# AI API keys (if using AI features)
kubectl create secret generic flowticket-ai-secret \
  --from-literal=OPENAI_API_KEY=sk-... \
  --from-literal=ANTHROPIC_API_KEY=sk-ant-... \
  --from-literal=PINECONE_API_KEY=... \
  --from-literal=PINECONE_ENVIRONMENT=us-east-1-aws \
  --namespace=flowticket
```

#### 4. Deploy Everything

```bash
# Run the deployment script
chmod +x k8s/deploy.sh
./k8s/deploy.sh
```

Or deploy manually step-by-step:

```bash
# 1. Create namespace
kubectl apply -f k8s/base/namespace.yaml

# 2. Create ConfigMaps
kubectl apply -f k8s/base/configmaps/

# 3. Infrastructure (databases, cache, search)
kubectl apply -f k8s/infrastructure/postgres-statefulset.yaml
kubectl apply -f k8s/infrastructure/redis-statefulset.yaml
kubectl apply -f k8s/infrastructure/meilisearch-statefulset.yaml

# Wait for infrastructure to be ready
kubectl wait --for=condition=ready pod -l app=postgres -n flowticket --timeout=300s

# 4. API Gateway
kubectl apply -f k8s/services/api-gateway-deployment.yaml

# 5. All microservices
kubectl apply -f k8s/services/

# 6. Ingress
kubectl apply -f k8s/infrastructure/ingress.yaml
```

#### 5. Verify Deployment

```bash
# Check all pods
kubectl get pods -n flowticket

# Check services
kubectl get svc -n flowticket

# Check ingress
kubectl get ingress -n flowticket

# Check HPA (auto-scaling)
kubectl get hpa -n flowticket

# View logs
kubectl logs -f deployment/api-gateway -n flowticket
```

## 🔧 Configuration

### Resource Limits

Default resource allocation per service:

| Service Type | CPU Request | CPU Limit | Memory Request | Memory Limit | Replicas |
|--------------|-------------|-----------|----------------|--------------|----------|
| Small | 250m | 500m | 256Mi | 512Mi | 2-5 |
| Medium | 500m | 1000m | 512Mi | 1Gi | 2-8 |
| Large | 1000m | 2000m | 1Gi | 2Gi | 2-10 |

Adjust in service deployment files as needed.

### Auto-Scaling (HPA)

All services have HorizontalPodAutoscalers configured:
- CPU threshold: 70%
- Memory threshold: 80%
- Min replicas: 2
- Max replicas: 5-10 (depends on service)

### Persistent Storage

StatefulSets use PersistentVolumeClaims:
- PostgreSQL: 20Gi
- Redis: 5Gi
- MeiliSearch: 10Gi

Ensure your cluster has a default storage class or specify one.

## 🏥 Health Checks

All services expose `/health` endpoint:
- Liveness probe: Check if service is alive (restart if fails)
- Readiness probe: Check if service is ready to receive traffic

## 🌐 Accessing Services

### External Access (via Ingress)

```
https://flowticket.yourdomain.com      → Frontend
https://api.flowticket.yourdomain.com  → API Gateway
```

### Internal Access (within cluster)

```
http://api-gateway.flowticket.svc.cluster.local:3080
http://auth-service.flowticket.svc.cluster.local:3001
http://ticket-service.flowticket.svc.cluster.local:3002
...
```

### Port Forwarding (for testing)

```bash
# API Gateway
kubectl port-forward -n flowticket svc/api-gateway 3080:3080

# PostgreSQL
kubectl port-forward -n flowticket svc/postgres-service 5432:5432

# Redis
kubectl port-forward -n flowticket svc/redis-service 6379:6379
```

## 📊 Monitoring

### View Pod Status

```bash
kubectl get pods -n flowticket -w
```

### View Resource Usage

```bash
kubectl top pods -n flowticket
kubectl top nodes
```

### View Events

```bash
kubectl get events -n flowticket --sort-by='.lastTimestamp'
```

### View Logs

```bash
# Single service
kubectl logs -f deployment/auth-service -n flowticket

# All services (requires stern)
stern -n flowticket .

# Specific pod
kubectl logs -f <pod-name> -n flowticket
```

## 🔄 Updates & Rollbacks

### Rolling Update

```bash
# Update image
kubectl set image deployment/auth-service \
  auth-service=$REGISTRY/flowticket/auth-service:v2.0.0 \
  -n flowticket

# Check rollout status
kubectl rollout status deployment/auth-service -n flowticket
```

### Rollback

```bash
# Rollback to previous version
kubectl rollout undo deployment/auth-service -n flowticket

# Rollback to specific revision
kubectl rollout undo deployment/auth-service --to-revision=2 -n flowticket

# View rollout history
kubectl rollout history deployment/auth-service -n flowticket
```

## 🛡️ Security Best Practices

1. **Use Real Secrets**: Never use template secrets in production
2. **Network Policies**: Implement network policies to restrict pod-to-pod communication
3. **RBAC**: Configure proper role-based access control
4. **Pod Security Standards**: Enable pod security admission
5. **Image Scanning**: Scan images for vulnerabilities before deployment
6. **TLS Everywhere**: Use TLS for all external and internal communication

## 🚨 Troubleshooting

### Pod Not Starting

```bash
# Describe pod
kubectl describe pod <pod-name> -n flowticket

# Check logs
kubectl logs <pod-name> -n flowticket

# Check events
kubectl get events -n flowticket | grep <pod-name>
```

### Database Connection Issues

```bash
# Test PostgreSQL connection
kubectl exec -it postgres-0 -n flowticket -- psql -U flowticket -d flowticket

# Check if database service is running
kubectl get svc postgres-service -n flowticket
```

### Service Not Accessible

```bash
# Check service endpoints
kubectl get endpoints -n flowticket

# Test internal connectivity
kubectl run -it --rm debug --image=alpine --restart=Never -- sh
# Inside the pod:
apk add curl
curl http://api-gateway.flowticket.svc.cluster.local:3080/health
```

## 📈 Scaling

### Manual Scaling

```bash
# Scale specific service
kubectl scale deployment/ticket-service --replicas=5 -n flowticket

# Scale all services
kubectl scale deployment --all --replicas=3 -n flowticket
```

### Update HPA Limits

```bash
# Edit HPA
kubectl edit hpa auth-service-hpa -n flowticket

# Or patch
kubectl patch hpa auth-service-hpa -n flowticket \
  -p '{"spec":{"maxReplicas":15}}'
```

## 🧹 Cleanup

### Delete Everything

```bash
# Delete all resources in namespace
kubectl delete namespace flowticket

# Or delete selectively
kubectl delete -f k8s/services/
kubectl delete -f k8s/infrastructure/
kubectl delete -f k8s/base/
```

## 📚 Additional Resources

- [Kubernetes Documentation](https://kubernetes.io/docs/)
- [NGINX Ingress Controller](https://kubernetes.github.io/ingress-nginx/)
- [cert-manager Documentation](https://cert-manager.io/docs/)
- [Horizontal Pod Autoscaler](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/)

## 🆘 Support

For issues and questions:
1. Check logs: `kubectl logs -f deployment/<service> -n flowticket`
2. Review events: `kubectl get events -n flowticket`
3. Consult `PRODUCTION_IMPLEMENTATION_PLAN.md`
4. Refer to `HONEST_PRODUCTION_READINESS_ASSESSMENT.md`
