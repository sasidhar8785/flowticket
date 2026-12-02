#!/bin/bash

################################################################################
# Production Secrets Generator for Flow Ticket Verse
# 
# This script generates cryptographically secure random secrets for Kubernetes
# deployment and outputs a production-ready secrets YAML file.
#
# Usage:
#   ./scripts/generate-production-secrets.sh > k8s/base/secrets/production-secrets.yaml
#
# Security Notes:
#   - All secrets are base64 encoded for Kubernetes
#   - Uses /dev/urandom for cryptographically secure random generation
#   - NEVER commit production secrets to Git
#   - Store original (unencoded) values in 1Password, AWS Secrets Manager, or HashiCorp Vault
#   - Rotate secrets every 90 days in production
################################################################################

set -e  # Exit on any error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Function to generate random string
generate_random() {
    local length=$1
    openssl rand -base64 $length | tr -d "=+/" | cut -c1-$length
}

# Function to base64 encode
base64_encode() {
    echo -n "$1" | base64
}

echo -e "${BLUE}╔══════════════════════════════════════════════════════════════════╗${NC}"
echo -e "${BLUE}║   Flow Ticket Verse - Production Secrets Generator              ║${NC}"
echo -e "${BLUE}║   Generating cryptographically secure random secrets...          ║${NC}"
echo -e "${BLUE}╚══════════════════════════════════════════════════════════════════╝${NC}"
echo ""

# Generate secrets
echo -e "${YELLOW}Generating PostgreSQL password (32 characters)...${NC}" >&2
POSTGRES_PASSWORD=$(generate_random 32)
POSTGRES_PASSWORD_B64=$(base64_encode "$POSTGRES_PASSWORD")

echo -e "${YELLOW}Generating Redis password (32 characters)...${NC}" >&2
REDIS_PASSWORD=$(generate_random 32)
REDIS_PASSWORD_B64=$(base64_encode "$REDIS_PASSWORD")

echo -e "${YELLOW}Generating JWT secret (64 bytes = 512 bits)...${NC}" >&2
JWT_SECRET=$(generate_random 64)
JWT_SECRET_B64=$(base64_encode "$JWT_SECRET")

echo -e "${YELLOW}Generating JWT refresh secret (64 bytes = 512 bits)...${NC}" >&2
JWT_REFRESH_SECRET=$(generate_random 64)
JWT_REFRESH_SECRET_B64=$(base64_encode "$JWT_REFRESH_SECRET")

echo -e "${YELLOW}Generating MeiliSearch master key (32 characters)...${NC}" >&2
MEILISEARCH_MASTER_KEY=$(generate_random 32)
MEILISEARCH_MASTER_KEY_B64=$(base64_encode "$MEILISEARCH_MASTER_KEY")

echo -e "${GREEN}✅ All secrets generated successfully!${NC}" >&2
echo "" >&2

# Save unencoded secrets to a secure file (for backup)
SECRETS_BACKUP_FILE="/tmp/flowticket-secrets-$(date +%Y%m%d-%H%M%S).txt"
cat > "$SECRETS_BACKUP_FILE" <<EOF
################################################################################
# Flow Ticket Verse - Production Secrets (UNENCODED)
# Generated: $(date)
#
# ⚠️  CRITICAL SECURITY WARNING ⚠️
# 
# 1. Store these secrets in a secure password manager (1Password, LastPass, etc.)
# 2. Store in cloud secrets manager (AWS Secrets Manager, Azure Key Vault, etc.)
# 3. DELETE this file after securely storing secrets elsewhere
# 4. NEVER commit this file to Git
# 5. Rotate all secrets every 90 days in production
################################################################################

PostgreSQL Password:
$POSTGRES_PASSWORD

Redis Password:
$REDIS_PASSWORD

JWT Secret (512-bit):
$JWT_SECRET

JWT Refresh Secret (512-bit):
$JWT_REFRESH_SECRET

MeiliSearch Master Key:
$MEILISEARCH_MASTER_KEY

