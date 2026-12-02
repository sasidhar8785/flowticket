#!/bin/bash

# Script to generate Kubernetes Deployment and Service manifests for all microservices
# This creates standardized K8s resources with HPA for auto-scaling

set -e

SERVICES=(
  "auth-service:3001:256Mi:512Mi"
  "ticket-service:3002:256Mi:512Mi"
  "analytics-service:3003:512Mi:1Gi"
  "user-service:3004:256Mi:512Mi"
  "tenant-service:3005:256Mi:512Mi"
  "workflow-service:3006:512Mi:1Gi"
  "reports-service:3007:512Mi:1Gi"
  "knowledge-base-service:3008:256Mi:512Mi"
  "notification-service:3009:256Mi:512Mi"
  "files-service:3010:512Mi:1Gi"
  "configuration-service:3011:256Mi:512Mi"
  "cmdb-service:3012:512Mi:1Gi"
  "docs-engine:3015:256Mi:512Mi"
  "ai-assistant:3016:256Mi:512Mi"
  "sla-service:3017:256Mi:512Mi"
  "integration-engine:3018:256Mi:512Mi"
  "search-service:3019:512Mi:1Gi"
  "board-service:3020:256Mi:512Mi"
  "websocket-service:3021:512Mi:1Gi"
  "sso-service:3030:256Mi:512Mi"
  "ai-enhanced-service:3031:512Mi:1Gi"
  "advanced-analytics-service:3032:1Gi:2Gi"
  "security-hardening-service:3033:256Mi:512Mi"
  "performance-optimization-service:3034:512Mi:1Gi"
)

OUTPUT_DIR="k8s/services"
mkdir -p "$OUTPUT_DIR"

for service_info in "${SERVICES[@]}"; do
  IFS=':' read -r service_name port mem_request mem_limit <<< "$service_info"
  
  # Calculate CPU from memory (rough heuristic)
  if [[ "$mem_request" == "256Mi" ]]; then
    cpu_request="250m"
    cpu_limit="500m"
    replicas=2
    max_replicas=5
  elif [[ "$mem_request" == "512Mi" ]]; then
    cpu_request="500m"
    cpu_limit="1000m"
    replicas=2
    max_replicas=8
  else
    cpu_request="1000m"
    cpu_limit="2000m"
    replicas=2
    max_replicas=10
  fi
  
  file_path="${OUTPUT_DIR}/${service_name}-deployment.yaml"
  
  cat > "$file_path" << EOF
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${service_name}
  namespace: flowticket
  labels:
    app: ${service_name}
    tier: backend
spec:
  replicas: ${replicas}
  selector:
    matchLabels:
      app: ${service_name}
  template:
    metadata:
      labels:
        app: ${service_name}
        tier: backend
    spec:
      containers:
      - name: ${service_name}
        image: flowticket/${service_name}:latest
        imagePullPolicy: Always
        ports:
        - containerPort: ${port}
          name: http
        env:
        - name: PORT
          value: "${port}"
        - name: NODE_ENV
          valueFrom:
            configMapKeyRef:
              name: flowticket-app-config
              key: NODE_ENV
        - name: DB_HOST
          valueFrom:
            configMapKeyRef:
              name: flowticket-app-config
              key: DB_HOST
        - name: DB_PORT
          valueFrom:
            configMapKeyRef:
              name: flowticket-app-config
              key: DB_PORT
        - name: DB_NAME
          valueFrom:
            configMapKeyRef:
              name: flowticket-app-config
              key: DB_NAME
        - name: DB_USER
          valueFrom:
            secretKeyRef:
              name: flowticket-database-secret
              key: DB_USER
        - name: DB_PASSWORD
          valueFrom:
            secretKeyRef:
              name: flowticket-database-secret
              key: DB_PASSWORD
        - name: REDIS_HOST
          valueFrom:
            configMapKeyRef:
              name: flowticket-app-config
              key: REDIS_HOST
        - name: REDIS_PORT
          valueFrom:
            configMapKeyRef:
              name: flowticket-app-config
              key: REDIS_PORT
        - name: REDIS_PASSWORD
          valueFrom:
            secretKeyRef:
              name: flowticket-redis-secret
              key: REDIS_PASSWORD
        - name: JWT_SECRET
          valueFrom:
            secretKeyRef:
              name: flowticket-jwt-secret
              key: JWT_SECRET
        envFrom:
        - configMapRef:
            name: flowticket-app-config
        resources:
          requests:
            memory: "${mem_request}"
            cpu: "${cpu_request}"
          limits:
            memory: "${mem_limit}"
            cpu: "${cpu_limit}"
        livenessProbe:
          httpGet:
            path: /health
            port: ${port}
          initialDelaySeconds: 30
          periodSeconds: 10
          timeoutSeconds: 5
          failureThreshold: 3
        readinessProbe:
          httpGet:
            path: /health
            port: ${port}
          initialDelaySeconds: 5
          periodSeconds: 5
          timeoutSeconds: 3
          failureThreshold: 3
---
apiVersion: v1
kind: Service
metadata:
  name: ${service_name}
  namespace: flowticket
  labels:
    app: ${service_name}
spec:
  type: ClusterIP
  ports:
  - port: ${port}
    targetPort: ${port}
    protocol: TCP
    name: http
  selector:
    app: ${service_name}
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: ${service_name}-hpa
  namespace: flowticket
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: ${service_name}
  minReplicas: ${replicas}
  maxReplicas: ${max_replicas}
  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 70
  - type: Resource
    resource:
      name: memory
      target:
        type: Utilization
        averageUtilization: 80
EOF

  echo "✅ Created K8s manifests for ${service_name} (port ${port})"
done

echo ""
echo "🎉 All Kubernetes manifests created successfully!"
echo ""
echo "📁 Files created in: $OUTPUT_DIR/"
echo ""
echo "Next steps:"
echo "1. Review and customize the manifests"
echo "2. Update image references to your container registry"
echo "3. Generate real secrets: kubectl create secret generic ..."
echo "4. Deploy infrastructure: kubectl apply -f k8s/infrastructure/"
echo "5. Deploy services: kubectl apply -f k8s/services/"
echo "6. Verify: kubectl get pods -n flowticket"
