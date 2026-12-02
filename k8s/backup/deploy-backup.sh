#!/bin/bash
# Deploy Backup & Disaster Recovery Infrastructure
# Comprehensive backup system deployment script

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}════════════════════════════════════════════════════════════${NC}"
echo -e "${BLUE}     FlowTicket Backup & DR Deployment Script              ${NC}"
echo -e "${BLUE}════════════════════════════════════════════════════════════${NC}"
echo ""

# Function to check prerequisites
check_prerequisites() {
    echo -e "${YELLOW}Checking prerequisites...${NC}"
    
    # Check kubectl
    if ! command -v kubectl &> /dev/null; then
        echo -e "${RED}✗ kubectl not found${NC}"
        exit 1
    fi
    echo -e "${GREEN}✓ kubectl found${NC}"
    
    # Check AWS CLI
    if ! command -v aws &> /dev/null; then
        echo -e "${RED}✗ AWS CLI not found${NC}"
        exit 1
    fi
    echo -e "${GREEN}✓ AWS CLI found${NC}"
    
    # Check cluster connectivity
    if ! kubectl cluster-info &> /dev/null; then
        echo -e "${RED}✗ Cannot connect to Kubernetes cluster${NC}"
        exit 1
    fi
    echo -e "${GREEN}✓ Connected to Kubernetes cluster${NC}"
    
    echo ""
}

# Function to configure S3 bucket
setup_s3_bucket() {
    echo -e "${YELLOW}Setting up S3 backup bucket...${NC}"
    
    read -p "Enter S3 bucket name [flowticket-backups]: " BUCKET_NAME
    BUCKET_NAME=${BUCKET_NAME:-flowticket-backups}
    
    read -p "Enter AWS region [us-east-1]: " AWS_REGION
    AWS_REGION=${AWS_REGION:-us-east-1}
    
    # Check if bucket exists
    if aws s3 ls "s3://${BUCKET_NAME}" 2>/dev/null; then
        echo -e "${GREEN}✓ Bucket ${BUCKET_NAME} already exists${NC}"
    else
        echo "Creating S3 bucket: ${BUCKET_NAME}"
        if [ "${AWS_REGION}" = "us-east-1" ]; then
            aws s3api create-bucket --bucket "${BUCKET_NAME}" --region "${AWS_REGION}"
        else
            aws s3api create-bucket --bucket "${BUCKET_NAME}" --region "${AWS_REGION}" \
                --create-bucket-configuration LocationConstraint="${AWS_REGION}"
        fi
        echo -e "${GREEN}✓ Bucket created${NC}"
    fi
    
    # Enable versioning
    echo "Enabling versioning..."
    aws s3api put-bucket-versioning --bucket "${BUCKET_NAME}" \
        --versioning-configuration Status=Enabled
    
    # Set lifecycle policy (90-day retention)
    echo "Setting lifecycle policy..."
    cat > /tmp/lifecycle.json <<EOF
{
    "Rules": [
        {
            "Id": "backup-retention",
            "Status": "Enabled",
            "Prefix": "postgresql/",
            "Expiration": {
                "Days": 90
            },
            "NoncurrentVersionExpiration": {
                "NoncurrentDays": 7
            },
            "Transitions": [
                {
                    "Days": 30,
                    "StorageClass": "STANDARD_IA"
                },
                {
                    "Days": 60,
                    "StorageClass": "GLACIER"
                }
            ]
        }
    ]
}
EOF
    aws s3api put-bucket-lifecycle-configuration --bucket "${BUCKET_NAME}" \
        --lifecycle-configuration file:///tmp/lifecycle.json
    rm /tmp/lifecycle.json
    
    # Enable encryption
    echo "Enabling encryption..."
    aws s3api put-bucket-encryption --bucket "${BUCKET_NAME}" \
        --server-side-encryption-configuration '{
            "Rules": [{
                "ApplyServerSideEncryptionByDefault": {
                    "SSEAlgorithm": "AES256"
                }
            }]
        }'
    
    echo -e "${GREEN}✓ S3 bucket configured${NC}"
    echo ""
    
    export S3_BUCKET_NAME="${BUCKET_NAME}"
    export S3_REGION="${AWS_REGION}"
}

# Function to configure secrets
configure_secrets() {
    echo -e "${YELLOW}Configuring backup credentials...${NC}"
    
    read -p "Enter PostgreSQL password: " -s POSTGRES_PASSWORD
    echo ""
    read -p "Enter AWS Access Key ID: " AWS_ACCESS_KEY_ID
    read -p "Enter AWS Secret Access Key: " -s AWS_SECRET_ACCESS_KEY
    echo ""
    read -p "Enter Slack webhook URL (optional): " SLACK_WEBHOOK_URL
    
    # Create secrets file
    cat > /tmp/backup-credentials.yaml <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: backup-credentials
  namespace: flowticket
type: Opaque
stringData:
  POSTGRES_HOST: "postgres.flowticket.svc.cluster.local"
  POSTGRES_PORT: "5432"
  POSTGRES_USER: "flowticket_user"
  POSTGRES_PASSWORD: "${POSTGRES_PASSWORD}"
  POSTGRES_DB: "flowticket"
  AWS_ACCESS_KEY_ID: "${AWS_ACCESS_KEY_ID}"
  AWS_SECRET_ACCESS_KEY: "${AWS_SECRET_ACCESS_KEY}"
  AWS_DEFAULT_REGION: "${S3_REGION}"
  S3_BACKUP_BUCKET: "${S3_BUCKET_NAME}"
  S3_PREFIX: "postgresql"
  RETENTION_DAYS: "90"
  SLACK_WEBHOOK_URL: "${SLACK_WEBHOOK_URL}"
EOF
    
    kubectl apply -f /tmp/backup-credentials.yaml
    rm /tmp/backup-credentials.yaml
    
    echo -e "${GREEN}✓ Secrets configured${NC}"
    echo ""
}