OpenAI API Key:
<MANUALLY_ADD_YOUR_OPENAI_API_KEY_HERE>

Anthropic API Key:
<MANUALLY_ADD_YOUR_ANTHROPIC_API_KEY_HERE>

Stripe API Key (for payments):
<MANUALLY_ADD_YOUR_STRIPE_API_KEY_HERE>

SendGrid API Key (for emails):
<MANUALLY_ADD_YOUR_SENDGRID_API_KEY_HERE>

Twilio API Key (for SMS):
<MANUALLY_ADD_YOUR_TWILIO_API_KEY_HERE>

Twilio Auth Token:
<MANUALLY_ADD_YOUR_TWILIO_AUTH_TOKEN_HERE>

AWS Access Key ID (for S3 backups):
<MANUALLY_ADD_YOUR_AWS_ACCESS_KEY_ID_HERE>

AWS Secret Access Key:
<MANUALLY_ADD_YOUR_AWS_SECRET_ACCESS_KEY_HERE>

################################################################################
# Base64 Encoded Values (for Kubernetes Secrets YAML)
################################################################################

POSTGRES_PASSWORD (base64): $POSTGRES_PASSWORD_B64
REDIS_PASSWORD (base64): $REDIS_PASSWORD_B64
JWT_SECRET (base64): $JWT_SECRET_B64
JWT_REFRESH_SECRET (base64): $JWT_REFRESH_SECRET_B64
MEILISEARCH_MASTER_KEY (base64): $MEILISEARCH_MASTER_KEY_B64

################################################################################
# Next Steps:
################################################################################

1. Save this file to 1Password as "Flow Ticket Verse Production Secrets"
2. Add your actual API keys for OpenAI, Anthropic, Stripe, SendGrid, Twilio, AWS
3. Base64 encode the API keys: echo -n 'your-api-key' | base64
4. Update the Kubernetes secrets YAML with encoded values
5. DELETE this file: rm $SECRETS_BACKUP_FILE
6. Deploy to Kubernetes: kubectl apply -f k8s/base/secrets/production-secrets.yaml

EOF

echo -e "${BLUE}📝 Unencoded secrets saved to: ${SECRETS_BACKUP_FILE}${NC}" >&2
echo -e "${RED}⚠️  IMPORTANT: Store these secrets securely and DELETE the backup file!${NC}" >&2
echo "" >&2

# Generate Kubernetes Secret YAML (output to stdout)
cat <<EOF
################################################################################
# Kubernetes Secret for Flow Ticket Verse Production Deployment
# Generated: $(date)
#
# ⚠️  SECURITY NOTES:
# - All values are base64 encoded
# - NEVER commit this file to Git (add to .gitignore)
# - Store original values in 1Password or AWS Secrets Manager
# - Rotate secrets every 90 days
# - Use kubectl create secret for manual creation
# - Consider using External Secrets Operator in production
#
# Apply to Kubernetes:
#   kubectl apply -f k8s/base/secrets/production-secrets.yaml
#
# View secrets (for debugging):
#   kubectl get secret -n flowticket database-secret -o yaml
#   kubectl get secret -n flowticket database-secret -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d
################################################################################

apiVersion: v1
kind: Secret
metadata:
  name: database-secret
  namespace: flowticket
  labels:
    app: flowticket
    component: secrets
    environment: production
