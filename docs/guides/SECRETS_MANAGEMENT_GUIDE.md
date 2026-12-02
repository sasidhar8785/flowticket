# Secrets Management Guide for Flow Ticket Verse


---

## 🔐 Overview

This guide covers **end-to-end secrets management** for Flow Ticket Verse, from generation to rotation, following industry best practices for enterprise security.

---

## 📋 Table of Contents

1. [Quick Start](#quick-start)
2. [Secrets Inventory](#secrets-inventory)
3. [Generation Process](#generation-process)
4. [Storage Best Practices](#storage-best-practices)
5. [Kubernetes Integration](#kubernetes-integration)
6. [Rotation Strategy](#rotation-strategy)
7. [Security Hardening](#security-hardening)
8. [Incident Response](#incident-response)
9. [Compliance Requirements](#compliance-requirements)

---

## 🚀 Quick Start

### Generate Production Secrets (5 minutes)

```bash
# 1. Generate secrets and save to file
cd /path/to/flow-ticket-verse
./scripts/generate-production-secrets.sh > k8s/base/secrets/production-secrets.yaml

# 2. View the backup file with unencoded secrets
cat /tmp/flowticket-secrets-*.txt

# 3. Store secrets in 1Password (recommended)
# - Create new vault: "Flow Ticket Verse Production"
# - Add secure note with all secrets
# - Share with DevOps team only

# 4. Add your actual API keys to the YAML
# Example: Base64 encode OpenAI key
echo -n 'sk-proj-YOUR_ACTUAL_OPENAI_KEY' | base64
# Output: c2stcHJvai1ZT1VSX0FDVFVBTF9PUEVOQF9LRVk=

# 5. Replace placeholder in production-secrets.yaml
# Change: OPENAI_API_KEY: c2stcHJvai1SRVBMQUNFX1dJVEhfWU9VUl9BQ1RVQUxfT1BFTkFJX0tFWQ==
# To:     OPENAI_API_KEY: c2stcHJvai1ZT1VSX0FDVFVBTF9PUEVOQF9LRVk=

# 6. Apply to Kubernetes cluster
kubectl apply -f k8s/base/secrets/production-secrets.yaml

# 7. Verify secrets are created
kubectl get secret -n flowticket database-secret

# 8. CRITICAL: Delete the backup file
rm /tmp/flowticket-secrets-*.txt

# 9. Add production secrets to .gitignore
echo 'k8s/base/secrets/production-secrets.yaml' >> .gitignore
echo '/tmp/flowticket-secrets-*.txt' >> .gitignore
```

---

## 📦 Secrets Inventory

### Database Credentials (3 secrets)

| Secret | Length | Purpose | Rotation Frequency |
|--------|--------|---------|-------------------|
| `POSTGRES_USER` | N/A | PostgreSQL username | Never (use 'postgres') |
| `POSTGRES_PASSWORD` | 32 chars | PostgreSQL password | Every 90 days |
| `POSTGRES_DB` | N/A | Database name | Never (use 'flowticket') |

**Security Notes:**
- PostgreSQL password uses alphanumeric + special characters
- Minimum 32 characters for enterprise security
- Stored in Kubernetes Secret `database-secret`

### Cache Credentials (1 secret)

| Secret | Length | Purpose | Rotation Frequency |
|--------|--------|---------|-------------------|
| `REDIS_PASSWORD` | 32 chars | Redis authentication | Every 90 days |

**Security Notes:**
- Required for Redis AUTH command
- Prevents unauthorized cache access
- Rotate independently from database password

### Authentication Secrets (2 secrets)

| Secret | Length | Purpose | Rotation Frequency |
|--------|--------|---------|-------------------|
| `JWT_SECRET` | 64 bytes (512 bits) | Access token signing | Every 180 days |
| `JWT_REFRESH_SECRET` | 64 bytes (512 bits) | Refresh token signing | Every 180 days |

**Security Notes:**
- 512-bit keys provide quantum-resistant security
- JWT_SECRET signs short-lived access tokens (24 hours)
- JWT_REFRESH_SECRET signs refresh tokens (7 days)
- **CRITICAL:** Rotation invalidates ALL existing tokens (plan maintenance window)

### Search Engine Credentials (1 secret)

| Secret | Length | Purpose | Rotation Frequency |
|--------|--------|---------|-------------------|
| `MEILISEARCH_MASTER_KEY` | 32 chars | MeiliSearch API auth | Every 90 days |

**Security Notes:**
- Controls access to search indices
- Required for index creation/deletion
- Tenant isolation enforced via filters

### AI Service API Keys (2 secrets)

| Secret | Format | Purpose | Cost Monitoring |
|--------|--------|---------|-----------------|
| `OPENAI_API_KEY` | `sk-proj-...` | GPT-4 API access | $500/month budget |
| `ANTHROPIC_API_KEY` | `sk-ant-...` | Claude API access | $500/month backup |

**Security Notes:**
- API keys grant access to paid services (monitor usage daily)
- Set up billing alerts at $400/month threshold
- Rate limit: 100 requests/minute per tenant
- Fallback: Use Anthropic if OpenAI quota exceeded

**Obtaining Keys:**
```bash
# OpenAI
# 1. Visit: https://platform.openai.com/api-keys
# 2. Create new project: "Flow Ticket Verse Production"
# 3. Generate API key with GPT-4 access
# 4. Set spending limit: $500/month

# Anthropic
# 1. Visit: https://console.anthropic.com/account/keys
# 2. Create API key: "FlowTicket Production"
# 3. Set usage limit: $500/month
```

### Payment Gateway Credentials (2 secrets)

| Secret | Format | Purpose | Security Level |
|--------|--------|---------|----------------|
| `STRIPE_SECRET_KEY` | `sk_live_...` | Payment processing | PCI-DSS Level 1 |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` | Webhook verification | Critical |

**Security Notes:**
- **NEVER log or expose Stripe keys** (PCI-DSS violation)
- Use Stripe test keys in staging: `sk_test_...`
- Webhook secret prevents replay attacks
- Rotate immediately if compromised

**Obtaining Keys:**
```bash
# Stripe Setup
# 1. Visit: https://dashboard.stripe.com/apikeys
# 2. Copy "Secret key" (starts with sk_live_)
# 3. Visit: https://dashboard.stripe.com/webhooks
# 4. Add endpoint: https://api.flowticket.yourdomain.com/api/webhooks/stripe
# 5. Copy "Signing secret" (starts with whsec_)
```

### Email Service Credentials (3 secrets)

| Secret | Format | Purpose | Daily Limit |
|--------|--------|---------|-------------|
| `SENDGRID_API_KEY` | `SG.xxx...` | SendGrid API access | 100,000 emails |
| `SMTP_USERNAME` | `apikey` | SMTP authentication | Same as above |
| `SMTP_PASSWORD` | Same as API key | SMTP password | Same as above |

**Security Notes:**
- SendGrid API key has send permissions only (no account access)
- SMTP credentials are alternative to API (use API for better security)
- Rate limit: 10 emails/second per tenant
- Monitor bounce rate (keep below 5%)

**Obtaining Keys:**
```bash
# SendGrid Setup
# 1. Visit: https://app.sendgrid.com/settings/api_keys
# 2. Create API Key: "FlowTicket Production"
# 3. Permissions: "Mail Send" (restricted access)
# 4. Daily send limit: 100,000 emails
# 5. Enable IP whitelisting (AWS EKS IPs)
```

### SMS Service Credentials (3 secrets)

| Secret | Format | Purpose | Cost |
|--------|--------|---------|------|
| `TWILIO_ACCOUNT_SID` | `ACxxx...` | Twilio account ID | $0.0075/SMS |
| `TWILIO_AUTH_TOKEN` | Random | API authentication | - |
| `TWILIO_PHONE_NUMBER` | `+1234567890` | Sender phone number | $1/month |

**Security Notes:**
- Auth token grants full account access (rotate every 90 days)
- Phone number must be verified for SMS sending
- Rate limit: 1 SMS/second per user (prevent abuse)
- Set spending limit: $1,000/month

**Obtaining Keys:**
```bash
# Twilio Setup
# 1. Visit: https://console.twilio.com/
# 2. Copy Account SID and Auth Token
# 3. Buy phone number: https://console.twilio.com/phone-numbers
# 4. Choose number with SMS capability
# 5. Configure webhook: https://api.flowticket.yourdomain.com/api/webhooks/twilio
```

### Cloud Storage Credentials (4 secrets)

| Secret | Format | Purpose | Access Level |
|--------|--------|---------|--------------|
| `AWS_ACCESS_KEY_ID` | `AKIA...` | AWS IAM user | S3 only |
| `AWS_SECRET_ACCESS_KEY` | Random | IAM secret key | S3 only |
| `AWS_REGION` | `us-east-1` | AWS region | - |
| `AWS_S3_BUCKET` | `flowticket-prod-backups` | S3 bucket name | Private |

**Security Notes:**
- IAM user has **ONLY** S3 permissions (least privilege principle)
- S3 bucket is **private** (no public access)
- Enable versioning and lifecycle policies (delete after 90 days)
- Cross-region replication to `us-west-2` for disaster recovery

**IAM Policy (S3 Only):**
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:GetObject",
        "s3:DeleteObject",
        "s3:ListBucket"
      ],
      "Resource": [
        "arn:aws:s3:::flowticket-prod-backups",
        "arn:aws:s3:::flowticket-prod-backups/*"
      ]
    }
  ]
}
```

### OAuth Provider Credentials (6 secrets)

| Provider | Client ID | Client Secret | Purpose |
|----------|-----------|---------------|---------|
| Google | `xxx.apps.googleusercontent.com` | Random | Google SSO |
| Microsoft | GUID | Random | Azure AD SSO |
| Okta | Random | Random | Enterprise SSO |

**Security Notes:**
- OAuth secrets enable "Sign in with Google/Microsoft/Okta"
- Redirect URI must match: `https://flowticket.yourdomain.com/auth/callback`
- Scope: `openid profile email` (read-only)
- Refresh tokens stored encrypted in database

**Google OAuth Setup:**
```bash
# 1. Visit: https://console.cloud.google.com/apis/credentials
# 2. Create OAuth 2.0 Client ID
# 3. Application type: Web application
# 4. Authorized redirect URI: https://flowticket.yourdomain.com/auth/callback
# 5. Copy Client ID and Client Secret
```

**Microsoft OAuth Setup:**
```bash
# 1. Visit: https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps
# 2. New registration: "Flow Ticket Verse"
# 3. Redirect URI: https://flowticket.yourdomain.com/auth/callback
# 4. API permissions: User.Read (delegated)
# 5. Copy Application (client) ID and Client secret
```

### Webhook Secrets (3 secrets)

| Secret | Purpose | Verification Method |
|--------|---------|-------------------|
| `SLACK_WEBHOOK_SECRET` | Verify Slack webhooks | HMAC SHA256 signature |
| `TEAMS_WEBHOOK_SECRET` | Verify Teams webhooks | HMAC SHA256 signature |
| `DISCORD_WEBHOOK_SECRET` | Verify Discord webhooks | HMAC SHA256 signature |

**Security Notes:**
- Webhook secrets prevent replay attacks and spoofing
- Each incoming webhook is verified with HMAC signature
- Reject webhooks with invalid signatures (401 Unauthorized)

### Internal API Keys (2 secrets)

| Secret | Length | Purpose | Rotation |
|--------|--------|---------|----------|
| `INTERNAL_API_KEY` | 32 chars | Service-to-service auth | Every 90 days |
| `WEBHOOK_SIGNING_SECRET` | 32 chars | Sign outgoing webhooks | Every 90 days |

**Security Notes:**
- Internal API key used for microservice authentication
- Webhook signing secret prevents webhook tampering
- Both stored in `api-keys` Secret (separate from database-secret)

### Monitoring/Logging Credentials (3 secrets)

| Service | API Key | Purpose | Monthly Cost |
|---------|---------|---------|--------------|
| Datadog | `xxx...` | Infrastructure monitoring | $100 |
| Sentry | DSN URL | Error tracking | $50 |
| New Relic | License key | APM monitoring | $75 |

**Security Notes:**
- Monitoring keys are read-only (no destructive actions)
- Datadog tracks: CPU, memory, disk, network metrics
- Sentry captures: JavaScript errors, backend exceptions
- New Relic provides: Distributed tracing, slow query detection

---

## 🛠️ Generation Process

### Automated Generation (Recommended)

```bash
# Generate all secrets with one command
./scripts/generate-production-secrets.sh > k8s/base/secrets/production-secrets.yaml

# Output includes:
# 1. Kubernetes Secret YAML (base64 encoded)
# 2. Backup file with unencoded values (/tmp/flowticket-secrets-*.txt)
# 3. Instructions for next steps
```

**What the script does:**
1. ✅ Generates cryptographically secure random values using `/dev/urandom`
2. ✅ Creates 32-character passwords for PostgreSQL, Redis, MeiliSearch
3. ✅ Creates 512-bit (64-byte) JWT secrets for maximum security
4. ✅ Base64 encodes all values for Kubernetes compatibility
5. ✅ Creates backup file with unencoded values for secure storage
6. ✅ Outputs production-ready Kubernetes Secret YAML

### Manual Generation (Advanced)

If you need to generate individual secrets manually:

```bash
# PostgreSQL Password (32 characters)
openssl rand -base64 32 | tr -d "=+/" | cut -c1-32

# Redis Password (32 characters)
openssl rand -base64 32 | tr -d "=+/" | cut -c1-32

# JWT Secret (64 bytes = 512 bits)
openssl rand -base64 64 | tr -d "=+/" | cut -c1-64

# JWT Refresh Secret (64 bytes = 512 bits)
openssl rand -base64 64 | tr -d "=+/" | cut -c1-64

# MeiliSearch Master Key (32 characters)
openssl rand -base64 32 | tr -d "=+/" | cut -c1-32

# Base64 encode for Kubernetes
echo -n 'your-secret-value' | base64
# Output: eW91ci1zZWNyZXQtdmFsdWU=
```

### Security Best Practices for Generation

1. **Use Strong Randomness:**
   - ✅ `/dev/urandom` (cryptographically secure)
   - ✅ `openssl rand` (FIPS 140-2 compliant)
   - ❌ NEVER use `Math.random()` or `/dev/random` (blocking)

2. **Minimum Lengths:**
   - Passwords: 32 characters minimum
   - JWT secrets: 64 bytes (512 bits) minimum
   - API keys: 32 characters minimum
   - Webhook secrets: 32 characters minimum

3. **Character Sets:**
   - Alphanumeric: `A-Za-z0-9`
   - Special characters: `!@#$%^&*()-_=+[]{}|;:,.<>?`
   - Avoid ambiguous characters: `0O` (zero vs O), `1Il` (one vs I vs l)

4. **Entropy Requirements:**
   - Minimum 128 bits of entropy for passwords
   - Minimum 256 bits of entropy for JWT secrets
   - Use `/dev/urandom` or hardware RNG

---

## 🔒 Storage Best Practices

### Option 1: 1Password (Recommended for Small Teams)

**Pros:**
- Easy to use interface
- Secure sharing between team members
- Version history and audit logs
- Browser integration for easy access
- $19.95/user/month (Business plan)

**Setup:**
```bash
# 1. Create new vault: "Flow Ticket Verse Production"
# 2. Add secure note: "Production Secrets"
# 3. Paste unencoded secrets from /tmp/flowticket-secrets-*.txt
# 4. Share vault with: DevOps team only
# 5. Enable 2FA for all team members
```

### Option 2: AWS Secrets Manager (Recommended for Production)

**Pros:**
- Automatic rotation (Lambda functions)
- Fine-grained IAM permissions
- Encryption at rest with AWS KMS
- Audit trail with CloudTrail
- $0.40/secret/month + $0.05/10,000 API calls

**Setup:**
```bash
# Install AWS CLI
aws configure

# Create secrets
aws secretsmanager create-secret \
  --name flowticket/production/postgres-password \
  --secret-string "your-postgres-password" \
  --region us-east-1

aws secretsmanager create-secret \
  --name flowticket/production/jwt-secret \
  --secret-string "your-jwt-secret" \
  --region us-east-1

# Retrieve secrets (for use in CI/CD)
aws secretsmanager get-secret-value \
  --secret-id flowticket/production/postgres-password \
  --query SecretString \
  --output text
```

### Option 3: HashiCorp Vault (Enterprise)

**Pros:**
- Dynamic secrets (auto-generated on demand)
- Encryption as a service
- Detailed audit logs
- Multi-cloud support
- Open source + Enterprise options

**Setup (Week 8-11 - Security Hardening):**
```bash
# Deploy Vault to Kubernetes
helm repo add hashicorp https://helm.releases.hashicorp.com
helm install vault hashicorp/vault \
  --namespace vault \
  --set "server.ha.enabled=true"

# Initialize and unseal Vault
kubectl exec -it vault-0 -- vault operator init
kubectl exec -it vault-0 -- vault operator unseal

# Store secrets in Vault
vault kv put secret/flowticket/production \
  postgres_password="your-postgres-password" \
  jwt_secret="your-jwt-secret"

# Integrate with Kubernetes (use External Secrets Operator)
kubectl apply -f k8s/external-secrets/
```

### Option 4: Kubernetes Native (Development Only)

**Pros:**
- No external dependencies
- Simple to use
- Free

**Cons:**
- ❌ No automatic rotation
- ❌ Base64 encoding is NOT encryption
- ❌ Secrets visible to anyone with kubectl access
- ❌ No audit trail

**Setup:**
```bash
# Apply secrets directly to cluster
kubectl apply -f k8s/base/secrets/production-secrets.yaml

# View secrets (anyone with kubectl access can do this!)
kubectl get secret -n flowticket database-secret -o yaml
kubectl get secret -n flowticket database-secret -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d
```

---

## ☸️ Kubernetes Integration

### Using Secrets in Deployments

**Environment Variables (Recommended):**
```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: auth-service
spec:
  template:
    spec:
      containers:
        - name: auth-service
          image: flowticket-auth-service:latest
          env:
            # Direct secret reference
            - name: POSTGRES_PASSWORD
              valueFrom:
                secretKeyRef:
                  name: database-secret
                  key: POSTGRES_PASSWORD
            
            - name: JWT_SECRET
              valueFrom:
                secretKeyRef:
                  name: database-secret
                  key: JWT_SECRET
            
            # All secrets at once
            envFrom:
              - secretRef:
                  name: database-secret
```

**Volume Mounts (For Files):**
```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api-gateway
spec:
  template:
    spec:
      containers:
        - name: api-gateway
          volumeMounts:
            - name: secrets
              mountPath: /etc/secrets
              readOnly: true
      volumes:
        - name: secrets
          secret:
            secretName: database-secret
            items:
              - key: POSTGRES_PASSWORD
                path: postgres-password.txt
```

### External Secrets Operator (Production)

**Benefits:**
- Sync secrets from AWS/Azure/GCP/Vault to Kubernetes
- Automatic updates when secrets change
- No secrets stored in Git or Kubernetes etcd

**Setup:**
```bash
# Install External Secrets Operator
helm repo add external-secrets https://charts.external-secrets.io
helm install external-secrets external-secrets/external-secrets \
  --namespace external-secrets-system \
  --create-namespace

# Create SecretStore (AWS Secrets Manager)
kubectl apply -f - <<EOF
apiVersion: external-secrets.io/v1beta1
kind: SecretStore
metadata:
  name: aws-secrets-manager
  namespace: flowticket
spec:
  provider:
    aws:
      service: SecretsManager
      region: us-east-1
      auth:
        jwt:
          serviceAccountRef:
            name: external-secrets-sa
EOF

# Create ExternalSecret
kubectl apply -f - <<EOF
apiVersion: external-secrets.io/v1beta1
kind: ExternalSecret
metadata:
  name: database-secret
  namespace: flowticket
spec:
  refreshInterval: 1h  # Sync every hour
  secretStoreRef:
    name: aws-secrets-manager
    kind: SecretStore
  target:
    name: database-secret
    creationPolicy: Owner
  data:
    - secretKey: POSTGRES_PASSWORD
      remoteRef:
        key: flowticket/production/postgres-password
    - secretKey: JWT_SECRET
      remoteRef:
        key: flowticket/production/jwt-secret
EOF
```

---

## 🔄 Rotation Strategy

### Rotation Schedule

| Secret Type | Frequency | Downtime Required | Automation |
|-------------|-----------|-------------------|------------|
| Database passwords | 90 days | Yes (5 minutes) | Semi-automated |
| JWT secrets | 180 days | Yes (invalidates tokens) | Manual |
| API keys (AI, Stripe) | 90 days | No | Manual |
| Internal API keys | 90 days | No | Automated |
| Webhook secrets | 180 days | No | Manual |

### PostgreSQL Password Rotation

```bash
# 1. Generate new password
NEW_POSTGRES_PASSWORD=$(openssl rand -base64 32 | tr -d "=+/" | cut -c1-32)

# 2. Update password in PostgreSQL
kubectl exec -it -n flowticket postgres-0 -- psql -U postgres -c "ALTER USER postgres PASSWORD '$NEW_POSTGRES_PASSWORD';"

# 3. Update Kubernetes Secret
kubectl patch secret -n flowticket database-secret -p "{\"data\":{\"POSTGRES_PASSWORD\":\"$(echo -n $NEW_POSTGRES_PASSWORD | base64)\"}}"

# 4. Restart all services (rolling restart, no downtime)
kubectl rollout restart deployment -n flowticket

# 5. Verify all pods are running
kubectl get pods -n flowticket -w
```

### JWT Secret Rotation (Planned Maintenance)

**⚠️ WARNING:** Rotating JWT secrets invalidates ALL existing tokens!

**Steps:**
1. **Schedule maintenance window** (2 AM - 3 AM on Sunday)
2. **Notify users** 7 days in advance
3. **Generate new JWT secrets:**
   ```bash
   NEW_JWT_SECRET=$(openssl rand -base64 64 | tr -d "=+/" | cut -c1-64)
   NEW_JWT_REFRESH_SECRET=$(openssl rand -base64 64 | tr -d "=+/" | cut -c1-64)
   ```
4. **Update Kubernetes Secret**
5. **Restart auth-service first** (to use new secrets)
6. **Force logout all users** (invalidate sessions in Redis)
7. **Restart all other services**
8. **Verify login works** with new JWT tokens

### API Key Rotation (No Downtime)

Most external services (OpenAI, Stripe, SendGrid) support multiple active API keys:

**Zero-Downtime Rotation:**
1. **Create new API key** in provider dashboard
2. **Add new key to Kubernetes Secret** (don't delete old key yet)
3. **Update application code** to use new key
4. **Deploy with rolling update** (no downtime)
5. **Monitor for 24 hours** (ensure no errors)
6. **Delete old API key** from provider dashboard
7. **Remove old key from Kubernetes Secret**

---

## 🛡️ Security Hardening

### 1. Encrypt Secrets at Rest in Kubernetes

**Enable Encryption Provider:**
```yaml
# /etc/kubernetes/encryption-config.yaml
apiVersion: apiserver.config.k8s.io/v1
kind: EncryptionConfiguration
resources:
  - resources:
      - secrets
    providers:
      - aescbc:
          keys:
            - name: key1
              secret: <base64-encoded-32-byte-key>
      - identity: {}  # Fallback to unencrypted
```

**Update kube-apiserver:**
```bash
# Add flag to kube-apiserver
--encryption-provider-config=/etc/kubernetes/encryption-config.yaml

# Restart kube-apiserver
systemctl restart kube-apiserver

# Re-encrypt all existing secrets
kubectl get secrets --all-namespaces -o json | kubectl replace -f -
```

### 2. Enable Kubernetes Audit Logging

**Track who accessed secrets:**
```yaml
# /etc/kubernetes/audit-policy.yaml
apiVersion: audit.k8s.io/v1
kind: Policy
rules:
  - level: RequestResponse
    resources:
      - group: ""
        resources: ["secrets"]
```

### 3. Implement Least Privilege RBAC

**Restrict secret access to specific service accounts:**
```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: secret-reader
  namespace: flowticket
rules:
  - apiGroups: [""]
    resources: ["secrets"]
    resourceNames: ["database-secret"]  # Only this secret
    verbs: ["get"]

---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: auth-service-secret-reader
  namespace: flowticket
subjects:
  - kind: ServiceAccount
    name: auth-service
    namespace: flowticket
roleRef:
  kind: Role
  name: secret-reader
  apiGroup: rbac.authorization.k8s.io
```

### 4. Use Sealed Secrets (GitOps-Friendly)

**Encrypt secrets for safe storage in Git:**
```bash
# Install Sealed Secrets controller
kubectl apply -f https://github.com/bitnami-labs/sealed-secrets/releases/download/v0.24.0/controller.yaml

# Install kubeseal CLI
brew install kubeseal

# Create sealed secret (encrypted, safe to commit to Git)
kubectl create secret generic database-secret \
  --from-literal=POSTGRES_PASSWORD=your-password \
  --dry-run=client -o yaml | \
  kubeseal -o yaml > k8s/base/secrets/sealed-secret.yaml

# Commit sealed-secret.yaml to Git (encrypted, safe)
git add k8s/base/secrets/sealed-secret.yaml
git commit -m "Add encrypted database secret"

# Apply to cluster (controller decrypts automatically)
kubectl apply -f k8s/base/secrets/sealed-secret.yaml
```

---

## 🚨 Incident Response

### Secret Compromise Scenarios

#### Scenario 1: API Key Leaked in Git

**Response Time:** Immediate (< 5 minutes)

**Steps:**
1. **Revoke compromised key immediately** in provider dashboard
2. **Generate new API key**
3. **Update Kubernetes Secret** with new key
4. **Deploy with rolling update**
5. **Rotate Git history** to remove leaked key:
   ```bash
   git filter-branch --force --index-filter \
     "git rm --cached --ignore-unmatch path/to/file" \
     --prune-empty --tag-name-filter cat -- --all
   git push --force --all
   ```
6. **Post-mortem:** Document incident, update security training

#### Scenario 2: Database Password Exposed

**Response Time:** Critical (< 15 minutes)

**Steps:**
1. **Change PostgreSQL password immediately**
2. **Update Kubernetes Secret**
3. **Restart all services** (5-minute downtime expected)
4. **Review access logs** for unauthorized access
5. **Audit database for data exfiltration**
6. **Notify security team and management**
7. **Consider GDPR breach notification** (if data accessed)

#### Scenario 3: JWT Secret Compromised

**Response Time:** Critical (< 15 minutes)

**Steps:**
1. **Rotate JWT secrets immediately** (invalidates all tokens)
2. **Force logout all users**
3. **Clear Redis session cache**
4. **Monitor for unusual login patterns**
5. **Enable temporary rate limiting** (10 logins/minute)
6. **Require password reset for all users** (if breach confirmed)

---

## 📜 Compliance Requirements

### SOC 2 (reference controls; this project is not certified)

**Required Controls:**
- Secrets rotation every 90 days
- Audit logs for secret access
- Encryption at rest and in transit
- Multi-factor authentication for secret management
- Incident response plan documented

### GDPR (Privacy Requirements)

**Required Controls:**
- Database encryption (PostgreSQL transparent data encryption)
- PII fields encrypted with AES-256 (Week 8-11 deliverable)
- Right to be forgotten (delete user data within 30 days)
- Data breach notification within 72 hours

### PCI-DSS Level 1 (For Stripe Integration)

**Required Controls:**
- Never store credit card numbers (Stripe handles this)
- Use Stripe Checkout or Elements (iframe isolation)
- TLS 1.2+ for all API calls
- Quarterly vulnerability scans (Snyk/Trivy in CI/CD)

---

## ✅ Security Checklist

### Pre-Production (Before Week 17)

- [ ] All secrets generated with cryptographically secure random values
- [ ] Secrets stored in 1Password or AWS Secrets Manager (not Git)
- [ ] Kubernetes Secret encryption at rest enabled
- [ ] RBAC policies restrict secret access to specific service accounts
- [ ] Audit logging enabled for secret access
- [ ] Rotation schedule documented (90 days for passwords, 180 days for JWT)
- [ ] Incident response plan tested (tabletop exercise)
- [ ] All team members trained on secrets management

### Post-Production (Ongoing)

- [ ] Secrets rotated every 90 days (automated alerts in calendar)
- [ ] Access logs reviewed monthly (who accessed which secrets)
- [ ] Penetration testing annually (third-party firm)
- [ ] Security training quarterly (phishing, social engineering)

---

## 📚 Additional Resources

- **OWASP Secrets Management Cheat Sheet:** https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html
- **NIST Guidelines on Cryptographic Key Management:** https://csrc.nist.gov/publications/detail/sp/800-57-part-1/rev-5/final
- **Kubernetes Secrets Best Practices:** https://kubernetes.io/docs/concepts/configuration/secret/
- **HashiCorp Vault Documentation:** https://www.vaultproject.io/docs
- **AWS Secrets Manager User Guide:** https://docs.aws.amazon.com/secretsmanager/

---

**Last Updated:** October 1, 2025  
**Version:** 1.0.0  
**Owner:** DevOps Team  
**Review Schedule:** Quarterly (January, April, July, October)