# Function to deploy backup system
deploy_backup_system() {
    echo -e "${YELLOW}Deploying backup system...${NC}"
    
    # Deploy backup CronJob
    kubectl apply -f postgres-backup-cronjob.yaml
    echo -e "${GREEN}✓ Backup CronJob deployed${NC}"
    
    # Deploy WAL archiving
    kubectl apply -f postgres-wal-archiving.yaml
    echo -e "${GREEN}✓ WAL archiving configured${NC}"
    
    # Deploy restore job (template)
    kubectl apply -f postgres-restore-job.yaml
    echo -e "${GREEN}✓ Restore job template deployed${NC}"
    
    # Deploy automated restore testing
    kubectl apply -f restore-test-cronjob.yaml
    echo -e "${GREEN}✓ Restore testing CronJob deployed${NC}"
    
    echo ""
}

# Function to deploy standby (optional)
deploy_standby() {
    echo -e "${YELLOW}Do you want to deploy standby database for DR? (y/n)${NC}"
    read -p "> " DEPLOY_STANDBY
    
    if [ "${DEPLOY_STANDBY}" = "y" ]; then
        echo -e "${YELLOW}Deploying standby database...${NC}"
        kubectl apply -f postgres-standby.yaml
        echo -e "${GREEN}✓ Standby database deployed${NC}"
        echo ""
    fi
}

# Function to run initial backup
run_initial_backup() {
    echo -e "${YELLOW}Do you want to run an initial backup now? (y/n)${NC}"
    read -p "> " RUN_BACKUP
    
    if [ "${RUN_BACKUP}" = "y" ]; then
        echo -e "${YELLOW}Creating initial backup job...${NC}"
        kubectl create job --from=cronjob/postgres-backup postgres-backup-initial -n flowticket
        
        echo "Waiting for backup to start..."
        sleep 5
        
        echo "Backup job started. Follow logs with:"
        echo "  kubectl logs -f job/postgres-backup-initial -n flowticket"
        echo ""
    fi
}

# Function to display summary
display_summary() {
    echo -e "${BLUE}════════════════════════════════════════════════════════════${NC}"
    echo -e "${GREEN}     Backup & DR System Deployed Successfully! 🎉           ${NC}"
    echo -e "${BLUE}════════════════════════════════════════════════════════════${NC}"
    echo ""
    
    echo -e "${YELLOW}Deployed Components:${NC}"
    echo "  ✓ PostgreSQL Backup CronJob (every 6 hours)"
    echo "  ✓ WAL Archiving to S3 (5-minute RPO)"
    echo "  ✓ Restore Job Template"
    echo "  ✓ Automated Restore Testing (weekly)"
    if [ "${DEPLOY_STANDBY}" = "y" ]; then
        echo "  ✓ Standby Database (read replica)"
    fi
    echo ""
    
    echo -e "${YELLOW}S3 Configuration:${NC}"
    echo "  Bucket: s3://${S3_BUCKET_NAME}"
    echo "  Region: ${S3_REGION}"
    echo "  Retention: 90 days"
    echo "  Lifecycle: Standard → Standard-IA (30d) → Glacier (60d)"
    echo ""
    
    echo -e "${YELLOW}Backup Schedule:${NC}"
    echo "  Full Backup: Every 6 hours (00:00, 06:00, 12:00, 18:00 UTC)"
    echo "  WAL Archiving: Continuous (every 5 minutes)"
    echo "  Restore Test: Weekly (Sunday 2:00 AM UTC)"
    echo ""
    
    echo -e "${YELLOW}Recovery Objectives:${NC}"
    echo "  RTO (Recovery Time): 15 minutes"
    echo "  RPO (Recovery Point): 5 minutes"
    echo ""
    
    echo -e "${YELLOW}Useful Commands:${NC}"
    echo "  # View backup jobs"
    echo "  kubectl get jobs -n flowticket | grep backup"
    echo ""
    echo "  # Check backup logs"
    echo "  kubectl logs -n flowticket -l app=postgres-backup --tail=100"
    echo ""
    echo "  # List S3 backups"
    echo "  aws s3 ls s3://${S3_BUCKET_NAME}/postgresql/"
    echo ""
    echo "  # Trigger manual backup"
    echo "  kubectl create job --from=cronjob/postgres-backup postgres-backup-manual-\$(date +%s) -n flowticket"
    echo ""
    echo "  # Restore from backup (CAUTION!)"
    echo "  kubectl create job --from=cronjob/postgres-restore postgres-restore-\$(date +%s) -n flowticket"
    echo ""
    
    echo -e "${YELLOW}Next Steps:${NC}"
    echo "  1. Review DR runbooks: k8s/backup/DR_RUNBOOKS.md"
    echo "  2. Test backup restoration manually"
    echo "  3. Configure monitoring alerts for backup failures"
    echo "  4. Schedule DR drill with team"
    echo "  5. Update incident response procedures"
    echo ""
    
    echo -e "${YELLOW}Documentation:${NC}"
    echo "  DR Runbooks: k8s/backup/DR_RUNBOOKS.md"
    echo "  Backup Guide: WEEK7_BACKUP_DR_COMPLETE.md"
    echo ""
}

# Main execution
main() {
    cd "$(dirname "$0")"
    
    check_prerequisites
    setup_s3_bucket
    configure_secrets
    deploy_backup_system
    deploy_standby
    run_initial_backup
    display_summary
}

# Run main function
main