type: Opaque
data:
  # Database Credentials
  POSTGRES_USER: $(base64_encode "postgres")
  POSTGRES_PASSWORD: $POSTGRES_PASSWORD_B64
  POSTGRES_DB: $(base64_encode "flowticket")
  
  # Redis Credentials
  REDIS_PASSWORD: $REDIS_PASSWORD_B64
  
  # JWT Authentication Secrets (512-bit for strong security)
  JWT_SECRET: $JWT_SECRET_B64
  JWT_REFRESH_SECRET: $JWT_REFRESH_SECRET_B64
  
  # MeiliSearch Credentials
  MEILISEARCH_MASTER_KEY: $MEILISEARCH_MASTER_KEY_B64
  
  # AI Service API Keys (REPLACE THESE WITH YOUR ACTUAL KEYS)
  # To add your keys: echo -n 'your-api-key' | base64
  OPENAI_API_KEY: $(base64_encode "sk-proj-REPLACE_WITH_YOUR_ACTUAL_OPENAI_KEY")
  ANTHROPIC_API_KEY: $(base64_encode "sk-ant-REPLACE_WITH_YOUR_ACTUAL_ANTHROPIC_KEY")
  
  # Payment Gateway (Stripe for subscription billing)
  STRIPE_SECRET_KEY: $(base64_encode "sk_live_REPLACE_WITH_YOUR_STRIPE_KEY")
  STRIPE_WEBHOOK_SECRET: $(base64_encode "whsec_REPLACE_WITH_YOUR_STRIPE_WEBHOOK_SECRET")
  
  # Email Service (SendGrid for notifications)
  SENDGRID_API_KEY: $(base64_encode "SG.REPLACE_WITH_YOUR_SENDGRID_KEY")
  SMTP_USERNAME: $(base64_encode "apikey")
  SMTP_PASSWORD: $(base64_encode "SG.REPLACE_WITH_YOUR_SENDGRID_KEY")
  
  # SMS Service (Twilio for SMS notifications)
  TWILIO_ACCOUNT_SID: $(base64_encode "AC_REPLACE_WITH_YOUR_TWILIO_ACCOUNT_SID")
  TWILIO_AUTH_TOKEN: $(base64_encode "REPLACE_WITH_YOUR_TWILIO_AUTH_TOKEN")
  TWILIO_PHONE_NUMBER: $(base64_encode "+1234567890")
  
  # AWS Credentials (for S3 backups and file storage)
  AWS_ACCESS_KEY_ID: $(base64_encode "AKIA_REPLACE_WITH_YOUR_AWS_ACCESS_KEY")
  AWS_SECRET_ACCESS_KEY: $(base64_encode "REPLACE_WITH_YOUR_AWS_SECRET_KEY")
  AWS_REGION: $(base64_encode "us-east-1")
  AWS_S3_BUCKET: $(base64_encode "flowticket-production-backups")
  
  # OAuth Providers (for SSO integration)
  GOOGLE_CLIENT_ID: $(base64_encode "REPLACE_WITH_YOUR_GOOGLE_CLIENT_ID")
  GOOGLE_CLIENT_SECRET: $(base64_encode "REPLACE_WITH_YOUR_GOOGLE_CLIENT_SECRET")
  MICROSOFT_CLIENT_ID: $(base64_encode "REPLACE_WITH_YOUR_MICROSOFT_CLIENT_ID")
  MICROSOFT_CLIENT_SECRET: $(base64_encode "REPLACE_WITH_YOUR_MICROSOFT_CLIENT_SECRET")
  OKTA_DOMAIN: $(base64_encode "your-domain.okta.com")
  OKTA_CLIENT_ID: $(base64_encode "REPLACE_WITH_YOUR_OKTA_CLIENT_ID")
  OKTA_CLIENT_SECRET: $(base64_encode "REPLACE_WITH_YOUR_OKTA_CLIENT_SECRET")
  
  # Webhook Secrets (for external integrations)
  SLACK_WEBHOOK_SECRET: $(base64_encode "REPLACE_WITH_YOUR_SLACK_WEBHOOK_SECRET")
  TEAMS_WEBHOOK_SECRET: $(base64_encode "REPLACE_WITH_YOUR_TEAMS_WEBHOOK_SECRET")
  DISCORD_WEBHOOK_SECRET: $(base64_encode "REPLACE_WITH_YOUR_DISCORD_WEBHOOK_SECRET")

---
# API Keys Secret (separate for easier rotation)
apiVersion: v1
kind: Secret
metadata:
  name: api-keys
  namespace: flowticket
  labels:
    app: flowticket
    component: api-keys
    environment: production
type: Opaque
data:
  # Internal API Keys (for service-to-service authentication)
  INTERNAL_API_KEY: $(generate_random 32 | base64)
  WEBHOOK_SIGNING_SECRET: $(generate_random 32 | base64)
  
  # Monitoring and Logging
  DATADOG_API_KEY: $(base64_encode "REPLACE_WITH_YOUR_DATADOG_KEY")
  SENTRY_DSN: $(base64_encode "https://REPLACE_WITH_YOUR_SENTRY_DSN@sentry.io/123456")
  NEW_RELIC_LICENSE_KEY: $(base64_encode "REPLACE_WITH_YOUR_NEWRELIC_KEY")

---
# TLS Certificates (for mutual TLS between services)
# Note: In production, use cert-manager to automatically issue certificates
apiVersion: v1
kind: Secret
metadata:
  name: tls-certificates
  namespace: flowticket
  labels:
    app: flowticket
    component: tls
    environment: production
type: kubernetes.io/tls
data:
  # These will be automatically populated by cert-manager
  # Or manually add your certificates:
  # tls.crt: <base64-encoded-certificate>
  # tls.key: <base64-encoded-private-key>
  tls.crt: $(base64_encode "WILL_BE_REPLACED_BY_CERT_MANAGER")
  tls.key: $(base64_encode "WILL_BE_REPLACED_BY_CERT_MANAGER")
EOF

echo "" >&2
echo -e "${GREEN}✅ Kubernetes secrets YAML generated successfully!${NC}" >&2
echo "" >&2
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}" >&2
echo -e "${YELLOW}📋 Next Steps:${NC}" >&2
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}" >&2
echo "" >&2
echo -e "1. ${GREEN}Save the generated YAML:${NC}" >&2
echo -e "   ${BLUE}./scripts/generate-production-secrets.sh > k8s/base/secrets/production-secrets.yaml${NC}" >&2
echo "" >&2
echo -e "2. ${GREEN}Store unencoded secrets securely:${NC}" >&2
echo -e "   ${BLUE}cat $SECRETS_BACKUP_FILE${NC}" >&2
echo -e "   - Copy to 1Password, LastPass, or AWS Secrets Manager" >&2
echo -e "   - Add your actual API keys (OpenAI, Stripe, SendGrid, etc.)" >&2
echo "" >&2
echo -e "3. ${GREEN}Update API keys in the YAML:${NC}" >&2
echo -e "   ${BLUE}# Base64 encode your keys${NC}" >&2
echo -e "   ${BLUE}echo -n 'sk-proj-YOUR_OPENAI_KEY' | base64${NC}" >&2
echo -e "   ${BLUE}# Replace placeholder values in production-secrets.yaml${NC}" >&2
echo "" >&2
echo -e "4. ${GREEN}Apply secrets to Kubernetes:${NC}" >&2
echo -e "   ${BLUE}kubectl apply -f k8s/base/secrets/production-secrets.yaml${NC}" >&2
echo "" >&2
echo -e "5. ${GREEN}Verify secrets are created:${NC}" >&2
echo -e "   ${BLUE}kubectl get secret -n flowticket${NC}" >&2
echo -e "   ${BLUE}kubectl describe secret -n flowticket database-secret${NC}" >&2
echo "" >&2
echo -e "6. ${RED}DELETE the backup file (CRITICAL):${NC}" >&2
echo -e "   ${BLUE}rm $SECRETS_BACKUP_FILE${NC}" >&2
echo "" >&2
echo -e "7. ${GREEN}Add to .gitignore:${NC}" >&2
echo -e "   ${BLUE}echo 'k8s/base/secrets/production-secrets.yaml' >> .gitignore${NC}" >&2
echo "" >&2
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}" >&2
echo -e "${RED}⚠️  SECURITY REMINDER: Never commit production secrets to Git!${NC}" >&2
echo -e "${BLUE}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}" >&2
